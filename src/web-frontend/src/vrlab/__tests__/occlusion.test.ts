/**
 * 遮挡剔除单测（必须"保守"：宁可多渲，不可错剔）
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { boxSamples, boxVolume, findOccluded, isOccluded } from '../occlusion';

const box = (cx: number, cy: number, cz: number, s = 1) =>
  new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(cx, cy, cz), new THREE.Vector3(s, s, s));

const CAM = new THREE.Vector3(0, 0, 0);
/** 薄挡板（不把相机包进去：相机在盒内时该盒不算遮挡体） */
const plate = (cx: number, cy: number, cz: number, sx: number, sy: number, sz = 0.2) =>
  new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(cx, cy, cz), new THREE.Vector3(sx, sy, sz));

describe('occlusion · 采样点', () => {
  it('中心 + 8 角 = 9 个采样', () => {
    expect(boxSamples(box(0, 0, 0)).length).toBe(9);
  });

  it('体积计算为正（大块才配当遮挡体）', () => {
    expect(boxVolume(box(0, 0, 0, 2))).toBeCloseTo(8, 6);
    expect(boxVolume(box(0, 0, 0, 1))).toBeLessThan(boxVolume(box(0, 0, 0, 2)));
  });
});

describe('occlusion · 遮挡判定（保守性）', () => {
  it('正前方大块挡住后方小块 ⇒ 判被遮挡', () => {
    const occluder = plate(0, 0, -2, 10, 10); // 大挡板（薄）
    const target = box(0, 0, -10, 1);   // 挡板正后方
    const r = isOccluded(target, [occluder], CAM);
    expect(r.occluded).toBe(true);
    expect(r.blocked).toBe(r.samples);
  });

  it('目标在挡板旁边（能看见）⇒ 不判遮挡', () => {
    const occluder = plate(0, 0, -2, 2, 2);
    const target = box(20, 0, -10, 1); // 视线绕开
    expect(isOccluded(target, [occluder], CAM).occluded).toBe(false);
  });

  it('只有部分采样被挡（边缘可见）⇒ 不判遮挡（保守）', () => {
    const occluder = plate(0, 0, -2, 1.5, 1.5);
    const target = box(1.2, 0, -6, 2); // 一半在挡板外
    const r = isOccluded(target, [occluder], CAM);
    expect(r.occluded).toBe(false);
    expect(r.blocked).toBeGreaterThan(0);
    expect(r.blocked).toBeLessThan(r.samples);
  });

  it('挡板比目标更远 ⇒ 不判遮挡（只允许"更近的"挡）', () => {
    const occluder = plate(0, 0, -20, 10, 10);
    const target = box(0, 0, -5, 1);
    expect(isOccluded(target, [occluder], CAM).occluded).toBe(false);
  });

  it('相机在盒内 ⇒ 该盒子不算遮挡体（否则整屏被剔）', () => {
    const inside = box(0, 0, 0, 8); // 相机在内部
    const target = box(0, 0, -6, 1);
    expect(isOccluded(target, [inside], CAM).occluded).toBe(false);
  });

  it('margin 变大更保守（本该遮挡的可能不算）', () => {
    const occluder = plate(0, 0, -4, 8, 8);
    const target = box(0, 0, -10, 1); // 挡板正后方
    expect(isOccluded(target, [occluder], CAM, { margin: 0 }).occluded).toBe(true);
    expect(isOccluded(target, [occluder], CAM, { margin: 9 }).occluded).toBe(false);
  });

  it('maxOccluders 限制生效但仍取最近的遮挡体', () => {
    const near = plate(0, 0, -2, 10, 10);
    const far = plate(0, 0, -50, 10, 10);
    const target = box(0, 0, -10, 1);
    expect(isOccluded(target, [far, near], CAM, { maxOccluders: 1 }).occluded).toBe(true);
  });
});

describe('occlusion · 批量', () => {
  it('findOccluded 只返回真正被挡的下标', () => {
    const items = [
      { box: plate(0, 0, -2, 3, 3) }, // 0 挡板本身（不被挡）
      { box: box(0, 0, -6, 1) },   // 1 在挡板后 ⇒ 被挡
      { box: box(20, 0, -10, 1) }, // 2 侧面 ⇒ 不被挡
    ];
    const idx = findOccluded(items, CAM);
    expect(idx.has(1)).toBe(true);
    expect(idx.has(2)).toBe(false);
  });
});



