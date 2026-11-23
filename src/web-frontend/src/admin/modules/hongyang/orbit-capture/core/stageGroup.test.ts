import { describe, expect, it } from 'vitest';
import type { StageActorSlot } from './stagePlan';
import { stageGroupBounds, stageRigDistance } from './stageGroup';

const slot = (over: Partial<StageActorSlot>): StageActorSlot => ({
  instanceId: 'i', name: 'n', url: 'u.glb', format: 'glb', streaming: false,
  position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, heightM: 2, groundY: 0,
  source: 'model_library', ...over,
});

describe('stageGroupBounds', () => {
  it('两个演员合成整组包围球', () => {
    const b = stageGroupBounds([
      slot({ instanceId: 'a', position: [0, 1, -3], heightM: 2 }),
      slot({ instanceId: 'b', position: [3, 0.5, 0], heightM: 1 }),
    ]);
    expect(b).not.toBeNull();
    expect(b!.center[0]).toBeCloseTo(1.25);
    expect(b!.center[1]).toBeCloseTo(1.75);
    expect(b!.center[2]).toBeCloseTo(-1.75);
    // 脚底=position：b 中心 y=1，距离组中心 ≈2.586 + 半高 0.5 ≈ 3.086
    expect(b!.radius).toBeCloseTo(3.086, 2);
    expect(b!.size).toEqual([4.5, 2.5, 4.5]);
  });

  it('空演员返回 null', () => {
    expect(stageGroupBounds([])).toBeNull();
  });

  it('高度缺失按 1m 估计；缩放参与尺寸', () => {
    const b = stageGroupBounds([slot({ heightM: 0, scale: 3 })]);
    expect(b!.radius).toBeCloseTo(1.5);
    expect(b!.size).toEqual([3, 3, 3]);
  });
});

describe('stageRigDistance', () => {
  it('随包围球与距离系数缩放', () => {
    const b = { center: [0, 0, 0] as [number, number, number], radius: 1 };
    const d1 = stageRigDistance(b, 50, 16 / 9, 1);
    const d2 = stageRigDistance(b, 50, 16 / 9, 2);
    expect(d1).toBeGreaterThan(1);
    expect(d2).toBeCloseTo(d1 * 2);
  });
});
