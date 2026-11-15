/**
 * 巡航采样器「匀速性」回归测试（2026-09-23 用户反馈「预览巡航一走一停」排查用）
 * ============================================================================
 * 假设：sampleAt(u) 是弧长参数化 → 均匀 u 步进应产生**近似等距**的位移（无航点处骤停）。
 * 本测试在含 6 个航点（含急转弯）的轨迹上密集采样，断言：
 *   ① 每一步位移 > 0（全程无停顿点）；
 *   ② 步长变异系数（std/mean）< 15%（急转弯的弧长弦长差允许少量波动）。
 * 若本测试通过而实机仍「一走一停」→ 问题不在采样器，在相机驱动层（oc.update 抖动/掉帧）。
 */
import { describe, expect, it } from 'vitest';
import { buildCruiseSampler } from './cruisePath';
import type { CruiseConfig } from '../admin/modules/scene-composer/types';

function mkCruise(): CruiseConfig {
  // 6 航点、含急转弯与高低起伏（模拟真实编排）
  const wps = [
    { id: 'w1', position: [0, 2, 0] as [number, number, number], target: [0, 2, 5] as [number, number, number], fov: 50 },
    { id: 'w2', position: [8, 2.5, 4] as [number, number, number], target: [0, 2, 4] as [number, number, number], fov: 55 },
    { id: 'w3', position: [8, 1.5, 12] as [number, number, number], target: [2, 1, 8] as [number, number, number], fov: 45 },
    { id: 'w4', position: [-3, 3, 10] as [number, number, number], target: [0, 1.5, 4] as [number, number, number], fov: 60 },
    { id: 'w5', position: [-6, 2, 3] as [number, number, number], target: [1, 2, 2] as [number, number, number], fov: 50 },
    { id: 'w6', position: [-2, 2.2, -3] as [number, number, number], target: [0, 1.8, 2] as [number, number, number], fov: 48 },
  ];
  return {
    enabled: true,
    loop: false,
    mode: 'path',
    intervalMs: 4000,
    speed: 3,
    waypoints: wps,
  } as unknown as CruiseConfig;
}

describe('cruisePath 匀速性（预览巡航「一走一停」回归）', () => {
  it('均匀 u 步进的位移无停顿点且变异系数 < 15%', () => {
    const s = buildCruiseSampler(mkCruise());
    expect(s).not.toBeNull();
    const N = 400;
    const dists: number[] = [];
    let prev = s!.sampleAt(0).position;
    for (let i = 1; i <= N; i += 1) {
      const cur = s!.sampleAt(i / N).position;
      dists.push(cur.distanceTo(prev));
      prev = cur;
    }
    // ① 无停顿：每步位移必须显著大于 0（阈值取平均步长的 5%）
    const mean = dists.reduce((a, b) => a + b, 0) / dists.length;
    const min = Math.min(...dists);
    expect(min).toBeGreaterThan(mean * 0.05);
    // ② 匀速：变异系数 < 15%
    const std = Math.sqrt(dists.reduce((a, b) => a + (b - mean) ** 2, 0) / dists.length);
    expect(std / mean).toBeLessThan(0.15);
  });
});
