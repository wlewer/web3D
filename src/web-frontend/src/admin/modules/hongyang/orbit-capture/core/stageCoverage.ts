// P1b：多演员机位覆盖校验（纯几何，无 WebGL）。
// 判据：每个演员中心至少被全部机位覆盖；有演员漏拍时不允许进入出帧。
import type { StageActorSlot } from './stagePlan';
import type { CameraPose } from './types';

export interface StageCoverageResult {
  perCamera: { camId: string; covered: string[]; occluded: string[] }[];
  uncoveredActors: string[];
  actorCoverCounts: Record<string, number>;
  /** 入镜但被其他演员挡住的 (机位,演员) 对数 */
  occludedPairs: number;
  complete: boolean;
}

export interface ActorBox {
  min: [number, number, number];
  max: [number, number, number];
}

/** 演员遮挡体积：按身高估的直立盒（够用于“是否被同场演员挡住”） */
export function actorOccluder(a: StageActorSlot): ActorBox {
  const h = Math.max(0.1, a.heightM * Math.abs(a.scale || 1));
  const halfW = Math.max(0.12, h * 0.15);
  const [x, y, z] = a.position;
  return {
    min: [x - halfW, y, z - halfW],
    max: [x + halfW, y + h, z + halfW],
  };
}

/** 线段 p0→p1 是否穿过盒子（排除两端点附近，避免演员自身/端点误判） */
export function segmentHitsBox(p0: [number, number, number], p1: [number, number, number], box: ActorBox, eps = 0.01): boolean {
  let tmin = 0;
  let tmax = 1;
  for (let i = 0; i < 3; i += 1) {
    const d = p1[i] - p0[i];
    if (Math.abs(d) < 1e-9) {
      if (p0[i] < box.min[i] || p0[i] > box.max[i]) return false;
      continue;
    }
    let t0 = (box.min[i] - p0[i]) / d;
    let t1 = (box.max[i] - p0[i]) / d;
    if (t0 > t1) [t0, t1] = [t1, t0];
    tmin = Math.max(tmin, t0);
    tmax = Math.min(tmax, t1);
    if (tmin > tmax) return false;
  }
  return tmax > eps && tmin < 1 - eps;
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

export interface CoverageAdvice {
  level: 'block' | 'warn' | 'info';
  code: 'uncovered' | 'min-cams' | 'occluded';
  value: number;
}

/** 覆盖结果 → 可执行建议（只提示，不改变采集门禁） */
export function coverageAdvice(r: StageCoverageResult, minCamsWarn = 4): CoverageAdvice[] {
  const out: CoverageAdvice[] = [];
  if (!r.complete) out.push({ level: 'block', code: 'uncovered', value: r.uncoveredActors.length });
  const counts = Object.values(r.actorCoverCounts);
  const min = counts.length ? Math.min(...counts) : 0;
  if (min > 0 && min < minCamsWarn) out.push({ level: 'warn', code: 'min-cams', value: min });
  if (r.occludedPairs > 0) out.push({ level: 'info', code: 'occluded', value: r.occludedPairs });
  return out;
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
  const boxes = actors.map((a) => ({ id: a.instanceId, box: actorOccluder(a) }));
  let occludedPairs = 0;
  const perCamera = cameras.map((c) => {
    const inFrame = actors.filter((a) =>
      actorSamplePoints(a).every((pt) => pointInCamera(c.pose, pt, fovDeg, aspect)),
    );
    const covered: string[] = [];
    const occluded: string[] = [];
    for (const a of inFrame) {
      const pts = actorSamplePoints(a);
      const blocked = boxes.some((b) =>
        b.id !== a.instanceId && pts.some((pt) => segmentHitsBox(c.pose.position, pt, b.box)),
      );
      if (blocked) {
        occluded.push(a.instanceId);
        occludedPairs += 1;
      } else {
        covered.push(a.instanceId);
      }
    }
    for (const id of covered) counts[id] += 1;
    return { camId: c.camId, covered, occluded };
  });
  const uncoveredActors = actors.filter((a) => counts[a.instanceId] === 0).map((a) => a.instanceId);
  return { perCamera, uncoveredActors, actorCoverCounts: counts, occludedPairs, complete: uncoveredActors.length === 0 };
}
