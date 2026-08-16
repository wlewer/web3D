import { Quat } from 'playcanvas';

export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];
/** 欧拉角（度），顺序 XYZ */
export type EulerDeg = [number, number, number];

/**
 * 四元数 → 欧拉角（度）。用于属性面板以角度编辑旋转。
 */
export function quatToEulerDeg(q: QuatTuple): EulerDeg {
  const quat = new Quat(q[0], q[1], q[2], q[3]);
  const e = quat.getEulerAngles();
  return [e.x, e.y, e.z];
}

/**
 * 欧拉角（度，XYZ 顺序）→ 四元数。用于把面板角度写回模型 transform。
 */
export function eulerDegToQuat(e: EulerDeg): QuatTuple {
  const quat = new Quat();
  quat.setFromEulerAngles(e[0], e[1], e[2]);
  return [quat.x, quat.y, quat.z, quat.w];
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
