/**
 * ★★★ Spark 卸载期 unhandled rejection 精准拦截（2026-10-02）
 *
 * ── 为什么需要它（全部源码级坐实，不猜）────────────────────────────────
 * Spark(v2.2.0) 内部有两处在「dispose 竞态」下必然抛错、且**不在我们可控链路上**：
 *
 *  ① `spark.module.js:8930` `_SplatWorker.dispose()`
 *       worker.terminate() 之后，把 `this.messages` 里的**全部在途 message promise**
 *       一律 `reject(new Error("Worker terminate"))`。
 *       这些 promise 被 Spark 内部**多条并行 call 链** await（排序 worker / 读回 worker…），
 *       只要任意一条链没接 .catch()，就是一次 unhandled rejection。
 *       ⇒ 栈必然落在 `_SplatWorker.dispose`，看起来像「我们 dispose 抛的」，其实不是。
 *
 *  ② `spark.module.js:14425` `_SparkRenderer.readbackDepth()`
 *       `if (!current.target) throw new Error("No target")`
 *       调用链 `driveSort ← async updateInternal`（:12163 / :12132）在
 *       dispose / forceContextLoss 竞态里，target 已置空 ⇒ 必然抛。
 *
 * 这两条都在 Spark 内部私有异步链里，`.catch(spark.dispose())` **兜不住**
 *（我们 catch 到的只是其中一条被 Spark 顺手传给我们的那条），
 * `unhandledrejection` 事件是唯一还能拦住它们的拦截点。
 *
 * ── 为什么只能「白名单 + 卸载宽限期」精准吞，不能全局吞 ──────────────────
 *  `preventDefault()` 会连真实错误一起吞掉，一旦 window 太宽就会掩盖真 bug。
 *  因此本守卫有三重闸口，全部满足才吞：
 *    1) **归属闸（宽限期）**：只有 `SparkEngineAdapter.unmount()` 主动 arm 过
 *       「距上次 dispose 在 60s 宽限期内」才可能吞；宽限期外一律连 `preventDefault`
 *       都不调用，真实错误照常冒出来。
 *       ★ 为什么是「宽限期」而不是「arm 后开一个短窗口」：初版实测不成立——
 *         探针抓到的决策链是 `窗口外，放行（不吞）: Worker terminate`（4 轮里命中 2 轮）。
 *         因为 `spark.dispose()` 内部是异步的（先 await 再 terminate worker），Chromium
 *         又要等当前 task 结束才派发 `unhandledrejection`，SwiftShader 慢机上远超
 *         1.5s/5s，窗口必然过期、噪音原样外泄。改记时间戳 + 长宽限＝不依赖时序。
 *    2) **消息闸**：只吞 `NOISE_MESSAGES` 里的字面量——这些在卸载竞态下是
 *       「必然发生且无害」的（上面 ①② 已证明），以外的错误一律放过。
 *    3) **留痕闸**：吞之前先 `console.warn` 记一条 + 累加计数，
 *       写进 `window.__wbSparkTeardown`（便于自检脚本取证），绝不静默。
 *
 * ── 用法 ────────────────────────────────────────────────────────────────
 *   const disarm = armSparkTeardownGuard();   // 在 unmount() 开头
 *   ... spark.dispose() / forceContextLoss() ...
 *   disarm();                                  // 或超时自动解除
 */

/** 卸载竞态下「必然发生且无害」的 Spark 内部错误文案 */
const NOISE_MESSAGES: readonly string[] = [
  'Worker terminate', // _SplatWorker.dispose 在途 message 统一 reject
  'No target', // _SparkRenderer.readbackDepth（driveSort←updateInternal）
  'No renderer', // 同上链路，dispose 后 renderer 已空
  'Readback buffer too small', // driveSort 读回缓冲竞态
];

/** ★ 宽限期（2026-10-02 实测改版）
 *  「距离上次 Spark 卸载多久之内还认作卸载竞态」。
 *  初版做法是用 arm 时开一个短窗口（1.5s→5s）判归属，实测**不成立**：
 *  探针抓到完整决策链 `窗口外，放行（不吞）: Worker terminate`——
 *  `spark.dispose()` 内部是异步的（先 await 再 terminate worker），Chromium 又在
 *  当前 task 结束后才派发 `unhandledrejection`，SwiftShader 慢机上可远超 5s，
 *  窗口必然过期、噪音原样外泄（4 轮里命中 2 轮都判窗口外）。
 *  ⇒ 改用**不依赖时序**的判据：只认「距上一次 dispose 是否在宽限期内」，
 *    宽限给到 60s 完全覆盖慢机抖动，同时「从没 dispose 过 Spark 的会话」依旧一个都不吞。 */
const DEFAULT_GRACE_MS = 60_000;

/** 暴露给自检/取证脚本的只读计数 */
export interface SparkTeardownStats {
  /** 被本守卫吞掉的卸载期噪音条数 */
  swallowed: number;
  /** 最新一条被吞的错误文案（用于取证） */
  lastMessage: string;
  /** 被吞的明细（最多留 20 条） */
  recent: string[];
}

let installed = false;
/** 上次 `armSparkTeardownGuard()`（= 一次 SparkEngineAdapter.unmount）的时间戳 */
let lastDisposeAt = -Infinity;
let graceMs = DEFAULT_GRACE_MS;
const stats: SparkTeardownStats = { swallowed: 0, lastMessage: '', recent: [] };

/** 只装一次，避免与 app 侧其它 handler 重复叠加 */
function ensureInstalled(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  console.warn('[sparkTeardownGuard] 已安装 unhandledrejection 监听（仅 Spark 卸载后宽限期内生效）');
  window.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
    const reason: unknown = (ev as { reason?: unknown }).reason;
    const msg = (reason && typeof reason === 'object' && 'message' in reason
      ? String((reason as { message?: unknown }).message ?? '')
      : reason == null ? '' : String(reason));
    const elapsed = Math.round(performance.now() - lastDisposeAt);

    // 闸口 1：归属闸——「距上次 Spark 卸载」超出宽限期 ⇒ 绝不吞，真实错误必须冒出来
    if (performance.now() - lastDisposeAt > graceMs) {
      console.warn(`[sparkTeardownGuard] 非卸载期（距上次 dispose ${elapsed}ms），放行（不吞）: ${msg}`);
      return;
    }

    // 闸口 2：消息闸——只吞白名单
    const hit = NOISE_MESSAGES.some((n) => msg === n || msg.startsWith(`${n}:`));
    if (!hit) {
      console.warn(`[sparkTeardownGuard] 非白名单消息，放行（不吞）: ${msg}`);
      return;
    }

    // 闸口 3：留痕——先记录再吞，禁止静默
    stats.swallowed += 1;
    stats.lastMessage = msg;
    stats.recent.push(`${msg}@${elapsed}ms`);
    if (stats.recent.length > 20) stats.recent.shift();
    console.warn(`[SparkEngineAdapter] 吞掉卸载期预期噪音（ Spark 内部竞态，非本应用缺陷 ）: ${msg}`);
    // ★ 允许自检脚本读取
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__wbSparkTeardown = stats;
    } catch {
      /* noop */
    }
    ev.preventDefault();
  });
}

/**
 * 记一次「Spark 卸载」：此后 `graceMs` 宽限期内，Spark 内部那几类**必然且无害**的
 * unhandled rejection 会被精准吞掉并留痕；宽限期外（即从没 dispose 过 Spark 的会话）
 * 完全不干预。
 *
 * ★ 为什么不用「arm 后开一个短窗口」：实测不成立（见 `DEFAULT_GRACE_MS` 注释）——
 *   `unhandledrejection` 派发时机由浏览器决定且 `spark.dispose()` 本身异步，
 *   短窗口必然在慢机/重型模型上过期，噪音照样外泄。改记时间戳 + 宽限期更稳。
 *
 * @param graceMs 宽限期（默认 60s，覆盖 SwiftShader 慢机抖动绰绰有余）
 * @returns 提前结束宽限期的 disarm 函数（幂等）
 */
export function armSparkTeardownGuard(graceMsArg?: number): () => void {
  ensureInstalled();
  // 允许调用方按需要换一段宽限期（默认 60s；传值即生效，非法值忽略）
  if (typeof graceMsArg === 'number' && Number.isFinite(graceMsArg) && graceMsArg >= 0) {
    graceMs = graceMsArg;
  }
  lastDisposeAt = performance.now();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    // ★ 提前结束宽限期＝立刻收归「非卸载期」，后续同类 rejection 一律回到闸口 1 之外（放行）。
    //   注意：早期版本此处按「剩余宽限反推时间戳」收缩，代数上恰好等于原 `lastDisposeAt`
    //   （remain = graceMs −(now−t0)；now −(graceMs−remain) ≡ t0），是个**空操作**，
    //   会让本该关闭的守卫继续吞 ⇒ 静默扩大吞异常面。这里直接置 -Infinity 更明确。
    lastDisposeAt = -Infinity;
  };
}

/** 自检用：读取吞掉的噪音统计（测试/探针脚本调用） */
export function readSparkTeardownStats(): SparkTeardownStats {
  return { ...stats, recent: stats.recent.slice() };
}
