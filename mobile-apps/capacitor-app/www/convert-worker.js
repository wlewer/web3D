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
const fmtWan = (n) => (n >= 10000 ? (n / 10000).toFixed(0) + ' 万' : String(n)); // 点数中文计数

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

// ── LOD 输出打包（2026-10-26）：STORE zip ──
//   lod-meta.json + 瓦片目录里全是 webp/json（已是压缩态），STORE 不再压缩、快且无损。
//   结构与 lod-import.js 的解析器（自实现中央目录读取）及 backend converted 目录完全对齐：
//   zip 根直接含 lod-meta.json，瓦片目录平级。
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(u8) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function makeZip(files) { // files: [{ name, data:Uint8Array }]
  const enc = new TextEncoder();
  const local = [], central = [];
  let offset = 0;
  for (const f of files) {
    const nameB = enc.encode(f.name);
    const crc = crc32(f.data);
    const lh = new Uint8Array(30 + nameB.length);
    const dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);            // version needed
    dv.setUint16(6, 0x0800, true);        // UTF-8 文件名标志
    dv.setUint16(8, 0, true);             // method = STORE
    dv.setUint16(10, 0, true);            // time
    dv.setUint16(12, 0x21, true);         // date = 1980-01-01（合法最小值）
    dv.setUint32(14, crc, true);
    dv.setUint32(18, f.data.length, true);
    dv.setUint32(22, f.data.length, true);
    dv.setUint16(26, nameB.length, true);
    dv.setUint16(28, 0, true);
    lh.set(nameB, 30);
    local.push(lh, f.data);
    const cd = new Uint8Array(46 + nameB.length);
    const cv = new DataView(cd.buffer);
    // ⚠️ CDR 与局部头布局不同：4-6 多一个「version made by」，crc 从 16 起（不是 14）——
    //   首版照抄局部头偏移导致中央目录整体错位 2 字节（单测抓出），已修。
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);            // version made by
    cv.setUint16(6, 20, true);            // version needed
    cv.setUint16(8, 0x0800, true);        // UTF-8 标志
    cv.setUint16(10, 0, true);            // method = STORE
    cv.setUint16(12, 0, true);            // time
    cv.setUint16(14, 0x21, true);         // date = 1980-01-01
    cv.setUint32(16, crc, true);
    cv.setUint32(20, f.data.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, nameB.length, true);
    // 30 extra / 32 comment / 34 disk / 36 iattr = 0（Uint8Array 零初始化）
    cv.setUint32(38, 0, true);            // external attrs
    cv.setUint32(42, offset, true);       // 局部头偏移
    cd.set(nameB, 46);
    central.push(cd);
    offset += lh.length + f.data.length;
  }
  let cdSize = 0;
  for (const c of central) cdSize += c.length;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let p = 0;
  for (const c of local) { out.set(c, p); p += c.length; }
  for (const c of central) { out.set(c, p); p += c.length; }
  out.set(eocd, p);
  return out;
}

async function loadEngine() {
  if (ST) return ST;
  ST = await import('./vendor/splat-transform/index.js'); // ★ 2026-10-26：index.mjs→.js（module MIME 两端通吃，H5/APK 都不再赌服务器 MIME 表）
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
      createChunkDataPool, MemoryReadFileSystem, MemoryFileSystem, decimateSource,
      stackLods, writeLodSource, materializeToDataTable, dataTableToChunkSource   // ★ 2026-10-26 手机端离线 LOD：引擎原生分层生成（与后台同一生成器）
    } = lib;

    post({ id, type: 'progress', phase: '解析源文件', pct: 5 });
    const tP0 = Date.now();

    // ① 源文件放进内存读文件系统（splat-transform 的流式读取按此取块）
    const readFs = new MemoryReadFileSystem();
    readFs.set(name, new Uint8Array(buffer));

    const inputFormat = getInputFormat(name);
    if (!inputFormat) throw new Error('不支持的输入格式：' + name);

    const sources = await readFile({ filename: name, inputFormat, fileSystem: readFs });
    let source = sources && sources[0];
    if (!source) throw new Error('解析失败：文件无有效高斯数据');

    // ★ 2026-10-26 观测日志：点数/耗时随阶段上报——编码阶段引擎无进度回调（writeSource
    //   是 wasm 黑盒），「秒表 + 阶段统计」是"真实在转"的唯一可见证据，也让失败可归因。
    //   字段名实证：createInMemoryChunkSource 的 meta 是 numGaussians（index.js:427），
    //   旧读法 numSplats/count 全 miss → 界面显示"0 点"。
    let splats = (source.meta && (source.meta.numGaussians || source.meta.numSplats || source.meta.count)) || 0;
    const parseMs = Date.now() - tP0;
    post({ id, type: 'progress', phase: '解析完成 ' + fmtWan(splats) + ' 点 · ' + (parseMs / 1000).toFixed(1) + 's', pct: 8 });

    // ═══ LOD 分层转换（2026-10-26 定稿）：引擎原生 writeLodSource，与后台同一生成器 ═══
    //   产物 = backend converted 目录同构（lod-meta.json + {层级}_{块}/SOG 块），zip 打包后
    //   经 __wbLodImport 导入本地库 → SW 路由 → viewer octree 路线播放。后台参数实测对齐：
    //   chunkGaussians=262144（chunkCount 256×1024）、chunkExtent 16、chunkMinGaussians 8192。
    if (target === 'lod') {
      const tL0 = Date.now();
      // ★ pool 主流程在编码段（243 行）才创建，LOD 分支在其之前执行——自建一份避免 TDZ
      //   （Cannot access 'pool' before initialization，真机首跑抓出）
      const lodPool = createChunkDataPool();
      post({ id, type: 'progress', phase: 'LOD 分级构造（4 级）', pct: 12 });
      // ★★★ 审查修复（2026-10-26 高危）：decimate 产出是「单次顺序流源」（createBlockProducerSource，
      //   禁 gather/乱序读，二次 read 直接 throw），而 writeLodSource.calcBound 对每个 kd-tree 叶子
      //   用 indices gather 读 mainSource ⇒ 不物化必崩（'gather reads are not available'）。
      //   引擎自身的 spill 机制同款手段：writePlyStreaming 落内存盘 → readFile 读回（可 gather）。
      //   顺带优化：L0 复用外层 171 行已解析的 sources[0]（省一次 46MB 解析 + 一份等量内存）。
      const mkLevel = async (targetCount) => {
        if (!targetCount || targetCount >= splats) return sources[0];   // L0：PLY 文件源，原生支持 gather
        const dec = await decimateSource(
          (await readFile({ filename: name, inputFormat, fileSystem: readFs }))[0],
          lodPool, { targetCount: targetCount });
        // 物化：decimate 的单次顺序流 → 列式 DataTable → 支持 gather 的 InMemory 源。
        //   （早前走 PLY/SPZ 落盘往返：多 IO 且 SPZ 有损；DataTable 直转更省且无损）
        //   chunkSize 必须沿用 L0：stackLods 强制各级一致（不一致直接抛错）。
        const dt = await materializeToDataTable(dec, lodPool);
        const mat = dataTableToChunkSource(dt, sources[0].meta.chunkSize);
        if (!mat) throw new Error('LOD 物化失败（DataTable 转源为空）');
        return mat;
      };
      const n0 = splats;
      // ★ 对齐后台 _build_lod_official_impl（model_convert.py:2626）：
      //   分级比例 1.0/0.6/0.25/0.05（tag0=全量，粗档陡峭递减——远距离渲染开销骤降）；
      //   此前用 1/2/4/8 平缓分割（L1 仍 50% 点数，流式省不了），与后台产物分级结构不一致。
      const LOD_RATIOS = [1.0, 0.6, 0.25, 0.05];
      const levels = [];
      for (let i = 0; i < LOD_RATIOS.length; i++) {
        levels.push(await mkLevel(i === 0 ? 0 : Math.max(1, Math.floor(n0 * LOD_RATIOS[i]))));
      }
      const stacked = stackLods(levels);
      post({ id, type: 'progress', phase: 'LOD 分级完成 ' + levels.map((l) => fmtWan(l.meta.numGaussians)).join('/') + ' 点（比例 1.0/0.6/0.25/0.05）', pct: 18 });

      post({ id, type: 'progress', phase: 'octree 分块编码（LOD 4 级）', pct: 25 });
      const lodFs = new MemoryFileSystem();
      await writeLodSource({
        filename: 'lod-meta.json',           // 写在内存盘根（与后台 converted 目录同构）
        mainSource: stacked,
        chunkCount: 256, chunkExtent: 16, chunkMin: 8,   // 与后台 chunk_count/extent/lod_chunk_min 完全一致
        iterations: 1                        // ★ 对齐后台 LOD 默认（model_convert.py:2642 sh_iterations or 1）
      }, lodFs);

      const files = [];
      for (const [fn, data] of lodFs.results) files.push({ name: fn, data: data });
      if (!files.length) throw new Error('LOD 编码失败：无输出文件');
      let lodLevels = 0;
      try {
        lodLevels = JSON.parse(new TextDecoder().decode(lodFs.results.get('lod-meta.json'))).lodLevels || 0;
      } catch (_) { /* 元数据读取失败不影响产物 */ }

      // ★ 2026-10-26（用户定稿）：不打包 zip——直接把文件集用 Transferable 零拷贝传回主线程
      //   入库（比「打包+解包」更省，且消除「.zip」中间态概念；无临时文件落盘）。
      post({ id, type: 'progress', phase: 'LOD 写入（' + files.length + ' 个文件 · ' + lodLevels + ' 级）', pct: 92 });
      const encodeMs = Date.now() - tL0;
      let totalBytes = 0; for (const f of files) totalBytes += f.data.length;
      post({ id, type: 'progress', phase: 'LOD 完成 ' + (buffer.byteLength / 1048576).toFixed(1) + '→' + (totalBytes / 1048576).toFixed(1) + 'MB · ' + (encodeMs / 1000).toFixed(1) + 's', pct: 96 });
      post({ id, type: 'progress', phase: '完成', pct: 100 });
      post({
        id, type: 'done',
        files: files,                                   // 文件集（{name,data}），主线程直接入库
        name: name.replace(/\.[^.]+$/, '') + '-lod',    // 无扩展名（-lod 即身份标识）
        bytes: totalBytes,
        ms: Date.now() - t0,
        stats: { parseMs: parseMs, encodeMs: encodeMs, splats: splats, lodLevels: lodLevels, files: files.length }
      }, files.map(function (f) { return f.data.buffer; }));   // 零拷贝 transfer
      return;
    }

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
        splats = (source.meta && (source.meta.numGaussians || source.meta.numSplats || source.meta.count)) || splats;
      }
    }

    post({ id, type: 'progress', phase: '编码目标格式（' + fmtWan(splats) + ' 点）', pct: 25 });
    const tE0 = Date.now();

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

    // 编码完成上报（耗时 + 输入输出体积）：转换是否"真实在干活"由此可查
    const encodeMs = Date.now() - tE0;
    post({ id, type: 'progress', phase: '编码完成 ' + (buffer.byteLength / 1048576).toFixed(1) + '→' +
      (out.byteLength / 1048576).toFixed(1) + 'MB · ' + (encodeMs / 1000).toFixed(1) + 's', pct: 96 });

    post({ id, type: 'progress', phase: '完成', pct: 100 });
    post({
      id, type: 'done',
      buffer: out.buffer,
      name: outName,
      bytes: out.byteLength,
      ms: Date.now() - t0,
      stats: { parseMs: parseMs, encodeMs: encodeMs, splats: splats }
    }, [out.buffer]);
  } catch (err) {
    post({ id, type: 'error', message: (err && err.message) || String(err) });
  }
};
