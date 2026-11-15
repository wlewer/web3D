/**
 * VRLab · 镜头桥与取景度量单测
 * ---------------------------------------------------------------------------
 * 为什么必须锁：①`camera_params` 在库里混着 4 种历史形状，解析错 ⇒ 点开模型"缩成一团/怼进点云"；
 * ②"取景是否合理"如果只靠肉眼，回归时无法判定 ⇒ 用投影覆盖率给出可量化判据。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  bboxScreenStats,
  cameraFromParams,
  framingMode,
  grayStats,
  isReasonableFraming,
  judgeFraming,
  toPoseParam,
} from '../camera';

describe('camera · 模型自带镜头解析（4 种历史形状）', () => {
  it('① position + target（+zoom）', () => {
    const c = cameraFromParams(JSON.stringify({ position: [1, 2, 3], target: [0, 0, 0], zoom: 1 }));
    expect(c).not.toBeNull();
    expect(c!.position).toEqual([1, 2, 3]);
    expect(c!.target).toEqual([0, 0, 0]);
  });

  it('② supersplat 短键 p / a / d（欧拉角 + 距离 反算注视点）', () => {
    // pitch=0, yaw=0 ⇒ forward = (0,0,-1)；distance=5 ⇒ target = p + (0,0,-5)
    const c = cameraFromParams(JSON.stringify({ p: [0, 0, 10], a: [0, 0, 0], d: 5 }));
    expect(c).not.toBeNull();
    expect(c!.position).toEqual([0, 0, 10]);
    expect(c!.target[2]).toBeCloseTo(5, 4);
    // yaw=90° ⇒ forward = (-1,0,0)
    const c2 = cameraFromParams(JSON.stringify({ p: [0, 0, 0], a: [0, 90, 0], d: 2 }));
    expect(c2!.target[0]).toBeCloseTo(-2, 4);
  });

  it('③ position + angles + distance + fov（fov 必须透传）', () => {
    const c = cameraFromParams(JSON.stringify({ position: [0, 1, 3], angles: [0, 0, 0], distance: 3, fov: 75, mode: 'orbit' }));
    expect(c).not.toBeNull();
    expect(c!.fov).toBe(75);
    expect(c!.target[1]).toBeCloseTo(1, 4);
  });

  it('④ 无引号脏数据（项目实锤过的历史脏串）也能解析', () => {
    const c = cameraFromParams('{position:[1,2,3],target:[0,0,0],zoom:1}');
    expect(c).not.toBeNull();
    expect(c!.position).toEqual([1, 2, 3]);
  });

  it('空串/非法 → null（调用方必须回退自动取景）', () => {
    expect(cameraFromParams('')).toBeNull();
    expect(cameraFromParams(null)).toBeNull();
    expect(cameraFromParams('not json at all {')).toBeNull();
    expect(cameraFromParams(JSON.stringify({ foo: 1 }))).toBeNull();
  });

  it('toPoseParam：6 个数、可被 parsePose 反向解析', () => {
    const s = toPoseParam({ position: [1.23456, 2, 3], target: [0, 0, 0] });
    expect(s.split(',')).toHaveLength(6);
    expect(Number(s.split(',')[0])).toBeCloseTo(1.2346, 3);
  });
});

describe('camera · 取景度量（"缩成一团"的可回归判据）', () => {
  const cam = (pos: [number, number, number], target: [number, number, number]) => {
    const c = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
    c.position.set(...pos);
    c.lookAt(new THREE.Vector3(...target));
    c.updateMatrixWorld(true);
    return c;
  };
  const unitBox = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));

  it('正常取景：覆盖率合理、居中、无穿模', () => {
    const s = bboxScreenStats(cam([0, 0, 6], [0, 0, 0]), unitBox);
    expect(s.behind).toBe(0);
    expect(s.coverage).toBeGreaterThan(0.05);
    expect(s.coverage).toBeLessThan(0.95);
    expect(Math.abs(s.center[0])).toBeLessThan(0.2);
    expect(isReasonableFraming(s)).toBe(true);
  });

  it('"缩成一团"：站太远 ⇒ 覆盖率过低 ⇒ 判不合理', () => {
    const s = bboxScreenStats(cam([0, 0, 60], [0, 0, 0]), unitBox);
    expect(s.coverage).toBeLessThan(0.03);
    expect(isReasonableFraming(s)).toBe(false);
  });

  it('"怼进点云"：相机在物体内部 ⇒ 出现穿模角点 ⇒ 判不合理', () => {
    const s = bboxScreenStats(cam([0, 0, 0], [0, 0, -1]), unitBox);
    expect(s.behind).toBeGreaterThan(0);
    expect(isReasonableFraming(s)).toBe(false);
  });

  it('侧向偏置过大 ⇒ 偏心判据生效', () => {
    // 相机朝正前方看，而模型在左侧 12 单位 ⇒ 投影重心跑出画面（偏心）
    const s = bboxScreenStats(cam([12, 0, 6], [12, 0, -10]), unitBox);
    expect(Math.abs(s.center[0])).toBeGreaterThan(0.6);
    expect(isReasonableFraming(s)).toBe(false);
  });

  it('取景形态：内部 / 贴脸 / 物体 三态必须分清（包厢模型实测教训）', () => {
    // 相机在盒内
    expect(framingMode(cam([0, 0, 0], [0, 0, -1]), unitBox)).toBe('inside');
    // 盒外但距离 ≤ 1.2×对角线（对角线≈3.46）
    expect(framingMode(cam([0, 0, 3.5], [0, 0, 0]), unitBox)).toBe('closeup');
    // 远距离：标准物体视角
    expect(framingMode(cam([0, 0, 20], [0, 0, 0]), unitBox)).toBe('object');
  });

  it('内部/贴脸视角只要求"有内容"（覆盖率 100% + 角点在后方属正常）', () => {
    // 相机在盒内：8 个角点都在后方、覆盖率 100%
    const s = bboxScreenStats(cam([0, 0, 0], [0, 0, -1]), unitBox);
    expect(judgeFraming(s, 'inside').ok).toBe(true);
    // 同样的数字按"物体视角"判就会误报（这正是包厢模型实测踩到的坑）
    expect(judgeFraming(s, 'object').ok).toBe(false);
  });

  it('grayStats：黑屏与单色糊屏都能被抓到', () => {
    const black = grayStats(new Array(64 * 36).fill(0));
    expect(black.std).toBe(0);
    expect(black.nonBg).toBe(0);
    const grad = grayStats(Array.from({ length: 64 * 36 }, (_, i) => (i % 64) * 4));
    expect(grad.std).toBeGreaterThan(6);
    expect(grad.nonBg).toBeGreaterThan(0.9);
  });
});
