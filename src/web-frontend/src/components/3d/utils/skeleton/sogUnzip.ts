/**
 * ★ S2-2：SOG ZIP 解包调度（worker 优先，主线程兜底）——单一真源，loadSogs.ts 的 ZIP 分支专用。
 *
 * 为什么要 worker：fflate `unzipSync` 是纯 CPU 重活，29MB 包实测主线程阻塞 110.5s
 * （v4.0 审计 R3''：进度条冻结、画布输入卡死）。解包产物与 DOM 零交互 ⇒ 整体搬进 worker，
 * zip 字节与解包产物全部 **transfer**（零拷贝），主线程在解包期间保持完全可交互。
 *
 * 兜底策略（行为不劣化原则）：
 *   - Worker 构造失败（CSP / file:// / 老容器）：缓存失败标记，本次及后续直接主线程解包；
 *   - worker 路径 onerror（脚本加载失败等）：本次回落主线程解包，不让整包加载挂死；
 *   - `signal` 中止：terminate worker 并抛 AbortError（与管线其它中止点同语义）。
 *
 * @param bytes 完整 .sog ZIP 字节（调用方保证来自 `concatU8All` 的新分配缓冲区，可安全转移所有权）
 * @returns 包内文件表：**原始路径 → 字节**（basename 归一仍由调用方完成，本模块不做解析）
 */
export async function unzipSogZip(
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<Record<string, Uint8Array>> {
  if (signal?.aborted) throw new DOMException('SOG 解包已中止', 'AbortError');

  // Worker 构造失败是环境性缺陷（不会自愈）——缓存住，避免每次加载都撞同一堵墙
  let w: Worker | null = null;
  if (!mainFallbackOnly) {
    try {
      w = new Worker(new URL('./sogUnzip.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      mainFallbackOnly = true;
      w = null;
    }
  }
  if (!w) return unzipOnMain(bytes);
  const worker = w;   // Promise 体内固定实例（TS 收窄 + 避免 cleanup 置空后再触碰）
  return new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    const onAbort = () => {
      worker.terminate();
      reject(new DOMException('SOG 解包已中止', 'AbortError'));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      worker.onmessage = null;
      worker.onerror = null;
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (e: MessageEvent) => {
      cleanup();
      const d = e.data as { files?: Record<string, ArrayBuffer>; error?: string };
      if (d?.error) {
        reject(new Error(d.error));
        return;
      }
      const out: Record<string, Uint8Array> = {};
      for (const [name, buf] of Object.entries(d.files ?? {})) out[name] = new Uint8Array(buf);
      resolve(out);
    };
    worker.onerror = () => {
      worker.terminate();
      cleanup();
      // worker 路径异常 ⇒ 本次回落主线程（结果等价，只是会阻塞一次）
      unzipOnMain(bytes).then(resolve, reject);
    };
    // zipBytes 此后不再被使用（长度已在调用方 stage 日志里取过）⇒ 所有权移交 worker
    worker.postMessage({ bytes: bytes.buffer }, [bytes.buffer]);
  });
}

let mainFallbackOnly = false;

/** 主线程兜底：与旧实现逐字节等价（fflate 动态导入保持既有懒加载行为） */
async function unzipOnMain(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  const { unzipSync } = await import('fflate');
  return unzipSync(bytes);
}
