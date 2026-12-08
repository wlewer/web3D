// P1b 多演员：把 SceneDocument 形状转成录制端可执行的演员槽清单。
// 纯函数、零 React/DOM；不依赖 scene-composer，避免录制棚反向耦合编辑器。

export type Vec3 = [number, number, number];

export interface StageInstanceLike {
  instanceId: string;
  alias?: string;
  model: {
    modelId: string;
    name?: string;
    url: string;
    format?: string;
    streaming?: boolean;
    modelTransform?: unknown;
  };
  transform?: {
    position?: Vec3;
    rotation?: Vec3;
    scale?: number;
  };
  fit?: {
    groundY?: number;
    modelHeightM?: number;
    autoScaled?: boolean;
  };
  stageActor?: {
    source?: string;
    visible?: boolean;
    motion?: {
      kind?: string;
      clip?: string;
      startSec?: number;
      speed?: number;
    };
  };
}

export interface StageDocLike {
  instances?: StageInstanceLike[];
}

export interface StageActorSlot {
  instanceId: string;
  name: string;
  url: string;
  format: string;
  streaming: boolean;
  position: Vec3;
  rotation: Vec3;
  scale: number;
  /** 模型高度（模型库包围盒）；缺失按 1m 估计 */
  heightM: number;
  groundY: number;
  source: string;
  modelTransform?: unknown;
  /** 演员动作选择（P1b）：clip 名 / 起始秒 / 倍速 */
  motion?: { kind?: string; clip?: string; startSec?: number; speed?: number };
}

export interface SkippedInstance {
  instanceId: string;
  reason: 'not-actor' | 'hidden' | 'unsupported-format' | 'missing-url';
}

export interface StagePlan {
  actors: StageActorSlot[];
  skipped: SkippedInstance[];
}

// P1b 预览渲染器当前仅支持网格；高斯/PLY 待适配后再加入
const SUPPORTED = new Set(['glb', 'gltf', 'obj']);

function formatOf(inst: StageInstanceLike): string {
  const f = (inst.model.format || '').toLowerCase().replace(/^\./, '').trim();
  if (f) return f;
  const path = inst.model.url.split(/[?#]/, 1)[0].toLowerCase();
  return path.split('.').pop() || '';
}

/** 只把「已标记且可见」的实例变成演员；格式白名单与录制棚能力一致 */
export function planStageActors(doc: StageDocLike): StagePlan {
  const actors: StageActorSlot[] = [];
  const skipped: SkippedInstance[] = [];
  for (const inst of doc.instances ?? []) {
    if (!inst.stageActor) { skipped.push({ instanceId: inst.instanceId, reason: 'not-actor' }); continue; }
    if (inst.stageActor.visible === false) { skipped.push({ instanceId: inst.instanceId, reason: 'hidden' }); continue; }
    const url = inst.model.url?.trim();
    if (!url) { skipped.push({ instanceId: inst.instanceId, reason: 'missing-url' }); continue; }
    const format = formatOf(inst);
    if (!SUPPORTED.has(format)) { skipped.push({ instanceId: inst.instanceId, reason: 'unsupported-format' }); continue; }
    actors.push({
      instanceId: inst.instanceId,
      name: inst.alias || inst.model.name || inst.model.modelId || inst.instanceId,
      url,
      format,
      streaming: !!inst.model.streaming || format === 'streaming',
      position: inst.transform?.position ?? [0, 0, 0],
      rotation: inst.transform?.rotation ?? [0, 0, 0],
      scale: inst.transform?.scale ?? 1,
      heightM: inst.fit?.modelHeightM && inst.fit.modelHeightM > 0 ? inst.fit.modelHeightM : 1,
      groundY: inst.fit?.groundY ?? 0,
      source: inst.stageActor.source ?? 'model_library',
      modelTransform: inst.model.modelTransform,
      ...(inst.stageActor.motion ? { motion: inst.stageActor.motion } : {}),
    });
  }
  return { actors, skipped };
}
