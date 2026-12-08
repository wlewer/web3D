// P1b：动作范围包围盒。
// 静态网格包围盒只反映绑定姿态；倒地/挥手等动作会把骨骼伸到盒外，导致取景裁切。
// 按当前 clip 采样骨骼世界坐标并入包围盒，用纯函数计算，便于单测。
export interface Aabb {
  min: [number, number, number];
  max: [number, number, number];
}

export function aabbFromPoints(points: [number, number, number][]): Aabb | null {
  if (!points.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const [x, y, z] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  if (!Number.isFinite(minX)) return null;
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

export function padAabb(a: Aabb, padM: number): Aabb {
  const p = Math.max(0, padM);
  return {
    min: [a.min[0] - p, a.min[1] - p, a.min[2] - p],
    max: [a.max[0] + p, a.max[1] + p, a.max[2] + p],
  };
}

export function unionAabb(a: Aabb, b: Aabb): Aabb {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

/** 采样时刻：覆盖整段 clip，含首尾 */
export function sampleTimes(durationSec: number, samples = 9): number[] {
  const d = Math.max(0, durationSec);
  if (samples < 2 || d === 0) return [0];
  return Array.from({ length: samples }, (_, i) => (d * i) / (samples - 1));
}
