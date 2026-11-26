import { describe, expect, it } from 'vitest';
import type { StageActorSlot } from './stagePlan';
import { applyStageMotion, loadStageMotion, saveStageActorMotion, stageMotionKey } from './stageMotionStore';

function mem(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); } };
}
interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void }

const actor = (id: string): StageActorSlot => ({
  instanceId: id, name: id, url: 'a.glb', format: 'glb', streaming: false,
  position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, heightM: 1.8, groundY: 0, source: 'url_import',
});

describe('stageMotionStore', () => {
  it('按场景/演员保存并读取', () => {
    const s = mem();
    saveStageActorMotion(s, 'scene-1', 'a', { clip: 'Dance', startSec: 0.5, speed: 1.5 });
    saveStageActorMotion(s, 'scene-1', 'b', { clip: 'Idle' });
    expect(loadStageMotion(s, 'scene-1')).toEqual({
      a: { clip: 'Dance', startSec: 0.5, speed: 1.5 },
      b: { clip: 'Idle' },
    });
    expect(loadStageMotion(s, 'scene-2')).toEqual({});
  });

  it('合并覆盖只改合法字段', () => {
    const out = applyStageMotion(
      [actor('a'), actor('b')],
      { a: { clip: 'Run', startSec: -1, speed: 0 }, b: { clip: 'Dance', speed: 2 } },
    );
    expect(out[0].motion).toEqual({ clip: 'Run' });
    expect(out[1].motion).toEqual({ clip: 'Dance', speed: 2 });
    expect(out[1].instanceId).toBe('b');
  });

  it('缩放倍数合并并拦截非法值', () => {
    const base = { ...actor('a'), scale: 2 };
    const out = applyStageMotion([base], { a: { scale: 0.35 } });
    expect(out[0].scale).toBeCloseTo(0.7);
    const bad = applyStageMotion([base], { a: { scale: 0 } });
    expect(bad[0].scale).toBe(2);
    const tooBig = applyStageMotion([base], { a: { scale: 25 } });
    expect(tooBig[0].scale).toBe(2);
  });

  it('缩放随动作一起存取', () => {
    const s = mem();
    saveStageActorMotion(s, 'scene-1', 'a', { scale: 0.5 }, 'u');
    expect(loadStageMotion(s, 'scene-1', 'u').a?.scale).toBe(0.5);
    expect(loadStageMotion(s, 'scene-1', 'u').a?.clip).toBeUndefined();
  });

  it('损坏 JSON 回退空', () => {
    const s = mem();
    s.setItem(stageMotionKey('anon'), '{bad');
    expect(loadStageMotion(s, 'scene-1')).toEqual({});
  });

  it('不同用户作用域互不串', () => {
    const s = mem();
    saveStageActorMotion(s, 'scene-1', 'a', { clip: 'Dance' }, 'user-a');
    saveStageActorMotion(s, 'scene-1', 'a', { clip: 'Wave' }, 'user-b');
    expect(loadStageMotion(s, 'scene-1', 'user-a').a?.clip).toBe('Dance');
    expect(loadStageMotion(s, 'scene-1', 'user-b').a?.clip).toBe('Wave');
  });

  it('兼容旧未分用户键', () => {
    const s = mem();
    s.setItem('oc.stageActorMotion.v1', JSON.stringify({ 'scene-1': { a: { clip: 'Jump' } } }));
    expect(loadStageMotion(s, 'scene-1', 'user-a').a?.clip).toBe('Jump');
  });
});
