import { describe, expect, it } from 'vitest';
import { planStageActors, type StageDocLike } from './stagePlan';

const doc: StageDocLike = {
  instances: [
    {
      instanceId: 'a1',
      alias: '主角',
      model: { modelId: 'm1', name: 'Xbot', url: 'https://x/Robot.glb', format: 'glb' },
      transform: { position: [0, 0, -3], rotation: [0, 1.57, 0], scale: 1.2 },
      fit: { groundY: 0.2 },
      stageActor: { source: 'url_import', visible: true },
    },
    {
      instanceId: 'a2',
      model: { modelId: 'm2', name: '副演员', url: 'https://x/second.glb', format: 'glb' },
      stageActor: { source: 'model_library' },
    },
    {
      instanceId: 'gauss',
      model: { modelId: 'm6', name: '高斯', url: 'https://x/butterfly.spz', format: 'spz' },
      stageActor: { visible: true },
    },
    {
      instanceId: 'plain',
      model: { modelId: 'm3', url: 'https://x/prop.glb', format: 'glb' },
    },
    {
      instanceId: 'hidden',
      model: { modelId: 'm4', url: 'https://x/hidden.glb', format: 'glb' },
      stageActor: { visible: false },
    },
    {
      instanceId: 'bad',
      model: { modelId: 'm5', url: 'https://x/a.fbx', format: 'fbx' },
      stageActor: { visible: true },
    },
  ],
};

describe('planStageActors（P1b 多演员数据层）', () => {
  it('只输出已标记且可见、格式受支持的演员', () => {
    const plan = planStageActors(doc);
    expect(plan.actors.map((a) => a.instanceId)).toEqual(['a1', 'a2']);
    expect(plan.skipped).toEqual([
      { instanceId: 'gauss', reason: 'unsupported-format' },
      { instanceId: 'plain', reason: 'not-actor' },
      { instanceId: 'hidden', reason: 'hidden' },
      { instanceId: 'bad', reason: 'unsupported-format' },
    ]);
  });

  it('保留位置/旋转/缩放/接触面与来源，名字回退别名', () => {
    const [a1, a2] = planStageActors(doc).actors;
    expect(a1).toMatchObject({
      name: '主角', url: 'https://x/Robot.glb', format: 'glb', streaming: false,
      position: [0, 0, -3], rotation: [0, 1.57, 0], scale: 1.2, groundY: 0.2, source: 'url_import',
    });
    expect(a2.name).toBe('副演员');
    expect(a2.format).toBe('glb');
    expect(a2.position).toEqual([0, 0, 0]);
    expect(a2.scale).toBe(1);
  });

  it('格式缺省时从 URL 推断；空 URL 被跳过', () => {
    const plan = planStageActors({
      instances: [
        { instanceId: 'u1', model: { modelId: 'm', url: 'https://x/a.glb#frag' }, stageActor: {} },
        { instanceId: 'u2', model: { modelId: 'm', url: '  ' }, stageActor: {} },
      ],
    });
    expect(plan.actors[0].format).toBe('glb');
    expect(plan.skipped).toEqual([{ instanceId: 'u2', reason: 'missing-url' }]);
  });

  it('演员动作参数透传（clip/startSec/speed）', () => {
    const plan = planStageActors({
      instances: [{
        instanceId: 'm1', model: { modelId: 'm', url: 'https://x/a.glb', format: 'glb' },
        stageActor: { visible: true, motion: { kind: 'clip', clip: 'Dance', startSec: 0.5, speed: 1.5 } },
      }],
    });
    expect(plan.actors[0].motion).toEqual({ kind: 'clip', clip: 'Dance', startSec: 0.5, speed: 1.5 });
  });

  it('空文档返回空计划', () => {
    expect(planStageActors({})).toEqual({ actors: [], skipped: [] });
  });
});
