// P1b 动作/缩放本地持久化：按 sceneId + instanceId 存 clip/startSec/speed/scale(相对倍数)。
// 不写场景文档、不进数据库；仅浏览器本地，跨设备不同步。
import type { StageActorSlot } from './stagePlan';

export interface StageMotionOverride {
  clip?: string;
  startSec?: number;
  speed?: number;
  /** 相对场景缩放的倍数（异单位资产校正结果），1 或缺省=不改 */
  scale?: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const STAGE_MOTION_KEY = 'oc.stageActorMotion.v1';

/** 用户作用域键：同浏览器多账号不串动作；scope 缺省为 anon */
export function stageMotionKey(scope?: string): string {
  return `${STAGE_MOTION_KEY}:${scope || 'anon'}`;
}

function readMap(storage: StorageLike, key: string): Record<string, Record<string, StageMotionOverride>> {
  try {
    const raw = JSON.parse(storage.getItem(key) || '{}') as Record<string, Record<string, StageMotionOverride>>;
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

export function loadStageMotion(
  storage: StorageLike,
  sceneId: string,
  scope?: string,
): Record<string, StageMotionOverride> {
  if (!sceneId) return {};
  const scoped = readMap(storage, stageMotionKey(scope))[sceneId];
  if (scoped && typeof scoped === 'object') return scoped;
  // 兼容旧版本未分用户的键
  const legacy = readMap(storage, STAGE_MOTION_KEY)[sceneId];
  return legacy && typeof legacy === 'object' ? legacy : {};
}

export function saveStageActorMotion(
  storage: StorageLike,
  sceneId: string,
  instanceId: string,
  patch: StageMotionOverride,
  scope?: string,
): void {
  if (!sceneId || !instanceId) return;
  const key = stageMotionKey(scope);
  try {
    const raw = readMap(storage, key);
    const scene = raw[sceneId] && typeof raw[sceneId] === 'object' ? raw[sceneId] : {};
    scene[instanceId] = { ...(scene[instanceId] || {}), ...patch };
    raw[sceneId] = scene;
    storage.setItem(key, JSON.stringify(raw));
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
    const scale = typeof ov.scale === 'number' && Number.isFinite(ov.scale) && ov.scale > 0.01 && ov.scale <= 20
      ? (a.scale || 1) * ov.scale
      : (a.scale || 1);
    return { ...a, motion, scale };
  });
}
