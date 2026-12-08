import { describe, expect, it } from 'vitest';
import {
  checkSceneHealth,
  normalizeSceneDocument,
  normalizeSceneData,
  sanitizeStageActor,
  sanitizeStageConfig,
  type SceneDocument,
  type SceneInstance,
} from './types';

const transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 };

function docWithStage(): SceneDocument {
  return {
    id: 'stage-1', name: 'stage', status: 'draft', version: 1, updatedAt: '',
    room: null, panels: [], instances: [],
    cruise: { enabled: false, intervalMs: 4000, loop: true, mode: 'orbit', waypoints: [], speed: 1 },
    data: {
      stage: {
        version: 1,
        environment: { presetId: 'studio', floor: 'studio', background: '#000000', lightingPreset: 'training' },
        timeline: { durationSec: 2, fps: 10, takes: [{ id: 't1', instanceId: 'a1', startSec: 0, durationSec: 2 }] },
        cameraPresets: [{ id: 'cam-1', name: '默认机位', pose: { id: 'p1', label: '默认', position: [0, 1, 2], target: [0, 1, 0] } }],
      },
    },
  } as SceneDocument;
}

describe('数字舞台类型契约', () => {
  it('场景 data.stage 保存/回读不丢', () => {
    const out = normalizeSceneDocument(docWithStage());
    expect(out.data?.stage?.timeline.takes[0].instanceId).toBe('a1');
    expect(out.data?.stage?.cameraPresets[0].id).toBe('cam-1');
  });

  it('旧场景没有 stage 时不会被强行添加', () => {
    const doc = docWithStage();
    delete doc.data;
    expect(normalizeSceneDocument(doc).data?.stage).toBeUndefined();
  });

  it('演员元数据归一：非法来源回退，visible 缺省 true', () => {
    expect(sanitizeStageActor({ source: 'x', visible: undefined })).toMatchObject({ source: 'model_library', visible: true });
    expect(sanitizeStageActor({ source: 'video_avatar', visible: false })?.visible).toBe(false);
    expect(sanitizeStageActor(null)).toBeUndefined();
  });

  it('非法 stage 字段回退为最小 studio，不阻断场景打开', () => {
    const stage = sanitizeStageConfig({ environment: {}, timeline: {}, cameraPresets: [] });
    expect(stage?.environment.floor).toBe('studio');
    expect(stage?.environment.lightingPreset).toBe('training');
    expect(stage?.timeline.fps).toBe(10);
    expect(stage?.cameraPresets).toEqual([]);
  });

  it('normalizeSceneData 保留合法 stage', () => {
    const stage = sanitizeStageConfig(docWithStage().data?.stage);
    expect(normalizeSceneData({ stage }).stage?.version).toBe(1);
  });

  it('SceneInstance 可选 stageActor 不要求普通实例填写', () => {
    const inst = { instanceId: 'i1', transform } as Pick<SceneInstance, 'instanceId' | 'transform'>;
    expect(inst.instanceId).toBe('i1');
  });

  it('旧实例缺 info/fit 时体检不崩溃', () => {
    const doc = {
      ...docWithStage(),
      instances: [{
        instanceId: 'bad', alias: 'bad', transform,
        model: { modelId: 'm1', name: 'm1', url: '/x.glb', format: 'glb' },
        fit: undefined, hotspot: null, notes: [], info: undefined,
        posterImage: null, shotCamera: null,
      }],
    } as unknown as SceneDocument;
    expect(() => checkSceneHealth(doc)).not.toThrow();
  });
});

describe('StageActorMeta.source', () => {
  it('URL 导入来源可归一且未知来源回退模型库', () => {
    expect(sanitizeStageActor({ source: 'url_import' })?.source).toBe('url_import');
    expect(sanitizeStageActor({ source: 'whatever' })?.source).toBe('model_library');
  });
});
