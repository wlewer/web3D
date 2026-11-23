// P1b：多演员机位覆盖校验（纯几何，无 WebGL）。
// 判据：每个演员中心至少被全部机位覆盖；有演员漏拍时不允许进入出帧。
import type { StageActorSlot } from './stagePlan';
import type { CameraPose } from './types';

export interface StageCoverageResult {
  perCamera: { camId: string; covered: string[] }[];
  uncoveredActors: string[];
  actorCoverCounts: Record<string, number>;
  complete: boolean;
}

function normalize(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 0 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
}
function cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** 点是否落在相机视锥内（含 5% 边距，避免边界抖动） */
export function pointInCamera(
  cam: Pick<CameraPose, 'position' | 'target' | 'up'>,
  point: [number, number, number],
  fovDeg: number,
  aspect: number,
): boolean {
  const forward = normalize([
    cam.target[0] - cam.position[0],
    cam.target[1] - cam.position[1],
    cam.target[2] - cam.position[2],
  ]);
  const right = normalize(cross(forward, cam.up ?? [0, 1, 0]));
  const up = cross(right, forward);
  const d: [number, number, number] = [
    point[0] - cam.position[0],
    point[1] - cam.position[1],
    point[2] - cam.position[2],
  ];
  const z = dot(d, forward);
  if (z <= 0) return false;
  const tanV = Math.tan((fovDeg * Math.PI) / 360);
  const tanH = tanV * aspect;
  const x = dot(d, right) / z;
  const y = dot(d, up) / z;
  return Math.abs(y) <= tanV * 1.05 && Math.abs(x) <= tanH * 1.05;
}

/** 演员全身采样点：脚底/中心/头顶（position=脚底） */
export function actorSamplePoints(a: StageActorSlot): [number, number, number][] {
  const h = Math.max(0.1, a.heightM * Math.abs(a.scale || 1));
  const [x, y, z] = a.position;
  return [
    [x, y + 0.02, z],
    [x, y + h / 2, z],
    [x, y + h, z],
  ];
}

/** 同一机位必须同时看过脚底/中心/头顶，才算该演员被覆盖 */
export function checkStageCoverage(
  actors: StageActorSlot[],
  cameras: { camId: string; pose: Pick<CameraPose, 'position' | 'target' | 'up'> }[],
  fovDeg: number,
  aspect: number,
): StageCoverageResult {
  const counts: Record<string, number> = {};
  for (const a of actors) counts[a.instanceId] = 0;
  const perCamera = cameras.map((c) => {
    const covered = actors
      .filter((a) => actorSamplePoints(a).every((pt) => pointInCamera(c.pose, pt, fovDeg, aspect)))
      .map((a) => a.instanceId);
    for (const id of covered) counts[id] += 1;
    return { camId: c.camId, covered };
  });
  const uncoveredActors = actors.filter((a) => counts[a.instanceId] === 0).map((a) => a.instanceId);
  return { perCamera, uncoveredActors, actorCoverCounts: counts, complete: uncoveredActors.length === 0 };
}
