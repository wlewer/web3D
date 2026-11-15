/**
 * 逐面板渲染方式（renderMode）优先级单测（2026-11-07，M3）
 * ============================================================================
 * 三层优先级必须钉死，否则"作者设了但没生效"这类静默问题会反复出现：
 *   面板级显式 surface/overlay  >  全局 panelMode  >  按 kind 的 auto 规则
 * 另有两条硬约束：
 *   · 贴片专属组件（image/video）**没有对应卡片类型** → 无论怎么配都只能 surface；
 *   · 面板级 'auto' 与"缺省"同义（交给全局/kind 规则），不是"什么都不渲染"。
 */
import { describe, expect, it } from 'vitest';
import { resolvePanelRenderMode } from './buildOverlaySpecs';

describe('resolvePanelRenderMode —— 三层优先级', () => {
  it('★ 面板级 overlay 压过全局 surface', () => {
    expect(resolvePanelRenderMode('table', 'surface', 'overlay')).toBe('overlay');
  });

  it('★ 面板级 surface 压过全局 overlay（要遮挡/要进截图的那块）', () => {
    expect(resolvePanelRenderMode('table', 'overlay', 'surface')).toBe('surface');
  });

  it('面板级 auto/缺省 → 跟随全局', () => {
    expect(resolvePanelRenderMode('table', 'overlay', 'auto')).toBe('overlay');
    expect(resolvePanelRenderMode('table', 'surface', undefined)).toBe('surface');
  });

  it('全局缺省必须是 surface（旧场景没有 overlay 键，改默认值就是全量视觉变更）', () => {
    expect(resolvePanelRenderMode('table', undefined, undefined)).toBe('surface');
  });

  it('★ 贴片专属组件（image/video）无论怎么配都只能 surface（没有对应卡片类型）', () => {
    expect(resolvePanelRenderMode('image', 'overlay', 'overlay')).toBe('surface');
    expect(resolvePanelRenderMode('video', 'overlay', 'overlay')).toBe('surface');
  });

  it('sign（展签）在全局显式 overlay 下浮起来；auto 下留在贴片', () => {
    expect(resolvePanelRenderMode('sign', 'overlay', undefined)).toBe('overlay');
    expect(resolvePanelRenderMode('sign', 'auto', undefined)).toBe('surface');
  });
});
