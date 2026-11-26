// P1b 演员资产校正：模型库 modelTransform（rotation/position/scale）在入舞台时必须生效，
// 否则倒立/侧躺/单位错误的资产会原样进入采集。纯函数，便于单测。

export type Vec3 = [number, number, number];

export interface ModelTransformLike {
  position?: unknown;
  rotation?: unknown;
  scale?: unknown;
}

export interface NormalizedModelTransform {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v)
  && v.length === 3
  && v.every((n) => typeof n === 'number' && Number.isFinite(n));

export function normalizeModelTransform(raw?: ModelTransformLike | null): NormalizedModelTransform {
  const position: Vec3 = isVec3(raw?.position) ? raw.position : [0, 0, 0];
  const rotation: Vec3 = isVec3(raw?.rotation) ? raw.rotation : [0, 0, 0];
  const s = raw?.scale;
  const scale: Vec3 = typeof s === 'number' && Number.isFinite(s)
    ? [s, s, s]
    : isVec3(s) ? s : [1, 1, 1];
  return { position, rotation, scale };
}
