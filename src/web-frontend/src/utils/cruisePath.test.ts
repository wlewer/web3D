/**
 * 巡航轨迹工具契约测试（utils/cruisePath）
 *
 * 钉死的契约：
 *   1. buildCruiseSampler —— 航点 <2 视为未配置（null）；≥2 可沿弧长匀速采样；闭环自动回绕。
 *   2. buildCruiseTubeGeometry —— 航点 <2 返回 null（不连线）；≥2 返回可用管道几何。
 *      ★ 本函数是「航点可视化」与「拖拽航点实时预览」的**单一真源**，回归会同时影响两处。
 *   3. effectiveCruiseSpeed —— 用户显式 speed 忠实透传（不钳制）；未设时按路径长度自适应。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildCruiseSampler, buildCruiseTubeGeometry, effectiveCruiseSpeed } from './cruisePath';
import type { CruiseConfig, CruiseWaypoint } from '../admin/modules/scene-composer/types';

const wp = (id: string, p: [number, number, number], t: [number, number, number] = [0, 0, 0]): CruiseWaypoint => ({
  id,
  position: p,
  target: t,
});

const cfg = (over: Partial<CruiseConfig> = {}): CruiseConfig => ({
  enabled: true,
  intervalMs: 4000,
  mode: 'path',
  waypoints: [],
  loop: true,
  ...over,
});

describe('buildCruiseSampler —— 航点样条采样', () => {
  it('航点 <2 → null（视为未配置，回退 orbit / 停巡）', () => {
    expect(buildCruiseSampler(cfg({ waypoints: [wp('a', [0, 0, 0])] }))).toBeNull();
    expect(buildCruiseSampler(cfg({ waypoints: [] }))).toBeNull();
  });

  it('缺少 target 的航点不参与（必须 position + target 都有）', () => {
    const bad = { id: 'b', position: [0, 0, 0] } as unknown as CruiseWaypoint;
    expect(buildCruiseSampler(cfg({ waypoints: [wp('a', [0, 0, 0], [0, 0, 1]), bad] }))).toBeNull();
  });

  it('≥2 航点 → 有长度的采样器；u=0/1 落在端点上（开环钳制）', () => {
    const s = buildCruiseSampler(
      cfg({ loop: false, waypoints: [wp('a', [0, 0, 0]), wp('b', [2, 0, 0]), wp('c', [4, 0, 0])] }),
    );
    expect(s).not.toBeNull();
    expect(s!.length).toBeGreaterThan(1);
    expect(s!.closed).toBe(false);
    expect(s!.sampleAt(0).position.x).toBeCloseTo(0, 3);
    expect(s!.sampleAt(1).position.x).toBeCloseTo(4, 2);
    // 开环超界 → 钳到终点（不越界）
    expect(s!.sampleAt(5).position.x).toBeCloseTo(4, 2);
  });

  it('闭环：u 超 1 自动回绕（u=1 与 u=0 同点）', () => {
    const s = buildCruiseSampler(
      cfg({ loop: true, waypoints: [wp('a', [0, 0, 0]), wp('b', [2, 0, 0]), wp('c', [2, 0, 2])] }),
    );
    expect(s!.closed).toBe(true);
    const p0 = s!.sampleAt(0).position;
    const p1 = s!.sampleAt(1).position;
    expect(p1.x).toBeCloseTo(p0.x, 3);
    expect(p1.z).toBeCloseTo(p0.z, 3);
  });

  it('fov 相邻航点间线性插值（缺省 50）', () => {
    const s = buildCruiseSampler(
      cfg({
        loop: false,
        waypoints: [
          { ...wp('a', [0, 0, 0]), fov: 30 },
          { ...wp('b', [2, 0, 0]), fov: 70 },
        ],
      }),
    );
    expect(s!.sampleAt(0).fov).toBeCloseTo(30, 2);
    expect(s!.sampleAt(1).fov).toBeCloseTo(70, 2);
  });
});

describe('buildCruiseTubeGeometry —— 轨迹管道几何（单一真源）', () => {
  it('航点 <2 → null（不足则不连线）', () => {
    expect(buildCruiseTubeGeometry([], true)).toBeNull();
    expect(buildCruiseTubeGeometry([new THREE.Vector3(0, 0, 0)], true)).toBeNull();
  });

  it('≥2 → 返回带顶点的管道几何', () => {
    const geo = buildCruiseTubeGeometry(
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(2, 0, 0), new THREE.Vector3(2, 0, 2)],
      true,
    );
    expect(geo).not.toBeNull();
    expect(geo!.getAttribute('position').count).toBeGreaterThan(0);
  });

  it('闭环与开环都可用（不抛异常）', () => {
    const pts = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 1)];
    expect(() => buildCruiseTubeGeometry(pts, false)).not.toThrow();
    expect(() => buildCruiseTubeGeometry(pts, true)).not.toThrow();
  });
});

describe('effectiveCruiseSpeed —— 自适应速度', () => {
  it('用户显式设置 → 忠实透传（不钳制，保「时长↔速度」一一对应）', () => {
    expect(effectiveCruiseSpeed(cfg({ speed: 0.1071 }), 5)).toBeCloseTo(0.1071, 4);
    expect(effectiveCruiseSpeed(cfg({ speed: 60 }), 5)).toBe(60);
  });

  it('未设置 → 按路径长度自适应，且 ≥ 最慢速（小场景不会瞬间跑完）', () => {
    const s = effectiveCruiseSpeed(cfg({ speed: undefined }), 3); // 极短路径
    expect(s).toBeGreaterThanOrEqual(0.1);
  });
});
