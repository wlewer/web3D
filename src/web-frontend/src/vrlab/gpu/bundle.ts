/**
 * VRLab · GPU 路径的数据层（纯函数，可单测）
 * ---------------------------------------------------------------------------
 * 职责边界（这是拆模块的**主要目的**）：
 *   - 这里只有"字节 → 数组""bbox → 屏幕像素""像素 → 档位"这类**纯计算**；
 *   - 不碰 WebGPU、不碰 DOM，因此可以直接在 vitest 里断言。
 * 渲染器（splatRenderer.ts）只负责 GPU 资源与管线，UI 只负责交互。
 */

/** 单颗 splat 的字段数（14 = 无 SH；23 = 含 SH1 的 9 个系数） */
export const STRIDE_NO_SH = 14;
export const STRIDE_SH1 = 23;
/** 含 SH1+SH2（8 系数 × 3 通道 = 24）的步长 */
export const STRIDE_SH2 = 38;
/** 每颗高斯的 SH 系数个数（SH1:9 / SH2:24） */
export const SH_FLOATS_SH2 = 24;

/** v3 量化格式：32B/高斯（pos f32 + scale/quat/color/alpha/SH1 量化） */
export function isV3(ab: ArrayBuffer): boolean {
  return ab.byteLength >= 16 && new Uint8Array(ab, 0, 4).every((b, i) => b === 'VGS3'.charCodeAt(i));
}

/** 解码 v3 → 与 v2 相同的数组布局（供渲染器直接上传） */
export function parseBundleV3(ab: ArrayBuffer): SplatData {
  const dv = new DataView(ab);
  const count = dv.getUint32(4, true);
  const REC = 33; // pos6 + scale6 + quat8 + rgb3 + alpha1 + sh9
  const bmnx = dv.getFloat32(16, true), bmny = dv.getFloat32(20, true), bmnz = dv.getFloat32(24, true);
  const bmxx = dv.getFloat32(28, true), bmxy = dv.getFloat32(32, true), bmxz = dv.getFloat32(36, true);
  const dq = (q: number, mn: number, mx: number) => mn + ((q + 32767) / 65534) * (mx - mn);
  const pos = new Float32Array(count * 4);
  const col = new Float32Array(count * 4);
  const scl = new Float32Array(count * 4);
  const qtn = new Float32Array(count * 4);
  const sh1 = new Float32Array(count * 9);
  let o = 40;
  for (let i = 0; i < count; i += 1, o += REC) {
    pos[i * 4] = dq(dv.getInt16(o, true), bmnx, bmxx);
    pos[i * 4 + 1] = dq(dv.getInt16(o + 2, true), bmny, bmxy);
    pos[i * 4 + 2] = dq(dv.getInt16(o + 4, true), bmnz, bmxz);
    pos[i * 4 + 3] = 1;
    for (let k = 0; k < 3; k += 1) {
      const v = dv.getInt16(o + 6 + k * 2, true) / (32767 / 12) - 12; // 反量化 log-scale（i16）
      scl[i * 4 + k] = Math.exp(v);
    }
    let q0 = 0, q1 = 0, q2 = 0, q3 = 0;
    q0 = dv.getInt16(o + 12, true) / 32767; q1 = dv.getInt16(o + 14, true) / 32767;
    q2 = dv.getInt16(o + 16, true) / 32767; q3 = dv.getInt16(o + 18, true) / 32767;
    const ql = Math.hypot(q0, q1, q2, q3) || 1;
    qtn[i * 4] = q0 / ql; qtn[i * 4 + 1] = q1 / ql; qtn[i * 4 + 2] = q2 / ql; qtn[i * 4 + 3] = q3 / ql;
    col[i * 4] = dv.getUint8(o + 20) / 255;
    col[i * 4 + 1] = dv.getUint8(o + 21) / 255;
    col[i * 4 + 2] = dv.getUint8(o + 22) / 255;
    col[i * 4 + 3] = dv.getUint8(o + 23) / 255;
    for (let k = 0; k < 9; k += 1) sh1[i * 9 + k] = dv.getInt8(o + 24 + k) / 254;
  }
  return { count, pos, col, scl, qtn, sh1, shStride: 9, bounds: { min: [bmnx, bmny, bmnz], max: [bmxx, bmxy, bmxz] } };
}

export interface SplatData {
  count: number;
  pos: Float32Array; // xyz + 1
  col: Float32Array; // rgb + a
  scl: Float32Array; // sx, sy, sz + 0
  qtn: Float32Array; // xyzw
  sh1: Float32Array | null; // count × shStride（无 SH 时为 null）
  /** 每颗的 SH 系数个数：0 / 9（SH1）/ 24（SH1+SH2） */
  shStride: number;
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
}

/** 解析 bundle：[u32 count][u32 stride][每颗 stride 个 f32] */
export function parseBundle(ab: ArrayBuffer): SplatData {
  if (isV3(ab)) return parseBundleV3(ab);
  const head = new Uint32Array(ab, 0, 2);
  const count = head[0];
  const stride = head[1] || STRIDE_NO_SH;
  const f = new Float32Array(ab, 8, count * stride);
  const pos = new Float32Array(count * 4);
  const col = new Float32Array(count * 4);
  const scl = new Float32Array(count * 4);
  const qtn = new Float32Array(count * 4);
  const shN = stride >= STRIDE_SH2 ? SH_FLOATS_SH2 : stride >= STRIDE_SH1 ? 9 : 0;
  const sh1 = shN ? new Float32Array(count * shN) : null;
  const shStride = shN;
  let mnx = Infinity, mny = Infinity, mnz = Infinity;
  let mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const o = i * stride;
    const x = f[o], y = f[o + 1], z = f[o + 2];
    pos[i * 4] = x; pos[i * 4 + 1] = y; pos[i * 4 + 2] = z; pos[i * 4 + 3] = 1;
    scl[i * 4] = f[o + 3]; scl[i * 4 + 1] = f[o + 4]; scl[i * 4 + 2] = f[o + 5];
    qtn[i * 4] = f[o + 6]; qtn[i * 4 + 1] = f[o + 7]; qtn[i * 4 + 2] = f[o + 8]; qtn[i * 4 + 3] = f[o + 9];
    col[i * 4] = f[o + 10]; col[i * 4 + 1] = f[o + 11]; col[i * 4 + 2] = f[o + 12];
    col[i * 4 + 3] = Math.min(1, Math.max(0, f[o + 13])); // alpha 原样（生成器已做 sigmoid）
    if (sh1) for (let k = 0; k < shStride; k += 1) sh1[i * shStride + k] = f[o + 14 + k];
    if (x < mnx) mnx = x; if (y < mny) mny = y; if (z < mnz) mnz = z;
    if (x > mxx) mxx = x; if (y > mxy) mxy = y; if (z > mxz) mxz = z;
  }
  return {
    count, pos, col, scl, qtn, sh1, shStride: shN,
    bounds: count ? { min: [mnx, mny, mnz], max: [mxx, mxy, mxz] } : null,
  };
}

/** 把多块数据拼进已有缓冲（前端，容量上限 cap） */
/** 带世界偏移的拼接（规模化夹具：同一份瓦片数据摆到不同位置） */
export function concatIntoWithOffset(
  dst: { pos: Float32Array; col: Float32Array; scl: Float32Array; qtn: Float32Array; sh1: Float32Array; shStride: number },
  src: SplatData,
  offset: number,
  cap: number,
  world: [number, number, number],
): number {
  const n = concatInto(dst, src, offset, cap);
  for (let i = 0; i < n; i += 1) {
    const d = (offset + i) * 4;
    dst.pos[d] += world[0];
    dst.pos[d + 1] += world[1];
    dst.pos[d + 2] += world[2];
  }
  return n;
}

export function concatInto(
  dst: { pos: Float32Array; col: Float32Array; scl: Float32Array; qtn: Float32Array; sh1: Float32Array; shStride: number },
  src: SplatData,
  offset: number,
  cap: number,
): number {
  const n = Math.min(src.count, cap - offset);
  for (let i = 0; i < n; i += 1) {
    const d = (offset + i) * 4;
    dst.pos[d] = src.pos[i * 4]; dst.pos[d + 1] = src.pos[i * 4 + 1]; dst.pos[d + 2] = src.pos[i * 4 + 2]; dst.pos[d + 3] = 1;
    dst.col[d] = src.col[i * 4]; dst.col[d + 1] = src.col[i * 4 + 1]; dst.col[d + 2] = src.col[i * 4 + 2]; dst.col[d + 3] = src.col[i * 4 + 3];
    dst.scl[d] = src.scl[i * 4]; dst.scl[d + 1] = src.scl[i * 4 + 1]; dst.scl[d + 2] = src.scl[i * 4 + 2]; dst.scl[d + 3] = 0;
    dst.qtn[d] = src.qtn[i * 4]; dst.qtn[d + 1] = src.qtn[i * 4 + 1]; dst.qtn[d + 2] = src.qtn[i * 4 + 2]; dst.qtn[d + 3] = src.qtn[i * 4 + 3];
    if (src.sh1 && src.shStride > 0) {
      const n = Math.min(src.shStride, dst.shStride); // 目标步长更小就截断（SH2→SH1 时保留低阶）
      for (let k = 0; k < n; k += 1) dst.sh1[(offset + i) * dst.shStride + k] = src.sh1[i * src.shStride + k];
    }
  }
  return n;
}

export interface TileBox {
  min: [number, number, number];
  max: [number, number, number];
}

export interface TileLevel {
  ratio: number;
  url: string;
  count?: number;
}

export interface TileSpec {
  index: number;
  bbox: TileBox;
  offset?: [number, number, number];
  levels: TileLevel[];
}

export interface TileManifest {
  bounds?: TileBox;
  tiles: TileSpec[];
}

/**
 * 选层（SSE 近似）：块的**屏幕像素高度** ≥ hi ⇒ 最高档；≥ lo ⇒ 中档；否则最轻档。
 * @param px   块对角线在屏幕上的像素长度
 * @param lah  100% 档阈值
 * @param lal  50% 档阈值
 */
export function pickLevelRatio(px: number, lah: number, lal: number, levels: TileLevel[]): number {
  const ratios = levels.map((l) => l.ratio).sort((a, b) => b - a);
  if (!ratios.length) return 100;
  const hi = ratios[0];
  const mid = ratios.find((r) => r < hi) ?? hi;
  const lo = ratios[ratios.length - 1];
  if (px >= lah) return hi;
  if (px >= lal) return mid;
  return lo;
}

/**
 * N 档自适应选层：连续按屏幕像素挑档，而不是固定 3 档阈值。
 * @param px      块在屏幕上的像素尺寸
 * @param levels  可用档位（ratio 越大越精细）
 * @param target100 认为"需要 100% 档"的像素尺寸（等价于旧 lah）
 * 规则：理想 ratio = clamp(px / target100 * 100, 最粗, 100)，再取不超过它的最精细档。
 * 这样 4 档（100/50/25/12.5）、5 档都能自然工作。
 */
export function pickLevelAdaptive(px: number, levels: TileLevel[], target100 = 420): number {
  const ratios = levels.map((l) => l.ratio).sort((a, b) => b - a);
  if (!ratios.length) return 100;
  const ideal = Math.max(ratios[ratios.length - 1], Math.min(100, (px / Math.max(1, target100)) * 100));
  // 取"不超过 ideal 的最精细档"，若都超过则取最粗档
  let best = ratios[ratios.length - 1];
  for (const r of ratios) {
    if (r <= ideal) { best = r; break; }
  }
  return best;
}

/** 块中心（含 offset） */
export function tileCenter(t: TileSpec): [number, number, number] {
  const [x0, y0, z0] = t.bbox.min;
  const [x1, y1, z1] = t.bbox.max;
  const o = t.offset ?? [0, 0, 0];
  return [(x0 + x1) / 2 + o[0], (y0 + y1) / 2 + o[1], (z0 + z1) / 2 + o[2]];
}

/** 块对角线长度（世界单位） */
export function tileDiag(t: TileSpec): number {
  const [x0, y0, z0] = t.bbox.min;
  const [x1, y1, z1] = t.bbox.max;
  return Math.hypot(x1 - x0, y1 - y0, z1 - z0);
}

/**
 * 相机可见性 + 屏幕像素：返回 depth（沿视线）与 px（像素高度），不可见返回 null。
 * cam.fwd 必须是**前向**（从相机指向场景）。
 */
export function projectTile(
  t: TileSpec,
  cam: { eye: number[]; fwd: number[]; focal: number },
): { depth: number; px: number } | null {
  const c = tileCenter(t);
  const dx = c[0] - cam.eye[0], dy = c[1] - cam.eye[1], dz = c[2] - cam.eye[2];
  const depth = dx * cam.fwd[0] + dy * cam.fwd[1] + dz * cam.fwd[2];
  if (depth <= 0.05) return null;
  return { depth, px: (tileDiag(t) / depth) * cam.focal };
}

/** 选择要加载的块 + 档位（纯函数：给定相机 → 计划） */
export function planTiles(
  mf: TileManifest,
  cam: { eye: number[]; fwd: number[]; focal: number },
  opts: { lah: number; lal: number },
): Array<{ tile: TileSpec; level: TileLevel; depth: number; px: number }> {
  const out: Array<{ tile: TileSpec; level: TileLevel; depth: number; px: number }> = [];
  for (const t of mf.tiles) {
    const p = projectTile(t, cam);
    if (!p) continue;
    const ratio = pickLevelRatio(p.px, opts.lah, opts.lal, t.levels);
    const level = t.levels.find((l) => l.ratio === ratio) ?? t.levels[t.levels.length - 1];
    if (!level) continue;
    out.push({ tile: t, level, depth: p.depth, px: p.px });
  }
  return out;
}


// ───────────────────────────────────────────────────────────────────────────
// 地图级瓦片调度：视锥剔除 + 屏幕重要度排序 + 预算截断（核心能力）
// ───────────────────────────────────────────────────────────────────────────

/** 从 viewProj（列主序 16）提取 6 个视锥平面 [a,b,c,d]（法线朝内） */
export function frustumPlanes(m: Float32Array | number[]): number[][] {
  const p = (i: number) => m[i];
  // 行主序取矩阵元素：m[col*4+row]
  const r0 = [p(0), p(4), p(8), p(12)];
  const r1 = [p(1), p(5), p(9), p(13)];
  const r2 = [p(2), p(6), p(10), p(14)];
  const r3 = [p(3), p(7), p(11), p(15)];
  const add = (a: number[], b: number[]) => [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]];
  const norm = (pl: number[]) => {
    const l = Math.hypot(pl[0], pl[1], pl[2]) || 1;
    return [pl[0] / l, pl[1] / l, pl[2] / l, pl[3] / l];
  };
  return [
    norm(add(r3, r0)), // left
    norm(sub(r3, r0)), // right
    norm(add(r3, r1)), // bottom
    norm(sub(r3, r1)), // top
    norm(add(r3, r2)), // near
    norm(sub(r3, r2)), // far
  ];
}

/** 包围盒是否与视锥相交（用"正/负顶点"判定，保守但便宜） */
export function bboxInFrustum(box: TileBox, planes: number[][]): boolean {
  for (const [a, b, c, d] of planes) {
    // 取该平面法线方向上的最远点
    const px = a >= 0 ? box.max[0] : box.min[0];
    const py = b >= 0 ? box.max[1] : box.min[1];
    const pz = c >= 0 ? box.max[2] : box.min[2];
    if (a * px + b * py + c * pz + d < 0) return false;
  }
  return true;
}

/** 包围盒在屏幕上的近似像素尺寸（投影 8 角取 NDC 包围盒） */
export function bboxScreenPx(box: TileBox, viewProj: Float32Array | number[], w: number, h: number): number {
  const m = viewProj;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < 8; i += 1) {
    const x = i & 1 ? box.max[0] : box.min[0];
    const y = i & 2 ? box.max[1] : box.min[1];
    const z = i & 4 ? box.max[2] : box.min[2];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 1e-4) return Number.POSITIVE_INFINITY; // 角点跑到相机后面：当作极大（保守保留）
    const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / cw;
    const cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw;
    if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
    if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
  }
  const px = ((maxX - minX) / 2) * w;
  const py = ((maxY - minY) / 2) * h;
  return Math.max(px, py);
}

export interface PlanOptions {
  lah: number;
  lal: number;
  /** 最多选多少块（地图式调度：可视范围有限） */
  maxTiles: number;
  /** 参与渲染的高斯总预算（容量/内存边界） */
  maxSplats: number;
}

/**
 * 地图式瓦片调度：
 *  1) 视锥剔除（bbox vs 6 平面）
 *  2) 按屏幕像素重要度排序（近大远小）
 *  3) 按像素阈值选档（SSE）
 *  4) 预算截断：块数 / 高斯总数不超过上限
 * 这样"帧成本只与可视范围有关"，与资产总量无关。
 */
export function planTilesCulled(
  mf: TileManifest,
  view: { viewProj: Float32Array | number[]; w: number; h: number },
  opts: PlanOptions,
): Array<{ tile: TileSpec; level: TileLevel; px: number; depth: number }> {
  const planes = frustumPlanes(view.viewProj);
  const cand: Array<{ tile: TileSpec; px: number; depth: number }> = [];
  for (const t of mf.tiles) {
    const box: TileBox = {
      min: [t.bbox.min[0] + (t.offset?.[0] ?? 0), t.bbox.min[1] + (t.offset?.[1] ?? 0), t.bbox.min[2] + (t.offset?.[2] ?? 0)],
      max: [t.bbox.max[0] + (t.offset?.[0] ?? 0), t.bbox.max[1] + (t.offset?.[1] ?? 0), t.bbox.max[2] + (t.offset?.[2] ?? 0)],
    };
    if (!bboxInFrustum(box, planes)) continue;
    let px = bboxScreenPx(box, view.viewProj, view.w, view.h);
    // 角点跑到相机后面（含"相机在盒内"）⇒ 视为极大并**保留**：这是脚下的屋子，丢了就空了
    if (!Number.isFinite(px)) px = 1e6;
    if (!(px > 0.5)) continue;
    const c = tileCenter(t);
    cand.push({ tile: t, px, depth: Math.hypot(c[0], c[1], c[2]) });
  }
  cand.sort((a, b) => b.px - a.px); // 重要的先上（地图式渐进）
  const out: Array<{ tile: TileSpec; level: TileLevel; px: number; depth: number }> = [];
  let splats = 0;
  for (const c of cand) {
    if (out.length >= opts.maxTiles) break;
    const ratio = pickLevelAdaptive(c.px, c.tile.levels, opts.lah);
    const level = c.tile.levels.find((l) => l.ratio === ratio) ?? c.tile.levels[c.tile.levels.length - 1];
    if (!level) continue;
    const n = level.count ?? 70000;
    if (splats + n > opts.maxSplats && out.length > 0) continue; // 预算不够就跳过这块
    splats += n;
    out.push({ tile: c.tile, level, px: c.px, depth: c.depth });
  }
  return out;
}


// ───────────────────────────────────────────────────────────────────────────
// 档位滞后（防抖）与常驻预算（LRU）
// ───────────────────────────────────────────────────────────────────────────

/**
 * 档位滞后：像素尺寸必须**越过阈值的一定余量**才换档，避免在阈值附近来回抖（地图里表现为"糊一下又清一下"）。
 * h=0.2 表示：升档要多出 20% 像素、降档要低 20% 像素。
 */
export class LevelHysteresis {
  private cur = new Map<number, number>();
  private readonly h: number;
  constructor(h = 0.2) { this.h = h; }

  /** 决策某块应取的档位比例（levels 为可选档位列表） */
  decide(tileIndex: number, px: number, lah: number, lal: number, levels: TileLevel[]): number {
    const ratios = levels.map((l) => l.ratio).sort((a, b) => b - a);
    if (!ratios.length) return 100;
    const prev = this.cur.get(tileIndex);
    if (prev == null) {
      const r = pickLevelRatio(px, lah, lal, levels);
      this.cur.set(tileIndex, r);
      return r;
    }
    const hi = ratios[0];
    const mid = ratios.find((r) => r < hi) ?? hi;
    const lo = ratios[ratios.length - 1];
    let next = prev;
    if (prev === hi) {
      if (px < lah * (1 - this.h)) next = px >= lal ? mid : lo;
    } else if (prev === mid) {
      if (px >= lah * (1 + this.h)) next = hi;
      else if (px < lal * (1 - this.h)) next = lo;
    } else {
      if (px >= lal * (1 + this.h)) next = px >= lah ? hi : mid;
    }
    if (next !== prev) this.cur.set(tileIndex, next);
    return next;
  }

  /** 自适应版：连续选档 + 滞后余量（升级需 px 超过上一档边界 20%，降档需低于 20%） */
  decideAdaptive(tileIndex: number, px: number, levels: TileLevel[], target100 = 420): number {
    const want = pickLevelAdaptive(px, levels, target100);
    const prev = this.cur.get(tileIndex);
    if (prev == null) { this.cur.set(tileIndex, want); return want; }
    if (want === prev) return prev;
    const edge = (ratio: number) => (target100 * ratio) / 100; // 该档的像素边界
    if (want > prev) {
      if (px >= edge(prev) * (1 + this.h)) { this.cur.set(tileIndex, want); return want; }
    } else if (px <= edge(prev) / (1 + this.h)) {
      this.cur.set(tileIndex, want); return want;
    }
    return prev;
  }

  forget(tileIndex: number): void {
    this.cur.delete(tileIndex);
  }

  size(): number {
    return this.cur.size;
  }
}

/**
 * 常驻预算（LRU）：按字节预算淘汰最久未用的块。
 * 与"选中集合"配合使用：先 touch 本次要用的块，再 evictToBudget 拿到应淘汰的键。
 */
export class ResidencyCache {
  private entries = new Map<string, { bytes: number; last: number }>();
  private clock = 0;

  touch(key: string, bytes: number): void {
    this.clock += 1;
    const e = this.entries.get(key);
    if (e) {
      e.bytes = bytes;
      e.last = this.clock;
    } else {
      this.entries.set(key, { bytes, last: this.clock });
    }
  }

  /** 返回需要淘汰的键（最久未用的先淘汰），使总字节 ≤ budgetBytes */
  evictToBudget(budgetBytes: number): string[] {
    let total = 0;
    for (const e of this.entries.values()) total += e.bytes;
    if (total <= budgetBytes) return [];
    const byAge = [...this.entries.entries()].sort((a, b) => a[1].last - b[1].last);
    const out: string[] = [];
    for (const [k, e] of byAge) {
      if (total <= budgetBytes) break;
      total -= e.bytes;
      out.push(k);
      this.entries.delete(k);
    }
    return out;
  }

  totalBytes(): number {
    let t = 0;
    for (const e of this.entries.values()) t += e.bytes;
    return t;
  }

  count(): number {
    return this.entries.size;
  }
}
