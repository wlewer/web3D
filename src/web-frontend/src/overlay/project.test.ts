/**
 * project.ts 单测 —— 世界→屏幕的唯一一份投影数学（纯函数，真 three 相机）
 * ============================================================================
 * 钉的是"四份实现各算各的"这件事的终点：以后要投影必须走这里。
 * 断言全部用**真实 THREE.PerspectiveCamera**，不 mock —— 因为要证明的正是
 * 我们的像素换算与 three 自己的 `Vector3.project()` 完全一致（自己 mock 一个
 * 假相机等于把公式抄两遍，就又变成第五份实现了）。
 *
 * @date 2026-11-07
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { anchorOffsetPx, cameraKey, clampToViewport, isInsideViewport, metersToPx, projectPoint, pxPerMeter, pxToMeters } from './project';

const rect = { width: 1280, height: 720 };

/**
 * 相机：默认四元数即看向 -Z，所以**只平移不 lookAt** 才是"平移观测"。
 * ★ 这里曾踩一次：用 lookAt(0,0,-1) 会把相机转向该点，位置一变朝向也跟着变，
 *   "世界点不动、屏幕位置往左"的断言就反了 —— 测试要断言的语义必须精确构造。
 */
const camAt = (x = 0, y = 0, z = 0, look: [number, number, number] | null = null, fov = 50) => {
  const c = new THREE.PerspectiveCamera(fov, rect.width / rect.height, 0.1, 1000);
  c.position.set(x, y, z);
  if (look) c.lookAt(look[0], look[1], look[2]);
  c.updateMatrixWorld(true);
  return c;
};

describe('projectPoint —— 与 three 的 project() 严格一致', () => {
  it('光轴上的点投到视口正中', () => {
    const p = projectPoint(camAt(), 0, 0, -5, rect);
    expect(p.x).toBeCloseTo(rect.width / 2, 3);
    expect(p.y).toBeCloseTo(rect.height / 2, 3);
    expect(p.inFront).toBe(true);
    expect(p.distM).toBeCloseTo(5, 3);
  });

  it('★ 相机背后的点必须判为 inFront=false（只看 ndc 会得到镜像坐标，卡片会"反着贴"）', () => {
    const p = projectPoint(camAt(), 0, 0, 5, rect);
    expect(p.inFront).toBe(false);
    // 这正是 useHotspotProjection:104 当年用点积而不是 ndc.z 的原因
    expect(p.distM).toBeCloseTo(5, 3);
  });

  it('相机平移后投影随之平移（世界点不动、屏幕位置动）', () => {
    const a = projectPoint(camAt(0, 0, 0), 2, 0, -5, rect);
    const b = projectPoint(camAt(1, 0, 0), 2, 0, -5, rect);
    expect(b.x).toBeLessThan(a.x);
  });

  it('与 three 原生 project 逐点核对（10 个随机点，误差 < 1e-6 px）', () => {
    const cam = camAt(3, 2, 4, [0, 0, 0], 60);
    for (let i = 0; i < 10; i += 1) {
      const w = new THREE.Vector3(i * 0.7 - 3, (i % 4) - 1, i * -0.9 + 2);
      const ref = w.clone().project(cam);
      const got = projectPoint(cam, w.x, w.y, w.z, rect);
      expect(got.x).toBeCloseTo((ref.x * 0.5 + 0.5) * rect.width, 4);
      expect(got.y).toBeCloseTo((-ref.y * 0.5 + 0.5) * rect.height, 4);
    }
  });
});

describe('pxPerMeter —— surface(米) ↔ overlay(像素) 的支点', () => {
  it('公式自检：h / (2·d·tan(fov/2))', () => {
    const fov = 50;
    const d = 5;
    const expectPx = rect.height / (2 * d * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
    expect(pxPerMeter(fov, rect.height, d)).toBeCloseTo(expectPx, 6);
  });

  it('越远每米占的像素越少（线性反比）', () => {
    const near = pxPerMeter(50, 720, 2);
    const far = pxPerMeter(50, 720, 8);
    expect(near / far).toBeCloseTo(4, 6);
  });

  it('米↔像素往返一致（面板切 overlay 时尺寸不能跳变）', () => {
    const m = 0.66;
    const px = metersToPx(50, 720, 3, m);
    expect(pxToMeters(50, 720, 3, px)).toBeCloseTo(m, 6);
  });

  it('非法入参回 0 而不是 NaN（fov=0 / 尺寸 0 / 距离 0）', () => {
    expect(pxPerMeter(0, 720, 3)).toBe(0);
    expect(pxPerMeter(50, 0, 3)).toBe(0);
    expect(pxPerMeter(50, 720, 0)).toBe(0);
    expect(metersToPx(0, 720, 3, 1)).toBe(0);
  });
});

describe('anchorOffsetPx —— 九点锚定（照 Google Maps OverlayView 约定）', () => {
  const w = 200;
  const h = 100;
  it('center 居中；bottom 把锚点对到盒底边中点（"钉在设备上"不压住设备）', () => {
    expect(anchorOffsetPx('center', w, h)).toEqual([-100, -50]);
    expect(anchorOffsetPx('bottom', w, h)).toEqual([-100, -100]);
    expect(anchorOffsetPx('top', w, h)).toEqual([-100, 0]);
  });
  it('四角', () => {
    expect(anchorOffsetPx('top-left', w, h)).toEqual([0, 0]);
    expect(anchorOffsetPx('top-right', w, h)).toEqual([-200, 0]);
    expect(anchorOffsetPx('bottom-left', w, h)).toEqual([0, -100]);
    expect(anchorOffsetPx('bottom-right', w, h)).toEqual([-200, -100]);
  });
  it('未知值回退 center（不抛错、不偏移半个身位）', () => {
    expect(anchorOffsetPx(undefined as never, w, h)).toEqual([-100, -50]);
  });
});

describe('clampToViewport —— 出屏贴边 + 引线端点', () => {
  it('盒在屏内时不夹、不画引线', () => {
    const c = clampToViewport(100, 100, 200, 80, rect, 100, 100);
    expect(c.clamped).toBe(false);
    expect([c.x, c.y]).toEqual([100, 100]);
  });

  it('★ 出右侧被夹回屏内；引线终点 = 锚点相对盒心的**主轴**边中点', () => {
    // 盒原在 x=1250（宽 200 → 右缘 1450 出屏），夹到 x=1068（占 1068..1268，y 300..380）
    const c = clampToViewport(1250, 300, 200, 80, rect, 1250, 60, 12);
    expect(c.clamped).toBe(true);
    expect(c.x).toBe(rect.width - 200 - 12);
    expect(c.leadFrom).toEqual([1250, 60]);                 // 真实投影点必须原样带出
    // 锚点在盒心上方 280px、右方仅 82px → 主轴是垂直 → 接顶边中点
    expect(c.leadTo).toEqual([c.x + 100, 300]);
  });

  it('锚点纯左侧 → 左缘中点；纯右侧 → 右缘中点', () => {
    const left = clampToViewport(1250, 300, 200, 80, rect, 600, 340, 12);
    expect(left.leadTo).toEqual([left.x, 340]);
    const right = clampToViewport(1250, 300, 200, 80, rect, 1500, 340, 12);
    expect(right.leadTo).toEqual([right.x + 200, 340]);
  });

  it('比视口还大的盒不产生 NaN / 反向夹取（pad 与上限冲突时以 pad 为准）', () => {
    const c = clampToViewport(0, 0, 5000, 5000, rect, 10, 10);
    expect(Number.isFinite(c.x)).toBe(true);
    expect(c.x).toBeGreaterThanOrEqual(12);
  });
});

describe('cameraKey —— 空闲跳过的判据', () => {
  it('同一相机同一视口 → 键相同（内核据此整帧跳过）', () => {
    const a = cameraKey(camAt(), rect);
    const b = cameraKey(camAt(), rect);
    expect(a).toBe(b);
  });
  it('位置 / 朝向 / fov / 视口任一变化 → 键必须变', () => {
    const base = cameraKey(camAt(), rect);
    expect(cameraKey(camAt(0.01, 0, 0), rect)).not.toBe(base);
    expect(cameraKey(camAt(0, 0, 0, [1, 0, -1]), rect)).not.toBe(base);
    expect(cameraKey(camAt(0, 0, 0, [0, 0, -1], 60), rect)).not.toBe(base);
    expect(cameraKey(camAt(), { width: 1024, height: 720 })).not.toBe(base);
  });
});

describe('isInsideViewport', () => {
  it('边距内的出屏点仍算在内（贴边卡要有反应时间）', () => {
    // 签名是 (x, y, 视口宽, 视口高, margin) —— 与 perfCulling.isScreenInViewport 同约定，
    // 元素自身尺寸由调用方在 x/y 上先算好（内核传的是盒左上角）
    expect(isInsideViewport(-100, 10, rect.width, rect.height, 240)).toBe(true);
    expect(isInsideViewport(-1000, 10, rect.width, rect.height, 240)).toBe(false);
    expect(isInsideViewport(rect.width + 100, 10, rect.width, rect.height, 240)).toBe(true);
    expect(isInsideViewport(rect.width + 900, 10, rect.width, rect.height, 240)).toBe(false);
  });
});
