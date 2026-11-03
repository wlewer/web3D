/**
 * 手机端离线格式转换 Worker（2026-10-23）
 * ─────────────────────────────────────────────────────────────────────────
 * 借鉴后端思路（backend → services/splat-convert-service → @playcanvas/splat-transform），
 * 把同一套转换内核搬到设备上跑：**不依赖后端、不依赖网络**，纯本地 CPU 完成。
 *
 * 为什么用 Worker：
 *   PLY 动辄 50~300MB，主线程解析/编码会冻结界面（用户感知为"卡死"）。
 *   Worker 里跑，主线程能持续刷新进度、可取消。
 *
 * 支持的转换（输入自动识别 .ply/.spz/.sog/.splat/.ksplat）：
 *   → sog  单文件 SOG（ZIP 包：meta.json + WebP 纹理，压缩率最高，推荐）
 *   → spz  Niantic SPZ（体积小、解析快，无需 wasm）
 *   → ply  标准 PLY（兜底/导出）
 *
 * 协议：
 *   in : { id, buffer:ArrayBuffer, name:'x.ply', target:'sog'|'spz'|'ply' }
 *   out: { id, type:'progress', phase, pct } | { id, type:'done', buffer, name }
 *        | { id, type:'error', message }
 */
// ★ 动态 import（而不是顶层静态 import）：模块加载失败时能 catch 到真实原因并回报给 UI。
//   静态 import 失败只会触发 worker.onerror，message 往往是空的（实测"未知错误"），
//   线上排查等于瞎猜 —— 这里换成动态导入 + 明确文案。
let ST = null;
const post = (msg, transfer) => self.postMessage(msg, transfer || []);

/**
 * 裁掉 zip 尾部的零填充 / 头部填充（分块池对齐产生）。
 * 引擎要求字节严格是合法 zip（EOCDR 后不能有多余垃圾），否则报
 * "Invalid zip file: EOCDR not found"。
 * 做法：在末尾向前定位 EOCDR（50 4B 05 06），按其 comment 长度算出真实末尾；
 * 再向前找第一个局部文件头（50 4B 03 04）作为起点 —— 兼容「数据从 0 开始」
 * 与「数据落在分块池某偏移、前后都有填充」两种情况，slice 出精确区间。
 * 非 zip / 无需裁剪则原样返回。
 */
function trimZipPadding(u8) {
  if (!u8 || u8.byteLength < 22) return u8;
  const win = Math.max(0, u8.byteLength - 65558);
  let eocd = -1;
  for (let i = u8.byteLength - 22; i >= win; i--) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) return u8;                                   // 找不到 EOCDR：不像是 zip，原样返回
  const commentLen = u8[eocd + 20] | (u8[eocd + 21] << 8);
  const realEnd = eocd + 22 + commentLen;
  if (realEnd <= 0 || realEnd > u8.byteLength) return u8;    // 无尾部填充，原样返回
  // 起点：首个局部文件头（兼容头部填充）
  let head = 0;
  for (let i = 0; i < eocd; i++) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x03 && u8[i + 3] === 0x04) { head = i; break; }
  }
  return u8.slice(head, realEnd);
}

async function loadEngine() {
  if (ST) return ST;
  ST = await import('./vendor/splat-transform/index.mjs');
  // ★ SOG 编码依赖 WebP WASM。Worker 里 emscripten 的默认路径推断会拿到空 buffer
  //   （实测报 "WebAssembly.instantiate(): BufferSource argument is empty"），
  //   按官方说明显式指定 wasmUrl —— 必须在首次 WebP 调用前设置（模块内部会缓存）。
  try {
    if (ST.WebPCodec) {
      ST.WebPCodec.wasmUrl = new URL('./vendor/splat-transform/webp.wasm', self.location.href).href;
    }
  } catch (e) { /* 老版本无此属性：走默认路径 */ }
  return ST;
}

self.onmessage = async (e) => {
  const { id, buffer, name, target, decimate } = e.data || {};
  if (!id || !buffer) return;
  const t0 = Date.now();
  try {
    const lib = await loadEngine();
    const {
      readFile, writeSource, getInputFormat, getOutputFormat,
      createChunkDataPool, MemoryReadFileSystem, MemoryFileSystem, decimateSource
    } = lib;

    post({ id, type: 'progress', phase: '解析源文件', pct: 5 });

    // ① 源文件放进内存读文件系统（splat-transform 的流式读取按此取块）
    const readFs = new MemoryReadFileSystem();
    readFs.set(name, new Uint8Array(buffer));

    const inputFormat = getInputFormat(name);
    if (!inputFormat) throw new Error('不支持的输入格式：' + name);

    const sources = await readFile({ filename: name, inputFormat, fileSystem: readFs });
    let source = sources && sources[0];
    if (!source) throw new Error('解析失败：文件无有效高斯数据');

    // ② 写目标格式（sog 走 WebP wasm 编码，spz 为纯 JS 压缩）
    const outName = name.replace(/\.[^.]+$/, '') + (target === 'sog' ? '.sog' : target === 'spz' ? '.spz' : '.ply');
    const outFs = new MemoryFileSystem();
    const pool = createChunkDataPool();

    // ★ 2026-10-25：抓取的大模型先降采样 —— 百万级点云在手机上渲染黑屏（知天下原生 SOG 同样黑屏，
    //   排除打包/格式问题，指向数据规模）。降到手机能承受的点数后再编码，既小又能渲染。
    if (decimate && decimate > 0 && source && source.meta) {
      const cur = source.meta.numSplats || source.meta.count || 0;
      if (cur > decimate) {
        post({ id, type: 'progress', phase: '降采样到 ' + Math.round(decimate / 10000) + ' 万点', pct: 18 });
        const small = await decimateSource(source, pool, { targetCount: decimate });
        try { await source.close(); } catch (_) { /* 释放原数据 */ }
        source = small;
      }
    }

    post({ id, type: 'progress', phase: '编码目标格式', pct: 25 });

    await writeSource({
      filename: outName,
      outputFormat: getOutputFormat(outName, {}),
      source,
      pool,
      // ★ spzVersion: 2 —— 写端默认输出 SPZ v4，而手机端引擎（viewer26）只认 v2/v3：
      //   v4 会静默解析成 0 个高斯（实测 count=0、画面空白）。固定 v2 保证可渲染。
      //   iterations 仅影响 SOG 的 SH 压缩质量/耗时。
      options: { iterations: 10, spzVersion: 2 }
    }, outFs);

    try { await source.close(); } catch (_) { /* 已释放 */ }

    const raw = outFs.results.get(outName);
    if (!raw || !raw.byteLength) throw new Error('编码失败：输出为空');

    // ★ 裁剪 zip 尾部的 0 填充（2026-10-23 实测）：splat-transform 的 MemoryFileSystem
    //   返回的是**分块池缓冲区视图**，长度按 5MB 块对齐，尾部塞满 0x00。
    //   直接存下来引擎会报 "Invalid zip file: EOCDR not found"（中央目录后全是垃圾）。
    //   这里按 EOCDR（PK\x05\x06）定位真实结束位置并裁掉填充。
    const out = trimZipPadding(raw);

    post({ id, type: 'progress', phase: '完成', pct: 100 });
    post({
      id, type: 'done',
      buffer: out.buffer,
      name: outName,
      bytes: out.byteLength,
      ms: Date.now() - t0
    }, [out.buffer]);
  } catch (err) {
    post({ id, type: 'error', message: (err && err.message) || String(err) });
  }
};
