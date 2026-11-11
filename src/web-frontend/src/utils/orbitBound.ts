/**
 * 环绕边界几何（纯函数，2026-11-09）
 * ============================================================================
 * 需求：镜头不许出屋；**圆不够用**——长条画廊/走廊用圆要么圈到墙外、要么把半个走廊切掉，
 * 所以支持「多边形（划线）」边界；同时要能**限制高度**（地板~天花）。
 *
 * 与开源实现的关系：three.js OrbitControls / Babylon ArcRotateCamera 只提供球坐标限制
 * （距离/极角），没有 XZ 边界；社区通行做法是在每帧/change 回调里对 position 与 target
 * 做"投影回边界内"的钳制。本模块即那一步的几何实现（纯函数，前后端都能复用/单测）。
 *
 * 坐标：XZ 平面（世界米）；多边形按顶点顺序闭合，支持凹凸。
 */

export interface XZ {
  x: number;
  z: number;
}

/** 射线法：点是否在多边形内（含边界的处理交给调用方，钳制时先判 inside 再投影） */
export function pointInRing(x: number, z: number, ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    const intersect = ((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

/** 点到线段的最近点 */
function nearestOnSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): [number, number, number] {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-12) return [ax, az, Math.hypot(px - ax, pz - az)];
  let t = ((px - ax) * dx + (pz - az) * dz) / len2;
  t = Math.max(0, Math.min(1, t));
  const nx = ax + dx * t;
  const nz = az + dz * t;
  return [nx, nz, Math.hypot(px - nx, pz - nz)];
}

/** 多边形边上离点最近的位置（用于"越界后拉回边界"） */
export function nearestOnRing(x: number, z: number, ring: Array<[number, number]>): [number, number] {
  let best: [number, number] = [x, z];
  let bestD = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [nx, nz, d] = nearestOnSegment(x, z, ring[j][0], ring[j][1], ring[i][0], ring[i][1]);
    if (d < bestD) { bestD = d; best = [nx, nz]; }
  }
  return best;
}

/** 圆边界：越界则沿径向收到圆上 */
export function clampToCircle(x: number, z: number, cx: number, cz: number, r: number): [number, number] {
  const dx = x - cx;
  const dz = z - cz;
  const d = Math.hypot(dx, dz);
  if (d <= r || d < 1e-9) return [x, z];
  const k = r / d;
  return [cx + dx * k, cz + dz * k];
}

/** 统一入口：有 ring 用多边形，否则用圆；返回钳制后的 XZ 与是否发生移动 */
export function clampXZToBound(
  x: number,
  z: number,
  bound: { center: [number, number]; radius: number; ring?: Array<[number, number]> | null },
): { x: number; z: number; moved: boolean } {
  const ring = bound.ring && bound.ring.length >= 3 ? bound.ring : null;
  let nx = x;
  let nz = z;
  if (ring) {
    if (!pointInRing(x, z, ring)) [nx, nz] = nearestOnRing(x, z, ring);
  } else if (bound.radius > 0) {
    [nx, nz] = clampToCircle(x, z, bound.center[0], bound.center[1], bound.radius);
  }
  const moved = Math.abs(nx - x) > 1e-6 || Math.abs(nz - z) > 1e-6;
  return { x: nx, z: nz, moved };
}

/** 由轴对齐矩形生成顺时针（XZ）环 —— 长条走廊/画廊的默认边界 */
export function ringFromRect(minX: number, minZ: number, maxX: number, maxZ: number): Array<[number, number]> {
  const x0 = Math.min(minX, maxX);
  const x1 = Math.max(minX, maxX);
  const z0 = Math.min(minZ, maxZ);
  const z1 = Math.max(minZ, maxZ);
  return [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
}

/** 环的包围盒 */
export function ringBBox(ring: Array<[number, number]>): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

/** 环的质心与最大半径（圆兜底字段用） */
export function ringCenterRadius(ring: Array<[number, number]>): { center: [number, number]; radius: number } {
  let sx = 0; let sz = 0;
  for (const [x, z] of ring) { sx += x; sz += z; }
  const cx = sx / ring.length;
  const cz = sz / ring.length;
  let r = 0;
  for (const [x, z] of ring) r = Math.max(r, Math.hypot(x - cx, z - cz));
  return { center: [cx, cz], radius: Math.max(0.5, r) };
}
