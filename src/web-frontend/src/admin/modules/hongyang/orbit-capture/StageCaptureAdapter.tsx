// P1b StageCaptureAdapter：SceneDocument → 演员槽/环境 → 阵列位姿 → 覆盖校验。
// 纯数据层，不依赖 React/DOM；录制棚只消费它的输出，避免把场景逻辑散落在模型中心里。
import { buildApiUrl } from '@/utils/apiConfig';
import { planStageActors, type SkippedInstance, type StageActorSlot } from './core/stagePlan';
import { stageGroupBounds, stageRigDistance } from './core/stageGroup';
import { defaultRig, rigPoseList, type RigSettings } from './core/rig';
import { checkStageCoverage, type StageCoverageResult } from './core/stageCoverage';
import type { ModelBounds } from './core/types';
import type { StageEnvInput } from './core/stageEnvironment';

export interface StageRigPose {
  camId: string;
  position: [number, number, number];
  target: [number, number, number];
}

export interface StageSceneLoad {
  actors: StageActorSlot[];
  skipped: SkippedInstance[];
  env?: StageEnvInput;
}

/** 读取专用测试场景并转成演员槽；空演员交给调用方决定提示 */
export async function loadStageScene(
  sceneId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StageSceneLoad> {
  const id = sceneId.trim();
  if (!id) throw new Error('缺少场景 ID');
  let res: Response;
  try {
    const token = (() => { try { return localStorage.getItem('access_token'); } catch { return null; } })();
    res = await fetchImpl(buildApiUrl(`/api/v1/scenes/${encodeURIComponent(id)}`), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } catch (err) {
    throw new Error(`场景载入失败：${(err as Error)?.message || '网络错误'}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = await res.json().catch(() => null) as Record<string, unknown> | null;
  const doc = (payload?.data ?? payload) as Record<string, unknown> | null;
  const plan = planStageActors(doc ?? {});
  const stage = ((doc?.data as Record<string, unknown> | undefined)?.stage ?? null) as
    { environment?: { floor?: string; lightingPreset?: string } } | null;
  const env = stage?.environment
    ? { floor: stage.environment.floor, lightingPreset: stage.environment.lightingPreset }
    : undefined;
  return { actors: plan.actors, skipped: plan.skipped, env };
}

/** 以真实包围盒生成阵列位姿（margin 与既有 1080p T1 验收一致：0.9） */
export function buildStagePoses(
  actors: StageActorSlot[],
  bounds: ModelBounds | null,
  rig: RigSettings = defaultRig(),
  margin = 0.9,
  fovDeg = 50,
  aspect = 16 / 9,
): StageRigPose[] {
  const b = bounds ?? stageGroupBounds(actors);
  if (!b) return [];
  return rigPoseList(rig, b, stageRigDistance(b, fovDeg, aspect, margin))
    .map(({ camId, pose }) => ({ camId, position: pose.position, target: pose.target }));
}

export function stageCoverageFor(
  actors: StageActorSlot[],
  poses: StageRigPose[],
  fovDeg = 50,
  aspect = 16 / 9,
): StageCoverageResult {
  return checkStageCoverage(
    actors,
    poses.map((p) => ({ camId: p.camId, pose: { position: p.position, target: p.target, up: [0, 1, 0] } })),
    fovDeg,
    aspect,
  );
}
