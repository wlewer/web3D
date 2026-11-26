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
  // 约定：演员 position 是脚底/接触面，heightM 是身高；向上延伸而不是以 position 为中心
  for (const a of actors) {
    const h = Math.max(0.1, (a.heightM || defaultHeightM) * Math.abs(a.scale || 1));
    const half = h / 2;
    const [x, y, z] = a.position;
    minX = Math.min(minX, x - half); maxX = Math.max(maxX, x + half);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y + h);
    minZ = Math.min(minZ, z - half); maxZ = Math.max(maxZ, z + half);
  }
  const center: [number, number, number] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  let radius = 0;
  for (const a of actors) {
    const h = Math.max(0.1, (a.heightM || defaultHeightM) * Math.abs(a.scale || 1));
    const half = h / 2;
    const cy = a.position[1] + half;
    const d = Math.hypot(a.position[0] - center[0], cy - center[1], a.position[2] - center[2]);
    radius = Math.max(radius, d + half);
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
