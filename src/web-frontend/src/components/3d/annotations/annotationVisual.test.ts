/**
 * annotationVisual 单元测试（第 22 轮新增）
 *
 * ★ 守护两件事：
 *   1. 「不透明度」是**乘法叠加**在遮挡/可见性基准值之上，不能反过来覆盖 LOD 隐藏（0）语义；
 *   2. 「动画 class」切换必须**幂等** —— 否则 rAF 每帧 remove+add 会让浏览器重启动画，
 *      动画永远停在第一帧（这是本轮自己踩到并修掉的坑，必须有测试兜住）。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  userOpacity,
  applyOpacity,
  animClassOf,
  applyAnim,
  ANIM_CLASSES,
  setGeoScale,
  getGeoScale,
} from './annotationVisual';

const mkEl = () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
};

describe('annotationVisual · 不透明度', () => {
  it('缺省 / 非法值一律按 1 处理', () => {
    expect(userOpacity({})).toBe(1);
    expect(userOpacity({ opacity: undefined })).toBe(1);
    expect(userOpacity({ opacity: 'abc' })).toBe(1);
    expect(userOpacity({ opacity: NaN })).toBe(1);
  });

  it('越界值被夹到 [0,1]', () => {
    expect(userOpacity({ opacity: 5 })).toBe(1);
    expect(userOpacity({ opacity: -1 })).toBe(0);
    expect(userOpacity({ opacity: 0.4 })).toBe(0.4);
  });

  it('与遮挡基准值相乘，不覆盖 LOD 隐藏语义（base=0 恒为 0）', () => {
    const el = mkEl();
    applyOpacity(el, 0, { opacity: 0.8 });
    expect(el.style.opacity).toBe('0');

    applyOpacity(el, 0.3, { opacity: 0.5 });
    expect(el.style.opacity).toBe('0.15');

    applyOpacity(el, 1, { opacity: 0.5 });
    expect(el.style.opacity).toBe('0.5');

    applyOpacity(el, 1, {});
    expect(el.style.opacity).toBe('1');
  });

  it('el 为 null 不抛异常', () => {
    expect(() => applyOpacity(null, 1, {})).not.toThrow();
  });
});

describe('annotationVisual · 动画 class', () => {
  it('只认 pulse/breathe/flash，其余（none/未知）为空', () => {
    expect(animClassOf({ animation: 'pulse' })).toBe('ann-anim-pulse');
    expect(animClassOf({ animation: 'breathe' })).toBe('ann-anim-breathe');
    expect(animClassOf({ animation: 'flash' })).toBe('ann-anim-flash');
    expect(animClassOf({ animation: 'none' })).toBe('');
    expect(animClassOf({})).toBe('');
    expect(animClassOf({ animation: 'bounce' })).toBe('');
  });

  it('★ 幂等：重复 apply 同一 class 不产生 remove+add（否则动画每帧重启）', () => {
    const el = mkEl();
    applyAnim(el, 'ann-anim-pulse');
    const removeSpy = vi.spyOn(el.classList, 'remove');
    const addSpy = vi.spyOn(el.classList, 'add');

    // 模拟 rAF 每帧调用 10 次
    for (let i = 0; i < 10; i++) applyAnim(el, 'ann-anim-pulse');

    expect(removeSpy).not.toHaveBeenCalled();
    expect(addSpy).not.toHaveBeenCalled();
    expect(el.classList.contains('ann-anim-pulse')).toBe(true);
    removeSpy.mockRestore();
    addSpy.mockRestore();
  });

  it('★ 幂等：cls 为空且本来就没有动画 class 时也不做 DOM 操作', () => {
    const el = mkEl();
    const removeSpy = vi.spyOn(el.classList, 'remove');
    for (let i = 0; i < 5; i++) applyAnim(el, '');
    expect(removeSpy).not.toHaveBeenCalled();
    removeSpy.mockRestore();
  });

  it('切换动画时旧 class 被清干净，不会残留多个', () => {
    const el = mkEl();
    applyAnim(el, 'ann-anim-pulse');
    applyAnim(el, 'ann-anim-flash');
    const present = ANIM_CLASSES.filter((c) => el.classList.contains(c));
    expect(present).toEqual(['ann-anim-flash']);

    applyAnim(el, '');
    expect(ANIM_CLASSES.filter((c) => el.classList.contains(c))).toEqual([]);
  });
});

describe('annotationVisual · 地理配准比例', () => {
  afterEach(() => setGeoScale(1));

  it('非法比例回落为 1（避免测距显示 NaN / 负数）', () => {
    setGeoScale(0);
    expect(getGeoScale()).toBe(1);
    setGeoScale(-3);
    expect(getGeoScale()).toBe(1);
    setGeoScale(NaN);
    expect(getGeoScale()).toBe(1);
    setGeoScale(undefined);
    expect(getGeoScale()).toBe(1);
  });

  it('正常比例可被读取（测距显示 = 模型单位 × 比例）', () => {
    setGeoScale(2.5);
    expect(getGeoScale()).toBe(2.5);
  });
});
