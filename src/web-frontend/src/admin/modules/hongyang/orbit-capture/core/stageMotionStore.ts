// P1b 动作选择本地持久化：按 sceneId + instanceId 存 clip/startSec/speed。
// 不写场景文档、不进数据库；仅浏览器本地，跨设备不同步。
import type { StageActorSlot } from './stagePlan';

export interface StageMotionOverride {
  clip?: string;
  startSec?: number;
  speed?: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const STAGE_MOTION_KEY = 'oc.stageActorMotion.v1';

export function loadStageMotion(storage: StorageLike, sceneId: string): Record<string, StageMotionOverride> {
  if (!sceneId) return {};
  try {
    const raw = JSON.parse(storage.getItem(STAGE_MOTION_KEY) || '{}') as Record<string, Record<string, StageMotionOverride>>;
    return raw[sceneId] && typeof raw[sceneId] === 'object' ? raw[sceneId] : {};
  } catch {
    return {};
  }
}

export function saveStageActorMotion(
  storage: StorageLike,
  sceneId: string,
  instanceId: string,
  patch: StageMotionOverride,
): void {
  if (!sceneId || !instanceId) return;
  try {
    const raw = JSON.parse(storage.getItem(STAGE_MOTION_KEY) || '{}') as Record<string, Record<string, StageMotionOverride>>;
    const scene = raw[sceneId] && typeof raw[sceneId] === 'object' ? raw[sceneId] : {};
    scene[instanceId] = { ...(scene[instanceId] || {}), ...patch };
    raw[sceneId] = scene;
    storage.setItem(STAGE_MOTION_KEY, JSON.stringify(raw));
  } catch { /* 隐私模式/容量满：静默降级 */ }
}

/** 把本地覆盖合并进演员槽；不合法值忽略，不改其他字段 */
export function applyStageMotion(
  actors: StageActorSlot[],
  overrides: Record<string, StageMotionOverride>,
): StageActorSlot[] {
  if (!Object.keys(overrides).length) return actors;
  return actors.map((a) => {
    const ov = overrides[a.instanceId];
    if (!ov) return a;
    const base = a.motion || {};
    const motion = {
      ...base,
      ...(typeof ov.clip === 'string' && ov.clip ? { clip: ov.clip } : {}),
      ...(typeof ov.startSec === 'number' && Number.isFinite(ov.startSec) && ov.startSec >= 0 ? { startSec: ov.startSec } : {}),
      ...(typeof ov.speed === 'number' && Number.isFinite(ov.speed) && ov.speed > 0 ? { speed: ov.speed } : {}),
    };
    return { ...a, motion };
  });
}
