// 数字舞台数据操作：演员 = SceneInstance + stageActor；舞台配置 = SceneDocument.data.stage
// 纯函数，不依赖 React / 后端；供 Scene Composer 面板与录制适配器共用。
import {
  createInstance,
  type InstanceTransform, type ModelRef, type SceneDocument, type SceneInstance,
  type StageActorMeta, type StageConfig,
} from './types';
import { isRenderableFormat } from './format';

export function defaultStageConfig(): StageConfig {
  return {
    version: 1,
    environment: {
      presetId: 'studio',
      floor: 'studio',
      background: '#000000',
      lightingPreset: 'training',
    },
    timeline: { durationSec: 2, fps: 10, takes: [] },
    cameraPresets: [],
  };
}

/** 旧场景升级为舞台：只补 data.stage，不动现有实例/机位 */
export function ensureStage(doc: SceneDocument): { doc: SceneDocument; created: boolean } {
  if (doc.data?.stage) return { doc, created: false };
  return {
    doc: { ...doc, data: { ...(doc.data ?? {}), stage: defaultStageConfig() } },
    created: true,
  };
}

export function stageActors(doc: SceneDocument): SceneInstance[] {
  return doc.instances.filter((it) => !!it.stageActor);
}

export function visibleStageActors(doc: SceneDocument): SceneInstance[] {
  return doc.instances.filter((it) => it.stageActor?.visible !== false);
}

/** 从模型库/AI 生成结果创建演员；必须复用 createInstance 补齐实例必填字段 */
export function createStageActor(
  model: ModelRef,
  alias: string,
  transform?: InstanceTransform,
  source: StageActorMeta['source'] = 'model_library',
): SceneInstance {
  const inst = createInstance(model, alias, transform);
  return {
    ...inst,
    stageActor: { source, visible: true, motion: { kind: 'none' } },
  };
}

/** 标记/更新已有实例为演员；返回新实例，不改原对象 */
export function markStageActor(inst: SceneInstance, meta?: Partial<StageActorMeta>): SceneInstance {
  return {
    ...inst,
    stageActor: {
      source: meta?.source ?? inst.stageActor?.source ?? 'model_library',
      visible: meta?.visible ?? inst.stageActor?.visible ?? true,
      motion: meta?.motion ?? inst.stageActor?.motion ?? { kind: 'none' },
    },
  };
}

export function removeStageActor(inst: SceneInstance): SceneInstance {
  const next = { ...inst };
  delete next.stageActor;
  return next;
}

/** 把演员加入舞台文档（不写 take；时间线由 UI/后续操作绑定） */
export function addActorToStage(
  doc: SceneDocument,
  model: ModelRef,
  alias?: string,
  transform?: InstanceTransform,
  source: StageActorMeta['source'] = 'model_library',
): { doc: SceneDocument; actor: SceneInstance } {
  const base = ensureStage(doc).doc;
  const actor = createStageActor(model, alias || model.name || '演员', transform, source);
  return {
    doc: { ...base, instances: [...base.instances, actor] },
    actor,
  };
}

/** 舞台 URL 演员：从 http(s) 直链生成模型引用；格式白名单与画布可渲染矩阵同源 */
export function stageActorRefFromUrl(raw: string): ModelRef {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('链接格式不正确，需要完整 http(s) 地址');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅支持 http(s) 链接');
  }
  const file = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
  const format = (file.split('.').pop() || '').toLowerCase();
  if (!isRenderableFormat(format)) {
    throw new Error('不支持的模型格式，请使用 glb/gltf/obj/ply/spz/splat');
  }
  let hash = 5381;
  for (let i = 0; i < url.href.length; i += 1) hash = ((hash * 33) ^ url.href.charCodeAt(i)) >>> 0;
  return {
    modelId: `url_${hash.toString(36)}`,
    name: file.replace(/\.[^.]+$/, '') || '演员',
    url: url.toString(),
    format,
  };
}
