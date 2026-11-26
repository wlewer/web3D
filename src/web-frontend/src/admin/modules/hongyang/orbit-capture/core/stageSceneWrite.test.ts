import { describe, expect, it } from 'vitest';
import { patchSceneActorMotion } from './stageSceneWrite';

const base = [
  { instanceId: 'a', model: { url: 'a.glb' }, transform: { scale: 1 } },
  { instanceId: 'b', model: { url: 'b.glb' }, stageActor: { source: 'scene', visible: true } },
  { instanceId: 'c', model: { url: 'c.glb' } },
];

describe('patchSceneActorMotion', () => {
  it('只改命中实例并保留其余字段', () => {
    const out = patchSceneActorMotion(base, [{ instanceId: 'a', clip: 'Dance', startSec: 0.5, speed: 1.2 }]);
    expect(out[0].stageActor.motion).toEqual({ kind: 'clip', clip: 'Dance', startSec: 0.5, speed: 1.2 });
    expect(out[0].model).toEqual({ url: 'a.glb' });
    expect(out[1]).toBe(base[1]);
    expect(out[2]).toBe(base[2]);
  });

  it('保留已有 stageActor 其他字段，非法时间/倍速回落', () => {
    const out = patchSceneActorMotion(base, [{ instanceId: 'b', clip: 'Idle', startSec: -1, speed: 0 }]);
    expect(out[1].stageActor.visible).toBe(true);
    expect(out[1].stageActor.source).toBe('scene');
    expect(out[1].stageActor.motion).toEqual({ kind: 'clip', clip: 'Idle', startSec: 0, speed: 1 });
  });

  it('可选写缩放：只改命中实例且保留 transform 其他字段', () => {
    const out = patchSceneActorMotion(base, [{ instanceId: 'a', clip: 'Wave', scale: 0.5 }]);
    expect(out[0].transform).toEqual({ scale: 0.5 });
    const withPos = patchSceneActorMotion(
      [{ instanceId: 'd', transform: { position: [1, 2, 3], scale: 2 } }],
      [{ instanceId: 'd', clip: 'Idle', scale: 1.2 }],
    );
    expect(withPos[0].transform).toEqual({ position: [1, 2, 3], scale: 1.2 });
    const bad = patchSceneActorMotion(base, [{ instanceId: 'a', clip: 'Idle', scale: 0 }]);
    expect(bad[0].transform).toEqual({ scale: 1 });
  });

  it('空输入不改动', () => {
    expect(patchSceneActorMotion(base, [])).toBe(base);
    expect(patchSceneActorMotion(base, [{ instanceId: 'missing', clip: 'X' }])[2]).toBe(base[2]);
  });
});
