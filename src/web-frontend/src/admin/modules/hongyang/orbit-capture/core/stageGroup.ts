// P1b：把一个或多个演员槽合成「整组包围球」，供 4D 阵列取景使用。
// 演员尺寸优先用模型库高度；缺失按 1m 估计（只影响取景，不改演员变换）。
import type { StageActorSlot } from './stagePlan';
import type { ModelBounds } from './types';
import { captureDistance } from './trajectory';

export function stageGroupBounds(
  actors: StageActorSlot[],
  defaultHeightM = 1,
): ModelBounds | null {
  if (!actors.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const a of actors) {
    const r = Math.max(0.05, (a.heightM || defaultHeightM) * Math.abs(a.scale || 1) / 2);
    const [x, y, z] = a.position;
    minX = Math.min(minX, x - r); maxX = Math.max(maxX, x + r);
    minY = Math.min(minY, y - r); maxY = Math.max(maxY, y + r);
    minZ = Math.min(minZ, z - r); maxZ = Math.max(maxZ, z + r);
  }
  const center: [number, number, number] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  let radius = 0;
  for (const a of actors) {
    const r = Math.max(0.05, (a.heightM || defaultHeightM) * Math.abs(a.scale || 1) / 2);
    const d = Math.hypot(a.position[0] - center[0], a.position[1] - center[1], a.position[2] - center[2]);
    radius = Math.max(radius, d + r);
  }
  const size: [number, number, number] = [maxX - minX, maxY - minY, maxZ - minZ];
  return { center, radius, size };
}

/** 整组阵列基准距离：安全取景距离 × 用户距离系数（与单模型同一口径） */
export function stageRigDistance(
  bounds: ModelBounds,
  fovDeg: number,
  aspect: number,
  radiusScale = 1,
): number {
  const k = Number.isFinite(radiusScale) && radiusScale > 0 ? radiusScale : 1;
  return captureDistance(bounds, fovDeg, aspect) * k;
}
