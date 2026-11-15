/**
 * declutter.ts 单测 —— 避让档位（Mapbox/OL 语义的本地防线）
 * ============================================================================
 * 参考帧那种密度（一条辊道旁几十个牌 + 几张卡）一旦用户轨道旋转就会叠成一团，
 * "谁先占位 / 谁折叠 / 谁淡出 / 谁消失"必须是**确定且可测**的规则。
 * 这里钉的是规则本身，不是渲染效果。
 *
 * @date 2026-11-07
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_MAX_EXPANDED, DEFAULT_MAX_OCCUPANCY, declutter, type DeclutterBox } from './declutter';

const vp = { width: 1280, height: 720 };
const box = (over: Partial<DeclutterBox> = {}): DeclutterBox => ({
  id: over.id ?? 'a', x: 0, y: 0, w: 200, h: 100,
  priority: 50, distM: 10, allowOverlap: false, ignorePlacement: false,
  paddingPx: 8, collapsedHPx: 32, ...over,
});

describe('优先级与距离', () => {
  it('同位置冲突：priority 高者展开，低者折叠', () => {
    const r = declutter([box({ id: 'hi', priority: 90 }), box({ id: 'lo', priority: 10 })], vp);
    expect(r.get('hi')).toBe('expanded');
    expect(r.get('lo')).toBe('collapsed');
  });

  it('同优先级：离相机近的赢', () => {
    const r = declutter([box({ id: 'far', distM: 40 }), box({ id: 'near', distM: 3 })], vp);
    expect(r.get('near')).toBe('expanded');
    expect(r.get('far')).toBe('collapsed');
  });
});

describe('折叠与退让', () => {
  it('★ 折叠的语义是"降占用"，不是"躲开冲突"：同位置冲突也折叠（标题条仍在原处）', () => {
    const r = declutter([box({ id: 'a', priority: 90 }), box({ id: 'b', priority: 60 }), box({ id: 'c', priority: 10 })], vp);
    expect(r.get('a')).toBe('expanded');
    // 三条完全重叠：b、c 都折叠成标题条 —— 观感是"拥挤但都在场"，
    // 而不是原实现那样折叠判定永不触发、统统淡出（把参考帧的信息密度丢了）
    expect(r.get('b')).toBe('collapsed');
    expect(r.get('c')).toBe('collapsed');
  });

  it('不允许折叠（collapsedHPx=0，圆牌就是最小形态）的元素冲突后淡出', () => {
    const r = declutter([box({ id: 'a', priority: 90 }), box({ id: 'b', priority: 10, collapsedHPx: 0 })], vp);
    expect(r.get('b')).toBe('faded');
  });

  it('★ 完全重叠的 10 条卡：1 展开 + 9 折叠，一个都不消失（"拥挤但仍在场"，不是淡成一团）', () => {
    const many = Array.from({ length: 10 }, (_, i) => box({ id: `c${i}`, priority: 100 - i * 5 }));
    const r = declutter(many, vp, { maxExpanded: 10 });
    const v = [...r.values()];
    expect(v.filter((x) => x === 'expanded').length).toBe(1);
    expect(v.filter((x) => x === 'collapsed').length).toBe(9);
    expect(v.filter((x) => x === 'hidden' || x === 'faded').length).toBe(0);
  });
});

describe('Mapbox 语义开关', () => {
  it('ignorePlacement：自己不占位，也不因别人而藏（图例/必达告警用）', () => {
    const r = declutter([
      box({ id: 'crowd', priority: 90 }),
      box({ id: 'legend', priority: 1, ignorePlacement: true }),
    ], vp);
    expect(r.get('legend')).toBe('expanded');
  });

  it('allowOverlap：可以叠在别人身上，但仍要占位（后续元素得避开它）', () => {
    const r = declutter([
      box({ id: 'a', priority: 90, x: 0 }),
      box({ id: 'b', priority: 80, x: 50, allowOverlap: true }),
      box({ id: 'c', priority: 10, x: 50 }),
    ], vp);
    expect(r.get('b')).toBe('expanded');
    expect(r.get('c')).not.toBe('expanded');
  });

  it('paddingPx 决定"隔多远才算不冲突"（同样隔 210px，有 padding 判撞、无 padding 判开）', () => {
    const withPad = declutter([box({ id: 'a', x: 0 }), box({ id: 'b', x: 210, priority: 10, paddingPx: 8 })], vp);
    expect(withPad.get('b')).toBe('collapsed');                      // 202 < 208（a 外扩后）→ 判撞
    const noPad = declutter([box({ id: 'a', x: 0, paddingPx: 0 }), box({ id: 'b', x: 210, priority: 10, paddingPx: 0 })], vp);
    expect(noPad.get('b')).toBe('expanded');                         // 210 > 200 → 不撞
  });
});

describe('配额闸', () => {
  it('★ 数量上限：超过 maxExpanded 的直接 hidden（不是淡出——淡出仍占视觉）', () => {
    const many = Array.from({ length: DEFAULT_MAX_EXPANDED + 4 }, (_, i) =>
      box({ id: `c${i}`, x: i * 260, priority: 90 - i }),
    );
    const r = declutter(many, vp, { maxExpanded: DEFAULT_MAX_EXPANDED, maxOccupancy: 1 });
    const expanded = [...r.values()].filter((v) => v === 'expanded').length;
    expect(expanded).toBe(DEFAULT_MAX_EXPANDED);
    expect([...r.values()].filter((v) => v === 'hidden').length).toBe(4);
  });

  it('★ 面积闸：maxExpanded=6 但都是巨卡时，盖满 22% 视口就停止展开', () => {
    const big = Array.from({ length: 6 }, (_, i) => box({ id: `g${i}`, x: i * 420, w: 600, h: 400, priority: 90 - i }));
    const r = declutter(big, vp, { maxExpanded: 6 });
    const expanded = [...r.values()].filter((v) => v === 'expanded').length;
    expect(expanded).toBeLessThan(DEFAULT_MAX_EXPANDED);
    expect(expanded).toBeGreaterThan(0);
  });

  it('disabled=true 时全部展开（作者明确要"一个都别藏"）', () => {
    const r = declutter([box({ id: 'a' }), box({ id: 'b' })], vp, { disabled: true });
    expect([...r.values()]).toEqual(['expanded', 'expanded']);
  });

  it('空输入返回空表（不抛错）', () => {
    expect(declutter([], vp).size).toBe(0);
  });

  it('默认常量与后端/文档一致', () => {
    expect(DEFAULT_MAX_EXPANDED).toBe(6);
    expect(DEFAULT_MAX_OCCUPANCY).toBe(0.22);
  });
});
