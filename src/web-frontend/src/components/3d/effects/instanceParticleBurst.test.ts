/**
 * instanceParticleBurst 采样数学单测（2026-09-24 P2a）
 *
 * 只测**纯数学**部分（面积加权采样/点云抽稀/随机数），不碰 WebGL：
 *  ① BoxGeometry 六面等面积 → 采样应按面均匀分布（每面 ≈ count/6）——
 *     这是"颗粒均匀覆盖模型"的根基，分布偏了特效会一块密一块疏；
 *  ② 采样点必须落在模型包围盒内（越界 = 坐标变换错误，特效会"飞出模型"）；
 *  ③ 随机数可复现（同 seed 同序列）——否则同一模型每次特效形态不同。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { mulberry32, sampleCloud, sampleSurface } from './instanceParticleBurst';

describe('mulberry32', () => {
  it('同 seed 序列一致（特效可复现）', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 8; i += 1) expect(a()).toBe(b());
  });

  it('输出在 [0,1)', () => {
    const r = mulberry32(7);
    for (let i = 0; i < 200; i += 1) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('sampleSurface（BoxGeometry 面积加权）', () => {
  // 1×1×1 盒子：6 面各 1m²，总面积 6
  const box = new THREE.BoxGeometry(1, 1, 1);
  const COUNT = 6000;

  const sample = () => sampleSurface(box, COUNT, mulberry32(1234));

  it('返回数量 = 请求的 count', () => {
    const s = sample();
    expect(s.positions.length).toBe(COUNT * 3);
    expect(s.normals.length).toBe(COUNT * 3);
    expect(s.colors.length).toBe(COUNT * 3);
  });

  it('全部落在包围盒内（±1e-6 容差）', () => {
    const s = sample();
    for (let i = 0; i < s.positions.length; i += 3) {
      expect(Math.abs(s.positions[i])).toBeLessThanOrEqual(0.5 + 1e-6);
      expect(Math.abs(s.positions[i + 1])).toBeLessThanOrEqual(0.5 + 1e-6);
      expect(Math.abs(s.positions[i + 2])).toBeLessThanOrEqual(0.5 + 1e-6);
    }
  });

  it('六面均匀分布（各面占比 ≈ 1/6，±8%）', () => {
    const s = sample();
    // 按主法线轴分桶：±X/±Y/±Z 六个面
    const buckets = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < s.normals.length; i += 3) {
      const [nx, ny, nz] = [s.normals[i], s.normals[i + 1], s.normals[i + 2]];
      const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
      if (ax >= ay && ax >= az) buckets[nx > 0 ? 0 : 1] += 1;
      else if (ay >= az) buckets[ny > 0 ? 2 : 3] += 1;
      else buckets[nz > 0 ? 4 : 5] += 1;
    }
    const expected = COUNT / 6;
    for (const b of buckets) {
      expect(b).toBeGreaterThan(expected * 0.92);
      expect(b).toBeLessThan(expected * 1.08);
    }
  });

  it('法线是单位向量', () => {
    const s = sample();
    for (let i = 0; i < s.normals.length; i += 3) {
      const len = Math.hypot(s.normals[i], s.normals[i + 1], s.normals[i + 2]);
      expect(len).toBeCloseTo(1, 3);
    }
  });

  it('count 钳到 ≥1', () => {
    const s = sampleSurface(box, 0, mulberry32(1));
    expect(s.positions.length).toBe(3);
  });
});

describe('sampleCloud（点云抽稀）', () => {
  it('等步长抽稀：数量正确、点在原点集范围内、方向指向外侧', () => {
    const N = 1000;
    const positions = new Float32Array(N * 3);
    for (let i = 0; i < N; i += 1) {
      // 半径 1 的球面点
      const th = (i / N) * Math.PI * 2;
      const ph = Math.acos(1 - (2 * (i % 50)) / 50);
      positions[i * 3] = Math.sin(ph) * Math.cos(th);
      positions[i * 3 + 1] = Math.cos(ph);
      positions[i * 3 + 2] = Math.sin(ph) * Math.sin(th);
    }
    const attr = new THREE.BufferAttribute(positions, 3);
    const s = sampleCloud(attr, 200, mulberry32(9), new THREE.Vector3(0, 0, 0));
    expect(s.positions.length).toBe(200 * 3);
    for (let i = 0; i < s.positions.length; i += 3) {
      const r = Math.hypot(s.positions[i], s.positions[i + 1], s.positions[i + 2]);
      expect(r).toBeLessThanOrEqual(1.001);
      // 方向 = 径向 → 与位置同向（点积 ≈ 半径 > 0）
      const dot = s.positions[i] * s.normals[i] + s.positions[i + 1] * s.normals[i + 1] + s.positions[i + 2] * s.normals[i + 2];
      expect(dot).toBeGreaterThan(0);
    }
  });
});
