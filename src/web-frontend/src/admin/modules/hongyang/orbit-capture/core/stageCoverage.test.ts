import { describe, expect, it } from 'vitest';
import type { StageActorSlot } from './stagePlan';
import { stageGroupBounds, stageRigDistance } from './stageGroup';
import { actorOccluder, actorSamplePoints, checkStageCoverage, coverageAdvice, pointInCamera, segmentHitsBox } from './stageCoverage';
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

describe('遮挡判定', () => {
  const cam = { position: [0, 0, 5] as [number, number, number], target: [0, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] };

  it('正前方有演员时判为遮挡，且不计入覆盖', () => {
    const actors = [slot('a', [0, 0, 0]), slot('front', [0, 0, 2.5])];
    const res = checkStageCoverage(actors, [{ camId: 'c', pose: cam }], 50, 16 / 9);
    expect(res.perCamera[0].occluded).toEqual(['a']);
    expect(res.actorCoverCounts.a).toBe(0);
    expect(res.uncoveredActors).toContain('a');
    expect(res.occludedPairs).toBe(1);
  });

  it('侧移的演员不遮挡', () => {
    const actors = [slot('a', [0, 0, 0]), slot('side', [1.2, 0, 1.0])];
    const res = checkStageCoverage(actors, [{ camId: 'c', pose: cam }], 50, 16 / 9);
    expect(res.perCamera[0].occluded).toEqual([]);
    expect(res.actorCoverCounts.a).toBe(1);
  });

  it('另一机位可见时仍算覆盖（遮挡只影响该机位）', () => {
    const actors = [slot('a', [0, 0, 0]), slot('front', [0, 0, 2.5])];
    const cams = [
      { camId: 'front', pose: cam },
      { camId: 'side', pose: { position: [5, 0, 0] as [number, number, number], target: [0, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] } },
    ];
    const res = checkStageCoverage(actors, cams, 50, 16 / 9);
    expect(res.actorCoverCounts.a).toBe(1);
    expect(res.complete).toBe(true);
    expect(res.occludedPairs).toBeGreaterThan(0);
  });

  it('线段在盒子外/反向不命中', () => {
    const box = actorOccluder(slot('b', [0, 0, 2.5]));
    expect(segmentHitsBox([0, 0, 5], [0, 0, 0], box)).toBe(true);
    expect(segmentHitsBox([2, 0, 5], [2, 0, 0], box)).toBe(false);
    expect(segmentHitsBox([0, 0, 0], [0, 0, 2], box)).toBe(false);
  });
});

describe('coverageAdvice', () => {
  it('全覆盖无遮挡时无建议', () => {
    expect(coverageAdvice({ perCamera: [], uncoveredActors: [], actorCoverCounts: { a: 10 }, occludedPairs: 0, complete: true })).toEqual([]);
  });
  it('未覆盖/机位少/有遮挡分别给出 block/warn/info', () => {
    const a = coverageAdvice({ perCamera: [], uncoveredActors: ['a'], actorCoverCounts: { a: 0, b: 2 }, occludedPairs: 3, complete: false });
    expect(a.map((x) => x.code)).toEqual(['uncovered', 'occluded']);
    const b = coverageAdvice({ perCamera: [], uncoveredActors: [], actorCoverCounts: { a: 2 }, occludedPairs: 0, complete: true });
    expect(b).toEqual([{ level: 'warn', code: 'min-cams', value: 2 }]);
  });
});
