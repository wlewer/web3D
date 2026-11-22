import { describe, expect, it } from 'vitest';
import { createEmptyScene, type ModelRef, type SceneDocument } from './types';
import {
  addActorToStage, defaultStageConfig, ensureStage, markStageActor, removeStageActor,
  stageActorRefFromUrl, stageActors, visibleStageActors,
} from './stage';

const model: ModelRef = { modelId: 'm1', name: 'Robot', url: '/models/robot.glb', format: 'glb' };
const baseDoc = (): SceneDocument => ({ ...createEmptyScene('stage-test'), data: { audioGuide: { enabled: false } } });

describe('数字舞台数据操作', () => {
  it('旧场景升级舞台只补 data.stage，保留已有 data/instances', () => {
    const doc = baseDoc();
    const { doc: next, created } = ensureStage(doc);
    expect(created).toBe(true);
    expect(next.data?.audioGuide?.enabled).toBe(false);
    expect(next.data?.stage?.environment.floor).toBe('studio');
    expect(next.instances).toEqual([]);
    expect(ensureStage(next).created).toBe(false);
  });

  it('默认舞台 2s/10fps，训练灯光', () => {
    const stage = defaultStageConfig();
    expect(stage.timeline).toMatchObject({ durationSec: 2, fps: 10, takes: [] });
    expect(stage.environment.lightingPreset).toBe('training');
  });

  it('AI 演员入舞台：复用 createInstance 并带 stageActor', () => {
    const { doc, actor } = addActorToStage(baseDoc(), model, '主角', undefined, 'ai_generated');
    expect(actor.stageActor).toMatchObject({ source: 'ai_generated', visible: true });
    expect(actor.fit.pivotDone).toBe(true);
    expect(doc.instances).toHaveLength(1);
    expect(doc.instances[0].instanceId).toBe(actor.instanceId);
    expect(doc.data?.stage?.version).toBe(1);
  });

  it('演员筛选：visible=false 不出现在可见列表', () => {
    const a = addActorToStage(baseDoc(), model, 'A').doc;
    const hidden = markStageActor(a.instances[0], { visible: false });
    const doc = { ...a, instances: [hidden] };
    expect(stageActors(doc)).toHaveLength(1);
    expect(visibleStageActors(doc)).toHaveLength(0);
  });

  it('取消演员标记仍保留普通实例', () => {
    const { doc, actor } = addActorToStage(baseDoc(), model, 'A');
    const plain = removeStageActor(actor);
    expect(plain.stageActor).toBeUndefined();
    expect(plain.instanceId).toBe(actor.instanceId);
    expect(doc.instances[0].stageActor).toBeDefined();
  });
});

describe('stageActorRefFromUrl', () => {
  it('glb 直链解析格式与名字', () => {
    const ref = stageActorRefFromUrl('https://example.com/models/RobotExpressive.glb');
    expect(ref).toMatchObject({ name: 'RobotExpressive', format: 'glb' });
    expect(ref.url).toBe('https://example.com/models/RobotExpressive.glb');
  });

  it('拒绝非 http(s) 与不可渲染格式', () => {
    expect(() => stageActorRefFromUrl('javascript:alert(1)')).toThrow('仅支持 http(s)');
    expect(() => stageActorRefFromUrl('https://example.com/a.fbx')).toThrow('不支持的模型格式');
    expect(() => stageActorRefFromUrl('not a url')).toThrow('链接格式不正确');
  });
});
