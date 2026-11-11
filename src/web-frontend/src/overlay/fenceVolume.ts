/**
 * fenceVolume —— 电子围栏的进出判据（纯函数，可单测，不碰 DOM/WebGL）
 * ============================================================================
 * 参考帧 img_170 的能力是「动态电子围栏 + 空间安全提示」：人走进煤气区域，
 * 画面立刻给出警示牌 + 地面字 + 红色渐晕。要做对，先要把**几何判定**写成可测的东西：
 *
 *   ① 判据是 2D 的：厂区围栏基本是竖直棱柱，地面轮廓决定"进没进去"，
 *      高度方向单独判（否则二楼走过一楼上方会被误报）；
 *   ② 必须**带滞回**：人站在边界线上时，浮点抖动会让 inside 判定逐帧翻转，
 *      表现为警示牌闪烁 + 语音导览重复播报。滞回的方向性选择见 FenceTracker 注释。
 *      （这是从判定数学推出来的必然，不是实测结论；M5 落地时要按计划的验收项
 *        真跑一遍「1s 内状态翻转次数 ≤ 1」才算数。）
 *
 * 与 `declutter.ts` 同一条纪律：纯函数 + 状态外置，渲染层只消费结果。
 *
 * @date 2026-11-07
 */

/** 围栏地面轮廓（世界坐标 [x, z]，按顺序围成一圈；首尾不必重复） */
export type FenceRing = Array<[number, number]>;

export interface FenceVolume {
  id: string;
  name?: string;
  ring: FenceRing;
  /** 生效高度区间（米，世界 Y）；缺省 = 不限高 */
  yRange?: [number, number];
  /** 滞回边距（米）：进入要越过 -hysteresis，离开要越过 +hysteresis */
  hysteresisM?: number;
}

/**
 * 射线法（even-odd）判 2D 点是否落在多边形内。
 * ★ 不做凸包假设：厂区通道围出来的形状经常是凹的（绕开一台设备），
 *   凸性假设会把凹进去的那块判成"在外面"。
 */
export function pointInRing(x: number, z: number, ring: FenceRing): boolean {
  const n = ring.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    const straddles = zi > z !== zj > z;
    if (!straddles) continue;
    const xInt = ((xj - xi) * (z - zi)) / (zj - zi) + xi;
    if (x < xInt) inside = !inside;
  }
  return inside;
}

/** 轮廓是否可用（≥3 个不重复顶点）。编排器落点前先判这个，否则会得到一个"永不触发"的假围栏。 */
export function isUsableRing(ring: unknown): ring is FenceRing {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  const seen = new Set<string>();
  for (const p of ring) {
    if (!Array.isArray(p) || p.length < 2) return false;
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return false;
    seen.add(`${p[0].toFixed(3)},${p[1].toFixed(3)}`);
  }
  return seen.size >= 3;
}

/** 不带滞回的瞬时判定（诊断与单测用；运行态请走 FenceTracker） */
export function insideFence(fence: FenceVolume, pos: [number, number, number]): boolean {
  if (!isUsableRing(fence.ring)) return false;
  if (fence.yRange) {
    const [y0, y1] = fence.yRange;
    if (pos[1] < Math.min(y0, y1) || pos[1] > Math.max(y0, y1)) return false;
  }
  return pointInRing(pos[0], pos[2], fence.ring);
}

/** 点到线段 ab 的最短距离（2D，世界米） */
function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 === 0) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

/** 点到轮廓边界的最短距离（米）——在边界上时为 0 */
export function distanceToRing(x: number, z: number, ring: FenceRing): number {
  let min = Infinity;
  for (let i = 0, n = ring.length; i < n; i += 1) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % n];
    const d = distToSegment(x, z, ax, az, bx, bz);
    if (d < min) min = d;
  }
  return min;
}

/**
 * 带滞回的进出跟踪器。
 *
 * ★ 滞回用「到边界的真实距离」，不用"顶点沿质心放射外扩"：
 *   厂区轮廓经常是凹的（绕开一台设备），放射外扩在凹角处会把边界推到一个
 *   与几何不相符的位置 —— 单测当场抓到（凹角内侧 0.2m 处被误判成已离开）。
 *   用距离判据后，规则是干净的：**在圈内 = IN；离圈超过 margin 才 = OUT**，
 *   站在边界线上的人保持 IN（宁可多报一次，也不要警示牌闪烁）。
 */
export class FenceTracker {
  private readonly state = new Map<string, boolean>();
  private readonly fences: FenceVolume[];

  constructor(fences: FenceVolume[]) {
    // ★ 显式赋值而不是 `constructor(private readonly …)` 参数属性：
    //   本仓 tsconfig 开了 erasableSyntaxOnly（编译产物必须可擦除类型语法），
    //   参数属性会直接编译报错，不是风格问题。
    this.fences = fences;
  }

  /** 返回**本轮新进入**与**本轮新离开**的围栏 id（边沿，不是集合） */
  update(pos: [number, number, number]): { entered: string[]; exited: string[] } {
    const entered: string[] = [];
    const exited: string[] = [];
    for (const f of this.fences) {
      const was = this.state.get(f.id) === true;
      const now = this.judge(f, pos, was);
      this.state.set(f.id, now);
      if (now && !was) entered.push(f.id);
      if (!now && was) exited.push(f.id);
    }
    return { entered, exited };
  }

  /** 当前处于围栏内的集合（渲染层初始化时用，避免"进来时已经在里面"漏报） */
  active(pos: [number, number, number]): string[] {
    const out: string[] = [];
    for (const f of this.fences) {
      const inFence = insideFence(f, pos);
      this.state.set(f.id, inFence);
      if (inFence) out.push(f.id);
    }
    return out;
  }

  private judge(f: FenceVolume, pos: [number, number, number], wasInside: boolean): boolean {
    if (!isUsableRing(f.ring)) return false;
    if (!this.heightOk(f, pos)) return false;
    const inside = pointInRing(pos[0], pos[2], f.ring);
    if (inside) return true;
    if (!wasInside) return false;
    // 已在圈内：只有离边界超过 margin 才算真正离开
    return distanceToRing(pos[0], pos[2], f.ring) <= Math.max(0, f.hysteresisM ?? 0.4);
  }

  private heightOk(f: FenceVolume, pos: [number, number, number]): boolean {
    if (!f.yRange) return true;
    const [y0, y1] = f.yRange;
    return pos[1] >= Math.min(y0, y1) && pos[1] <= Math.max(y0, y1);
  }
}
