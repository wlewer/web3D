/**
 * ★ S2-2：SOG ZIP 解包 worker（Vite module worker，`new URL('./sogUnzip.worker.ts', import.meta.url)` 装载）。
 *
 * 背景（v4.0 审计 R3'' 实锤）：29MB .sog 包的 fflate `unzipSync` 在主线程阻塞实测 110.5s
 * （进度条冻结、画布输入卡死、FPS 归零）。解包是纯 CPU 重活，与 DOM 零交互 ⇒ 天然适合 worker。
 *
 * 协议：
 *   主线程 → { bytes: ArrayBuffer }（transfer，所有权移交）
 *   worker → 成功 { files: Record<string, ArrayBuffer> }（transfer 回，零拷贝）
 *            失败 { error: string }
 *
 * 数据红线：本 worker **逐字节原样**返回包内容（meta.json + webp），不做任何解析/重排——
 * SOG 是属性维度编码，任何重排都会破坏渲染（项目红线「SOG=属性维度不可重排」）。
 */
import { unzipSync } from 'fflate';

/** 不引 WebWorker lib：用结构化 cast 拿到 worker 作用域的最小接口（app tsconfig 零改动） */
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent) => void) | null;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
};

ctx.onmessage = (e: MessageEvent) => {
  try {
    const unzipped = unzipSync(new Uint8Array(e.data.bytes as ArrayBuffer));
    const files: Record<string, ArrayBuffer> = {};
    const transfer: ArrayBuffer[] = [];
    for (const [name, data] of Object.entries(unzipped)) {
      // fflate 条目通常独占缓冲区（byteOffset=0 且占满）；不占满时 slice 出精确范围再转移
      const buf =
        data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
          ? data.buffer
          : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      files[name] = buf;
      transfer.push(buf);
    }
    ctx.postMessage({ files }, transfer);
  } catch (e) {
    ctx.postMessage({ error: (e as Error)?.message || 'SOG 解包失败' });
  }
};
