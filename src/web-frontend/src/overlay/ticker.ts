/**
 * ticker —— 全页面唯一的共享 requestAnimationFrame 循环（审查项 #2 的治理件）
 * ============================================================================
 * 治什么病：`ScenePanelSurfaceLayer` 此前每个 PanelBridge 自起一条 rAF 做离屏检查
 * （12 面板 = 12 条 60fps 循环），外加图层自己一条无节流无空闲跳过的循环；编辑器两条
 * 贴片循环（usePanelSurfaces/useNoteSigns）也是无条件 60fps。全部收进这一条循环。
 *
 * 三条纪律：
 *  ① rAF 循环最多一条（`activeTickerCount()` ∈ {0,1}）；最后一条订阅退出时循环停下，
 *     卸载是真实取消，不是「还挂着」。
 *  ② 每个订阅者每秒最多被调 maxFps 次（缺省 30），照 useHotspotProjection:77 的性能闸。
 *  ③ 空闲真跳过：订阅者只在标脏后被调；回调本轮没再 markDirty 就自动停摆，
 *     下一次 markDirty 再唤醒 —— 「静止时不做任何逐帧活」是可数的，不是口号。
 *  document.hidden 处理：后台时断开 rAF 链但**保留脏标记**，可见性恢复时按原节奏续跑。
 *
 * 本模块只当调度器，不存任何渲染参数。screenRenderer.tsx:26-28 的教训是把「距离基准」
 * 这类逐实例状态放在模块级可变全局上，页面出现第二个 viewer 就错乱；这里没有任何
 * 逐实例状态——相机引用等全部由订阅者自己持有并消费。
 *
 * 探针契约：`window.__overlayTickers = { loops, subscribers }`，
 * tests/_overlay_perf_probe.mjs 直接读它断言「循环数不升反降」，不靠争论。
 */
import * as THREE from 'three';

/** 缺省上限（帧/秒）：悬浮层与贴片刷新不需要 60fps（DOM/纹理更新观感同 30fps） */
export const DEFAULT_MAX_FPS = 30;

export interface TickerHandle {
  /** 标记有活可干：将在下一个满足自己节奏的 tick 被调用（常驻轮询型订阅者需在回调里续订） */
  markDirty(): void;
  /** 退订；最后一个订阅者离开时共享 rAF 循环立即停止 */
  stop(): void;
}

/** 回调收到自身 handle（用 markDirty 续订常驻轮询） */
export type TickerTask = (self: TickerHandle) => void;

export interface TickerOptions {
  /** 每秒最多调用次数（缺省 30） */
  maxFps?: number;
}

interface Sub extends TickerHandle {
  fn: TickerTask;
  intervalMs: number;
  dirty: boolean;
  lastRun: number;
}

const subs = new Set<Sub>();
/** 非 0 = 共享 rAF 正在飞 */
let rafId = 0;

function publish(): void {
  if (typeof window === 'undefined') return;
  (window as unknown as Record<string, unknown>).__overlayTickers = {
    loops: rafId !== 0 ? 1 : 0,
    subscribers: subs.size,
  };
}

/** 当前活跃的共享 rAF 循环条数（0=空闲停摆，1=在跑；本模块保证 ≤1） */
export function activeTickerCount(): number {
  return rafId !== 0 ? 1 : 0;
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true;
}

function schedule(): void {
  if (rafId !== 0 || subs.size === 0 || pageHidden()) return;
  rafId = requestAnimationFrame(tick);
  publish();
}

function tick(): void {
  rafId = 0;
  if (pageHidden()) { publish(); return; }   // 后台：断链、脏标记原样留着，等 visibilitychange 续
  const t = performance.now();
  subs.forEach((s) => {
    if (!s.dirty) return;
    if (t - s.lastRun < s.intervalMs) return;   // 未到节奏：保持 dirty，下一 tick 再跑
    s.dirty = false;
    s.lastRun = t;
    try {
      s.fn(s);
    } catch (e) {
      // 全页只剩这一条循环：单个订阅者崩溃绝不能带走它（测试断言 d）
      console.warn('[overlay-ticker] 订阅者回调抛错，本帧跳过、循环继续:', e);
    }
  });
  let pending = false;
  subs.forEach((s) => { if (s.dirty) pending = true; });
  if (pending) schedule();
  else publish();   // 全员停摆：循环已散，__overlayTickers.loops 归 0
}

/** 订阅共享循环；返回句柄（markDirty/stop）。首帧必定运行一次，之后按 maxFps 节律。 */
export function subscribe(fn: TickerTask, opts?: TickerOptions): TickerHandle {
  const fps = opts?.maxFps && opts.maxFps > 0 ? opts.maxFps : DEFAULT_MAX_FPS;
  const s: Sub = {
    fn,
    intervalMs: 1000 / fps,
    dirty: true,
    lastRun: Number.NEGATIVE_INFINITY,
    markDirty() { s.dirty = true; schedule(); },
    stop() {
      subs.delete(s);
      if (subs.size === 0 && rafId !== 0) { cancelAnimationFrame(rafId); rafId = 0; }
      publish();
    },
  };
  subs.add(s);
  schedule();
  return s;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (!pageHidden()) schedule(); });
}

/**
 * 相机键（审查项 #9 的门控判据）：字段口径与 useHotspotProjection.ts:71-73 逐字一致
 * —— position + quaternion + fov + zoom，4 位小数。编辑器贴片循环用它决定「相机没动就
 * 不跑 renderer.update(cam)」。
 */
export function cameraPoseKey(cam: THREE.Camera): string {
  const p = cam.position;
  const q = cam.quaternion;
  const fov = (cam as unknown as { fov?: number }).fov ?? '';
  const zoom = (cam as unknown as { zoom?: number }).zoom ?? '';
  return `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}|`
    + `${q.x.toFixed(4)},${q.y.toFixed(4)},${q.z.toFixed(4)},${q.w.toFixed(4)}|`
    + `${fov}|${zoom}`;
}
