// 自动取景推荐引擎单测（规格 §4.6 六组用例 + 逆运算/降级/时刻数护栏）
import { describe, it, expect } from 'vitest';
import { classifyShape, samplesForOverlap, suggestFraming } from './framingPreset';
import { ringOverlap } from './trajectory';
import type { ModelBounds } from './types';

const boundsOf = (size: [number, number, number]): ModelBounds => ({
  center: [0, 0, 0],
  radius: Math.max(...size) / 2,
  size,
});

describe('classifyShape 形态分类（主轴互斥 + 横宽附加标记）', () => {
  it('高瘦 → TALL', () => {
    expect(classifyShape([1, 3, 1]).kind).toBe('TALL');
  });
  it('扁平 → FLAT', () => {
    expect(classifyShape([3, 0.6, 2]).kind).toBe('FLAT');
  });
  it('等轴 → CUBIC', () => {
    const s = classifyShape([2, 2, 2]);
    expect(s.kind).toBe('CUBIC');
    expect(s.wide).toBe(false);
  });
  it('[4,1,1] 按 §4.2 判据是 FLAT，同时带横宽标记 wide', () => {
    // 规格 §4.6 用例 4 写作「CUBIC+WIDE」，但 h=1/w=4 → aspectHW=0.25 < 0.45，
    // 按 §4.2 的规范算法只能落 FLAT；此处以规范算法为准并保留 wide 标记。
    const s = classifyShape([4, 1, 1]);
    expect(s.kind).toBe('FLAT');
    expect(s.wide).toBe(true);
    expect(s.aspectWD).toBe(4);
  });
});

describe('samplesForOverlap 是 ringOverlap 的严格逆运算', () => {
  const cases = [
    { fov: 50, aspect: 16 / 9 },
    { fov: 50, aspect: 1 },
    { fov: 50, aspect: 9 / 16 },
    { fov: 35, aspect: 16 / 9 },
  ];
  it.each(cases)('fov=$fov aspect=$aspect 反解后重叠率 ≥ 70%', ({ fov, aspect }) => {
    const shape = classifyShape([2, 2, 2]);
    const n = samplesForOverlap(0.7, fov, aspect, shape);
    expect(n).toBeGreaterThanOrEqual(12);
    expect(n).toBeLessThanOrEqual(120);
    expect(ringOverlap(n, fov, aspect)).toBeGreaterThanOrEqual(0.7);
  });
  it('横宽资产采样数按比例上调', () => {
    const cubic = samplesForOverlap(0.7, 50, 16 / 9, classifyShape([2, 2, 2]));
    const wide = samplesForOverlap(0.7, 50, 16 / 9, classifyShape([4, 1, 1]));
    expect(wide).toBeGreaterThanOrEqual(Math.round(cubic * 1.15));
  });
  it('TALL 推荐的 9:16 竖幅满足 ≥70% 重叠（按建议画幅反解）', () => {
    const s = suggestFraming(boundsOf([1, 3, 1]), 50, '16:9')!;
    expect(s.aspect).toBe('9:16');
    expect(ringOverlap(s.traj.samplesPerRing!, 50, 9 / 16)).toBeGreaterThanOrEqual(0.7);
  });
});

describe('suggestFraming 参数档位', () => {
  it('TALL：±60°/5 层/9:16', () => {
    const s = suggestFraming(boundsOf([1, 3, 1]), 50, '16:9');
    expect(s).not.toBeNull();
    expect(s!.shape.kind).toBe('TALL');
    expect(s!.traj.elevationMinDeg).toBe(-60);
    expect(s!.traj.elevationMaxDeg).toBe(60);
    expect(s!.traj.tierCount).toBe(5);
    expect(s!.traj.radiusScale).toBe(1);
    expect(s!.aspect).toBe('9:16');
  });
  it('FLAT：0~60°/3 层/16:9', () => {
    const s = suggestFraming(boundsOf([3, 0.6, 2]), 50, '1:1');
    expect(s!.shape.kind).toBe('FLAT');
    expect(s!.traj.elevationMinDeg).toBe(0);
    expect(s!.traj.elevationMaxDeg).toBe(60);
    expect(s!.traj.tierCount).toBe(3);
    expect(s!.aspect).toBe('16:9');
  });
  it('CUBIC：±45°/tier 0/画幅不变', () => {
    const s = suggestFraming(boundsOf([2, 2, 2]), 50, '1:1');
    expect(s!.shape.kind).toBe('CUBIC');
    expect(s!.traj.elevationMinDeg).toBe(-45);
    expect(s!.traj.elevationMaxDeg).toBe(45);
    expect(s!.traj.tierCount).toBe(0);
    expect(s!.aspect).toBe('1:1');
  });
  it('4D 推荐固定 24 台 / 4 层 / 顶层 60°，半径沿用自动语义', () => {
    const s = suggestFraming(boundsOf([2, 2, 2]), 50, '16:9');
    expect(s!.rig.cameraCount).toBe(24);
    expect(s!.rig.tierCount).toBe(4);
    expect(s!.rig.elevationMaxDeg).toBe(60);
    expect(s!.rig.radiusOverride).toBe(0);
  });
  it('无动作周期时不臆测时刻数', () => {
    expect(suggestFraming(boundsOf([2, 2, 2]), 50, '16:9')!.rig.moments).toBeUndefined();
  });
  it('有动作周期时按周期×基准帧率推导，并受 480 帧上限钳制', () => {
    const s = suggestFraming(boundsOf([2, 2, 2]), 50, '16:9', 2);
    expect(s!.rig.moments).toBe(20);
    const long = suggestFraming(boundsOf([2, 2, 2]), 50, '16:9', 60);
    expect(long!.rig.moments).toBeLessThanOrEqual(Math.floor(480 / long!.rig.cameraCount));
  });
  it('480 帧放不下时保 24 台高覆盖，周期截到 20 时刻', () => {
    // 4s@10fps = 40 时刻；24 台 × 40 = 960 超限 → 保 24 台，时刻截到 20
    const s = suggestFraming(boundsOf([1, 3, 1]), 50, '16:9', 4)!;
    expect(s.rig.cameraCount).toBe(24);
    expect(s.rig.moments).toBe(20);
    expect(s.rig.wantedMoments).toBe(40);
    expect(s.rig.reducedCameras).toBe(false);
    expect(s.rig.cameraCount * (s.rig.moments ?? 0)).toBeLessThanOrEqual(480);
  });
});

describe('suggestFraming 手动形态覆盖（T-pose 人形出口）', () => {
  const xbot: [number, number, number] = [1.805, 1.809, 0.321]; // XBot 实测 bbox
  it('自动是 CUBIC，手动 TALL 后走竖幅/五层', () => {
    const auto = suggestFraming(boundsOf(xbot), 50, '16:9')!;
    expect(auto.shape.kind).toBe('CUBIC');
    const tall = suggestFraming(boundsOf(xbot), 50, '16:9', undefined, 'TALL')!;
    expect(tall.shape.kind).toBe('TALL');
    expect(tall.aspect).toBe('9:16');
    expect(tall.traj.tierCount).toBe(5);
    expect(tall.traj.elevationMinDeg).toBe(-60);
    expect(ringOverlap(tall.traj.samplesPerRing!, 50, 9 / 16)).toBeGreaterThanOrEqual(0.7);
  });
  it('手动 FLAT 后走 0~60° / 三层 / 16:9', () => {
    const flat = suggestFraming(boundsOf(xbot), 50, '9:16', undefined, 'FLAT')!;
    expect(flat.shape.kind).toBe('FLAT');
    expect(flat.aspect).toBe('16:9');
    expect(flat.traj.tierCount).toBe(3);
    expect(flat.traj.elevationMinDeg).toBe(0);
  });
});

describe('suggestFraming 安全降级', () => {
  it('size 缺失 → null', () => {
    expect(suggestFraming({ center: [0, 0, 0], radius: 1 }, 50, '16:9')).toBeNull();
  });
  it('size 含 NaN → null', () => {
    expect(suggestFraming(boundsOf([NaN, 1, 1]), 50, '16:9')).toBeNull();
  });
  it('bounds 为空 → null', () => {
    expect(suggestFraming(null, 50, '16:9')).toBeNull();
  });
});
