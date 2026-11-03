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

export interface SplatData {
  count: number;
  pos: Float32Array; // xyz + 1
  col: Float32Array; // rgb + a
  scl: Float32Array; // sx, sy, sz + 0
  qtn: Float32Array; // xyzw
  sh1: Float32Array | null; // 9 × count（无 SH 时为 null）
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
}

/** 解析 bundle：[u32 count][u32 stride][每颗 stride 个 f32] */
export function parseBundle(ab: ArrayBuffer): SplatData {
  const head = new Uint32Array(ab, 0, 2);
  const count = head[0];
  const stride = head[1] || STRIDE_NO_SH;
  const f = new Float32Array(ab, 8, count * stride);
  const pos = new Float32Array(count * 4);
  const col = new Float32Array(count * 4);
  const scl = new Float32Array(count * 4);
  const qtn = new Float32Array(count * 4);
  const sh1 = stride >= STRIDE_SH1 ? new Float32Array(count * 9) : null;
  let mnx = Infinity, mny = Infinity, mnz = Infinity;
  let mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const o = i * stride;
    const x = f[o], y = f[o + 1], z = f[o + 2];
    pos[i * 4] = x; pos[i * 4 + 1] = y; pos[i * 4 + 2] = z; pos[i * 4 + 3] = 1;
    scl[i * 4] = f[o + 3]; scl[i * 4 + 1] = f[o + 4]; scl[i * 4 + 2] = f[o + 5];
    qtn[i * 4] = f[o + 6]; qtn[i * 4 + 1] = f[o + 7]; qtn[i * 4 + 2] = f[o + 8]; qtn[i * 4 + 3] = f[o + 9];
    col[i * 4] = f[o + 10]; col[i * 4 + 1] = f[o + 11]; col[i * 4 + 2] = f[o + 12];
    col[i * 4 + 3] = Math.min(1, f[o + 13] * 2);
    if (sh1) for (let k = 0; k < 9; k += 1) sh1[i * 9 + k] = f[o + 14 + k];
    if (x < mnx) mnx = x; if (y < mny) mny = y; if (z < mnz) mnz = z;
    if (x > mxx) mxx = x; if (y > mxy) mxy = y; if (z > mxz) mxz = z;
  }
  return {
    count, pos, col, scl, qtn, sh1,
    bounds: count ? { min: [mnx, mny, mnz], max: [mxx, mxy, mxz] } : null,
  };
}

/** 把多块数据拼进已有缓冲（前端，容量上限 cap） */
export function concatInto(
  dst: { pos: Float32Array; col: Float32Array; scl: Float32Array; qtn: Float32Array; sh1: Float32Array },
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
    if (src.sh1) for (let k = 0; k < 9; k += 1) dst.sh1[(offset + i) * 9 + k] = src.sh1[i * 9 + k];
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
