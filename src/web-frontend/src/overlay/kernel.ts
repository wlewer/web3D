/**
 * kernel —— 悬浮层投影内核（一条 rAF 管所有元素，直接写 DOM，不触发 React）
 * ============================================================================
 * 三条不可妥协的纪律，每条都对应本仓已经付出过代价的一处真实缺陷：
 *
 *  ① **一条共享 ticker**。
 *     审查发现展厅每个 PanelBridge 自起一条 rAF 做离屏检查（12 面板 = 12 条 60fps 循环），
 *     编辑器同时挂着 6~8 条循环。再加一种 DOM 元素就多一条循环，是当初把主线程吃穿的路径。
 *
 *  ② **位置一律写 el.style，绝不每帧 setState**。
 *     useHotspotProjection 相机移动时最高 30 次/秒 setState；叠加 ComposerProvider
 *     的 context value 每次文档变更都新建（store.tsx 自述），一次拖拽就是全树重渲染。
 *     React 在这里只负责**节点集合**（挂载/卸载/换 kind），不负责位置。
 *
 *  ③ **空闲必须真跳过，且绝不逼 WebGL 出帧**。
 *     闸门照抄 useHotspotProjection：相机键 + 视口键都没变时 2s 内直接 return；
 *     有变化时限 30fps。内核只读 `getCamera()`，不调 `requestRender()`，
 *     也不持有 setContinuousRender 键 —— "悬浮层动、3D 不动"是设计而不是 bug。
 *
 * 剔除顺序按"便宜的先做"，任何一步判掉就不再往下花：
 *     视口尺寸 → 距离区间 → NDC/背后 → 视口裁剪 → 遮挡（每 5 帧、仅最近 ≤32 个）→ 避让
 *
 * @date 2026-11-07
 */
import * as THREE from 'three';
import { anchorOffsetPx, cameraKey, clampToViewport, isInsideViewport, metersToPx, projectPoint } from './project';
import { declutter, DEFAULT_MAX_EXPANDED, type DeclutterBox } from './declutter';
import { isOccluded, OCCLUDED_OPACITY, OCCLUSION_INTERVAL, OCCLUSION_MAX_PER_TICK } from './occlusion';
import type { OverlayHost, OverlaySpec, OverlayTier2, ProjectedState } from './types';

/** 相机背后的淡显值（★ 不硬隐藏：硬隐藏看起来像"卡片坏了"；沿用上一帧位置避免跳回中心） */
const BEHIND_OPACITY = 0.15;
/** 避让淡出档透明度 */
const FADED_OPACITY = 0.35;
/** p95 统计窗口（帧） */
const STATS_WINDOW = 120;
/** 视口裁剪边距（px）：出屏这么远才掉，保证贴边卡有反应时间 */
const VIEWPORT_MARGIN_PX = 240;

/**
 * 活跃循环登记表（dev 断言用）。
 * 「又多加了一条 rAF 循环」必须是可测的事实，而不是靠 code review 争论。
 * 探针读 `window.__overlayLoops` 断言循环总数不升反降。
 */
const loops = new Map<string, number>();
/**
 * 内核实例登记表（探针真源）。
 * ★ 为什么必须有：M1 的验收项是「内核 tick p95 < 3.5ms」，而这个数只有内核自己知道。
 *   没有这层出口，探针能报的就只剩 rAF 间隔（≈16.7ms）—— 那是浏览器的节奏，
 *   不是我们的开销，用它冒充 p95 会把结论整体带偏（本轮实测就发生过这次混淆）。
 */
const instances = new Map<string, OverlayKernel>();
if (typeof window !== 'undefined') {
  const w = window as unknown as Record<string, unknown>;
  w.__overlayLoops = loops;
  w.__overlayKernels = instances;
}
export function activeLoopCount(): number {
  let n = 0;
  loops.forEach((v) => { if (v > 0) n += 1; });
  return n;
}
/** 当前活着的内核实例（探针按 loopId 取 stats / p95TickMs） */
export function overlayKernels(): Array<{ id: string; p95TickMs: number; stats: OverlayKernelStats }> {
  return [...instances.entries()].map(([id, k]) => ({ id, p95TickMs: k.p95TickMs(), stats: k.stats }));
}

export interface OverlayKernelStats {
  ticks: number;
  idleSkips: number;
  lastTickMs: number;
  projected: number;
  culled: number;
  occlusionChecks: number;
  camKey: string;
}

export class OverlayKernel {
  private readonly host: OverlayHost;
  private readonly loopId: string;
  private raf = 0;
  private running = false;
  private frame = 0;
  private lastCamKey = '';
  /**
   * ★ 初值必须是 -Infinity：用 0 的话，第一帧的 `now - lastRun` 在 t=0 时为 0，
   *   会被 30fps 节流闸判成"还没到时间片"而直接跳过 —— 症状是首帧什么都不显示，
   *   要等相机动起来才出现（单测当场抓到，浏览器里则会被当成"卡片偶发不渲染"）。
   */
  private lastRun = Number.NEGATIVE_INFINITY;
  private readonly states = new Map<string, ProjectedState>();
  private readonly occluded = new Map<string, boolean>();
  private readonly samples: number[] = [];
  /** ★ 本 tick 的容器尺寸（宿主缓存优先；write() 里贴边裁切复用，不再二次读 DOM） */
  private lastRect: { width: number; height: number } | null = null;
  private readonly camPosV = new THREE.Vector3();
  private readonly targetV = new THREE.Vector3();
  readonly stats: OverlayKernelStats = {
    ticks: 0, idleSkips: 0, lastTickMs: 0, projected: 0, culled: 0, occlusionChecks: 0, camKey: '',
  };

  constructor(host: OverlayHost, loopId = 'overlay') {
    this.host = host;
    this.loopId = loopId;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    loops.set(this.loopId, (loops.get(this.loopId) ?? 0) + 1);
    instances.set(this.loopId, this);
    const tick = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(tick);
      const t0 = performance.now();
      this.runOnce(t0);
      this.stats.lastTickMs = performance.now() - t0;
      this.samples.push(this.stats.lastTickMs);
      if (this.samples.length > STATS_WINDOW) this.samples.shift();
      this.stats.ticks += 1;
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    loops.set(this.loopId, Math.max(0, (loops.get(this.loopId) ?? 1) - 1));
    instances.delete(this.loopId);
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** 规格集合变化（增删卡 / 换 kind / 改尺寸）后调用：下一帧强制全量重算，不等相机键 */
  invalidate(): void {
    this.lastCamKey = '';
  }

  /**
   * 单帧推进（公开入口给测试与 ?scdiag 手动核查用）。
   * ★ 为什么暴露：内核的闸门逻辑（空闲跳过 / 30fps 上限 / 遮挡每 5 帧）只有能
   *   **按帧号驱动**才可测；否则只能靠肉眼在浏览器里"感觉不卡"，那正是本仓不接受的验收方式。
   */
  runOnce(now: number): void {
    try {
      this.step(now);
      // ★ 同帧后置钩子（引线层用）。为什么要有它：宿主若自己再起一条 rAF 去画引线，
      //   就把本模块要消灭的"每元素一条循环"重新请了回来，而且两条循环必然错相位
      //   （引线比卡慢一帧）。挂在同一帧里是唯一正确的做法。
      this.onAfterStep?.(this);
    } catch (e) {
      // 内核抛错必须留痕且**不杀循环**：静默吞掉会让"卡片全都不显示"变成无从归因的玄学问题，
      // 而让它冒泡则会直接终止 rAF 链 —— 两种都是最难查的那类故障。
      console.warn('[overlay] 投影帧异常（已跳过该帧，循环继续）', e);
    }
  }

  /** 每帧投影落地后回调（引线、跟随层等"必须与卡同帧"的东西） */
  onAfterStep?: (kernel: OverlayKernel) => void;

  /** p95 tick 耗时（ms）——性能探针断言的就是这个数 */
  p95TickMs(): number {
    if (this.samples.length === 0) return 0;
    const s = [...this.samples].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
  }

  /** 单元素当前状态（引线层与检查器读它，不另算一份投影） */
  stateOf(id: string): ProjectedState | undefined {
    return this.states.get(id);
  }

  private step(now: number): void {
    const cam = this.host.getCamera();
    const el = this.host.getContainer();
    if (!cam || !el) return;
    // ★ 2026-11-26：优先用宿主缓存的尺寸（ResizeObserver 维护），没有才读 DOM
    const rect = this.host.getContainerRect?.() ?? el.getBoundingClientRect();
    this.lastRect = rect;
    if (rect.width === 0 || rect.height === 0) return;

    const specs = this.host.getSpecs();
    const key = cameraKey(cam, rect);
    const changed = key !== this.lastCamKey;

    const transient = this.host.isTransientActive?.() === true;
    // ★ 闸①：相机与视口都没变 → idleRerunMs 内整帧跳过（空闲主线程开销归零）
    //   瞬态拖拽期间必须每帧算（否则拖动会按"空闲"跳帧，视觉一卡一卡）
    if (!transient && !changed && now - this.lastRun < (this.host.idleRerunMs ?? 2000)) {
      this.stats.idleSkips += 1;
      return;
    }
    // ★ 闸②：有变化时限 maxFps（默认 30；DOM 卡不需要渲染帧率）
    if (!transient && now - this.lastRun < 1000 / (this.host.maxFps ?? 30)) return;
    this.lastRun = now;
    this.lastCamKey = key;
    this.stats.camKey = key;
    this.frame += 1;

    this.camPosV.set(cam.position.x, cam.position.y, cam.position.z);
    const camFov = (cam as { fov?: number }).fov ?? 60;
    const occluders = this.host.getOccluders?.() ?? [];
    // 遮挡是这堆判定里最贵的：每 OCCLUSION_INTERVAL 帧、只测最近的若干个
    const occlusionTick = occluders.length > 0 && this.frame % OCCLUSION_INTERVAL === 0;

    const byId = new Map<string, OverlaySpec>();
    const boxes: DeclutterBox[] = [];
    let projected = 0;
    let culled = 0;

    for (const s of specs) {
      if (!s.active) {
        this.hide(s.id);
        culled += 1;
        continue;
      }
      const p = projectPoint(cam, s.anchor[0], s.anchor[1], s.anchor[2], rect);
      const prev = this.states.get(s.id);
      const [ox, oy] = anchorOffsetPx(s.anchor9, s.sizePx.w, s.sizePx.h);
      // ★ offsetPx 是世界米偏移（2026-11-14 起）：随视深缩放，卡片相对锚点的世界距离恒定，
      //   镜头拉远才「钉在模型上」而不是跟着镜头飘（旧像素语义实测漂移 46%）。
      //   ppm 必须用**视线深度**（viewDepth），欧氏距离会让偏离画面中心的点 ppm 偏小 ⇒ 拖拽漂移。
      // ★ 2026-11-26 offsetWorld：直接把「锚点 + 世界向量」投到屏幕 —— 卡片钉在模型的同一侧，
      //   转镜头不再绕圆点摆；offsetPx 是屏幕轴偏移，保留给老数据（存在 offsetWorld 即忽略它）。
      const ow = s.offsetWorld;
      const hasOffsetWorld = !!ow && (ow[0] !== 0 || ow[1] !== 0 || ow[2] !== 0);
      const vis = hasOffsetWorld
        ? projectPoint(cam, s.anchor[0] + ow![0], s.anchor[1] + ow![1], s.anchor[2] + ow![2], rect)
        : p;
      const vd = Math.max(0.05, p.viewDepth);
      const bx = hasOffsetWorld
        ? vis.x + ox
        : p.x + ox + metersToPx(camFov, rect.height, vd, s.offsetPx[0]);
      const by = hasOffsetWorld
        ? vis.y + oy
        : p.y + oy + metersToPx(camFov, rect.height, vd, s.offsetPx[1]);

      const st: ProjectedState = {
        x: prev?.x ?? bx,
        y: prev?.y ?? by,
        // 锚点原始投影：贴边/引线都从这里起（用盒角当锚点会在夹取后指不回设备）
        ax: p.x,
        ay: p.y,
        inFront: vis.inFront,
        inViewport: true,
        distM: p.distM,
        occluded: false,
        tier: 'expanded',
        show: true,
      };

      // ① 距离区间（照 Cesium distanceDisplayCondition）——最便宜的剔除，先做
      const [nearM, farM] = s.distanceDisplay;
      if (p.distM < nearM || p.distM > farM) {
        st.show = false;
        this.states.set(s.id, st);
        this.write(s, st, 'hidden', false);
        culled += 1;
        continue;
      }

      // ② 相机背后：不硬隐藏（见 BEHIND_OPACITY 注释），沿用上一帧位置，且不参与避让占位
      if (!vis.inFront || vis.ndcZ < -1 || vis.ndcZ > 1) {
        this.states.set(s.id, st);
        this.write(s, st, 'expanded', false);
        projected += 1;
        continue;
      }

      st.x = bx;
      st.y = by;

      // ③ 视口裁剪（screen-edge 例外：它本来就要被夹回屏内）
      if (s.placement !== 'screen-edge' && !isInsideViewport(bx, by, rect.width, rect.height, VIEWPORT_MARGIN_PX)) {
        st.inViewport = false;
        st.show = false;
        this.states.set(s.id, st);
        this.write(s, st, 'hidden', false);
        culled += 1;
        continue;
      }

      // ④ 遮挡留到投影之后统一做（要按距离取最近 ≤K 个，循环内无法预知名次）
      byId.set(s.id, s);
      this.states.set(s.id, st);
      projected += 1;
      boxes.push({
        id: s.id, x: bx, y: by, w: s.sizePx.w, h: s.sizePx.h,
        priority: s.priority, distM: p.distM,
        allowOverlap: s.allowOverlap, ignorePlacement: s.ignorePlacement,
        paddingPx: s.paddingPx, collapsedHPx: s.collapsedHPx,
      });
    }

    // ── 遮挡：本仓最贵的一类判定，必须同时受"每 5 帧"与"最近 ≤K 个"两道闸 ──
    //   ★ 少了 K 这道闸，几十个元素就是几十条射线 × 每个遮挡盒，主线程直接被吃穿
    //     —— 这正是 2026-10-28 编辑器撤掉 DOM 投影的成因之一。
    //   远处的卡片即使判错也看不见，所以按距离升序取前 K 个是划算的近似。
    if (occlusionTick) {
      const ranked = boxes
        .slice()
        .sort((a, b) => a.distM - b.distM)
        .slice(0, OCCLUSION_MAX_PER_TICK);
      const tested = new Set<string>();
      for (const b of ranked) {
        const s = byId.get(b.id);
        const st = this.states.get(b.id);
        if (!s || !st) continue;
        if (s.occlusion === 'none' || s.placement === 'billboard') { st.occluded = false; this.occluded.set(s.id, false); continue; }
        this.targetV.set(s.anchor[0], s.anchor[1], s.anchor[2]);
        const hit = isOccluded(this.camPosV, this.targetV, occluders, s.instanceId);
        this.stats.occlusionChecks += 1;
        tested.add(s.id);
        st.occluded = hit;
        this.occluded.set(s.id, hit);
      }
      // 未参加本轮射线的：沿用上一次的判定（不重置，否则卡片会每 5 帧闪一下）
      for (const b of boxes) {
        if (tested.has(b.id)) continue;
        const st = this.states.get(b.id);
        if (st) st.occluded = this.occluded.get(b.id) === true;
      }
    } else {
      for (const b of boxes) {
        const st = this.states.get(b.id);
        if (st) st.occluded = this.occluded.get(b.id) === true;
      }
    }

    // ── 避让：全量投影帧才算一次（等价于"仅相机键变化时"，因为空闲帧根本进不到这里） ──
    const tiers = declutter(boxes, { width: rect.width, height: rect.height }, {
      maxExpanded: this.host.maxExpanded ?? DEFAULT_MAX_EXPANDED,
      disabled: this.host.declutterDisabled === true,
    });

    // ── 写 DOM（唯一出口） ──
    for (const b of boxes) {
      const s = byId.get(b.id);
      const st = this.states.get(b.id);
      if (!s || !st) continue;
      this.write(s, st, tiers.get(b.id) ?? 'expanded', true);
    }
    this.stats.projected = projected;
    this.stats.culled = culled;
  }

  private hide(id: string): void {
    const node = this.host.getElement(id);
    if (node) node.style.display = 'none';
  }

  /**
   * 单元素样式落地。
   * ★ 只写 transform / opacity / display / class —— 不写 width/height（触发重排）；
   *   尺寸由 React 在内容变化时写一次。
   */
  private write(s: OverlaySpec, st: ProjectedState, tier: OverlayTier2, inSet: boolean): void {
    const node = this.host.getElement(s.id);
    if (!node) return;
    // ★ 2026-11-22 billboard（跟随镜头）真实差异：无视遮挡与背后淡显，永远跟随锚点可见。
    //   此前 billboard 与 world 渲染完全一致（DOM 卡无朝向概念）⇒ 定位按钮「没逻辑」（用户实测）。
    //   三态语义：固定贴墙=被模型挡住会淡显（空间感）；跟随镜头=永远可见；屏幕边缘=贴边+引线。
    const isBillboard = s.placement === 'billboard';
    const occluded = st.occluded && s.occlusion !== 'none' && !isBillboard;

    let opacity = 1;
    let show = inSet && st.show && st.inViewport;
    if (!st.inFront) { opacity = isBillboard ? 1 : BEHIND_OPACITY; show = true; }   // 背后：billboard 不淡显，其余淡显保留
    if (occluded) {
      if (s.occlusion === 'hide') show = false;
      else opacity = Math.min(opacity, OCCLUDED_OPACITY);
    }
    if (tier === 'faded') opacity = Math.min(opacity, FADED_OPACITY);
    else if (tier === 'hidden') show = false;
    if (s.translucencyByDistance) {
      const [aNear, aFar] = s.translucencyByDistance;
      const t = Math.max(0, Math.min(1, (st.distM - 5) / Math.max(1, s.distanceDisplay[1] - 5)));
      opacity = Math.min(opacity, aNear + (aFar - aNear) * t);
    }

    let x = st.x;
    let y = st.y;
    if (s.placement === 'screen-edge') {
      const rect = this.lastRect ?? this.host.getContainerRect?.() ?? this.host.getContainer()?.getBoundingClientRect();
      if (rect) {
        // ★ 夹取用 st.x/st.y（盒角），引线锚点用 st.ax/st.ay（原始投影）—— 两者混用
        //   会导致"卡片贴边了、引线却指回自己"这类错位（project.test 已钉住该语义）
        const c = clampToViewport(st.x, st.y, s.sizePx.w, s.sizePx.h, rect, st.ax, st.ay);
        x = c.x;
        y = c.y;
      }
    }

    // ★ 瞬态拖拽偏移（屏幕 px，不写文档）：只有被拖的节点命中
    const off = this.host.getDragOffsetPx?.(s.id);
    const ox = off ? off[0] : 0;
    const oy = off ? off[1] : 0;
    node.style.transform = `translate3d(${(x + ox).toFixed(1)}px, ${(y + oy).toFixed(1)}px, 0)`;
    node.style.opacity = opacity.toFixed(2);
    // ★ display:none 而不是移除节点：反复挂载会让 240 节点的场景产生布局抖动
    node.style.display = show ? '' : 'none';
    if (tier === 'collapsed' && s.collapsedHPx > 0) {
      node.style.setProperty('--ov-collapsed-h', `${s.collapsedHPx}px`);
    }
    node.classList.toggle('ov--collapsed', inSet && tier === 'collapsed' && s.collapsedHPx > 0);
    node.classList.toggle('ov--occluded', occluded);
    node.classList.toggle('ov--behind', !st.inFront);
  }
}
