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

  it('★ waypointU 与航点一一对应：sampleAt(waypointU[i]) 恰落在航点 i（到站停留契约，2026-10-01）', () => {
    const wps = [wp('a', [0, 0, 0]), wp('b', [3, 0, 1]), wp('c', [6, 0, 0]), wp('d', [3, 0, -1])];
    const open = buildCruiseSampler(cfg({ loop: false, waypoints: wps }))!;
    // 开环：首点 u=0、末点 u=1，逐点采样位置与航点重合（误差仅来自弧长表线性插值）
    expect(open.waypointU[0]).toBeCloseTo(0, 5);
    expect(open.waypointU[3]).toBeCloseTo(1, 5);
    wps.forEach((w, i) => {
      const p = open.sampleAt(open.waypointU[i]).position;
      expect(p.distanceTo(new THREE.Vector3(...(w.position as [number, number, number])))).toBeLessThan(0.01);
    });
    // 闭环：u 单调递增、首点 u=0（回绕点），采样位置同样逐点重合
    const closed = buildCruiseSampler(cfg({ loop: true, waypoints: wps }))!;
    expect(closed.waypointU[0]).toBeCloseTo(0, 5);
    for (let i = 1; i < closed.waypointU.length; i += 1) {
      expect(closed.waypointU[i]).toBeGreaterThan(closed.waypointU[i - 1]);
      const p = closed.sampleAt(closed.waypointU[i]).position;
      expect(p.distanceTo(new THREE.Vector3(...(wps[i].position as [number, number, number])))).toBeLessThan(0.01);
    }
  });

  it('★ 航点处注视点+fov 精确复现作者视角（2026-10-01 角度错位回归锁）：位置/注视两条曲线形状差异大时，sampleAt(waypointU[i]) 的 target/fov 仍必须等于航点 i', () => {
    // 故意让 target 点云与位置点云形状/弧长分布完全不同（target 全挤在一侧远方），
    // 复现「镜头到了航点上空、朝向却按注视曲线自身弧长错位」的原始 bug。
    const wps: CruiseWaypoint[] = [
      { ...wp('a', [0, 0, 0], [10, 5, -20]), fov: 30 },
      { ...wp('b', [3, 0, 1], [9, 2, -25]), fov: 60 },
      { ...wp('c', [6, 0, 0], [12, 8, -18]), fov: 45 },
      { ...wp('d', [3, 0, -1], [8, 1, -30]), fov: 70 },
    ];
    for (const loop of [false, true]) {
      const s = buildCruiseSampler(cfg({ loop, waypoints: wps }))!;
      wps.forEach((w, i) => {
        const pose = s.sampleAt(s.waypointU[i]);
        const wantTarget = new THREE.Vector3(...(w.target as [number, number, number]));
        const wantPos = new THREE.Vector3(...(w.position as [number, number, number]));
        expect(pose.position.distanceTo(wantPos)).toBeLessThan(0.01);
        expect(pose.target.distanceTo(wantTarget)).toBeLessThan(0.01);   // 旧实现此处偏差巨大
        expect(pose.fov).toBeCloseTo(w.fov as number, 1);                // fov 同步对齐
      });
    }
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
