import { describe, expect, it } from 'vitest';
import type { StageActorSlot } from './stagePlan';
import { stageGroupBounds, stageRigDistance } from './stageGroup';
import { actorSamplePoints, checkStageCoverage, pointInCamera } from './stageCoverage';
import { defaultRig, rigPoseList } from './rig';

const slot = (id: string, position: [number, number, number]): StageActorSlot => ({
  instanceId: id, name: id, url: `${id}.glb`, format: 'glb', streaming: false,
  position, rotation: [0, 0, 0], scale: 1, heightM: 1.6, groundY: 0,
  source: 'url_import',
});

describe('pointInCamera', () => {
  const cam = { position: [0, 0, 5] as [number, number, number], target: [0, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] };
  it('中心点命中、身后点不命中', () => {
    expect(pointInCamera(cam, [0, 0, 0], 50, 16 / 9)).toBe(true);
    expect(pointInCamera(cam, [0, 0, 10], 50, 16 / 9)).toBe(false);
  });
  it('水平超视野不命中', () => {
    expect(pointInCamera(cam, [50, 0, 0], 50, 16 / 9)).toBe(false);
  });
});

describe('checkStageCoverage（P1b 多演员）', () => {
  it('整组 24 机位覆盖两个演员', () => {
    const actors = [slot('a', [0, 0, 0]), slot('b', [2, 0, 0])];
    const bounds = stageGroupBounds(actors)!;
    const rig = defaultRig();
    const dist = stageRigDistance(bounds, 50, 16 / 9, 1);
    const cams = rigPoseList(rig, bounds, dist);
    const res = checkStageCoverage(actors, cams, 50, 16 / 9);
    expect(res.complete).toBe(true);
    expect(res.uncoveredActors).toEqual([]);
    expect(res.actorCoverCounts.a).toBeGreaterThan(0);
    expect(res.actorCoverCounts.b).toBeGreaterThan(0);
  });

  it('全身采样包含脚底/中心/头顶', () => {
    const pts = actorSamplePoints(slot('a', [1, 2, 3]));
    expect(pts).toEqual([[1, 2.02, 3], [1, 2.8, 3], [1, 3.6, 3]]);
  });

  it('头顶出画则不算覆盖', () => {
    const actors = [slot('tall', [0, 0, 0])];
    // 相机贴近地面往上只能看到下半身（fov 很小、目标低）
    const cams = [{ camId: 'low', pose: { position: [0, 0.2, 3] as [number, number, number], target: [0, 0.2, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] } }];
    const res = checkStageCoverage(actors, cams, 25, 16 / 9);
    expect(res.complete).toBe(false);
    expect(res.uncoveredActors).toEqual(['tall']);
  });

  it('单机位时身后演员会被判未覆盖', () => {
    const actors = [slot('a', [0, 0, 0]), slot('behind', [0, 0, 10])];
    const cams = [{ camId: 'front', pose: { position: [0, 0, 5] as [number, number, number], target: [0, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] } }];
    const res = checkStageCoverage(actors, cams, 50, 16 / 9);
    expect(res.complete).toBe(false);
    expect(res.uncoveredActors).toEqual(['behind']);
    expect(res.actorCoverCounts.a).toBe(1);
  });
});
