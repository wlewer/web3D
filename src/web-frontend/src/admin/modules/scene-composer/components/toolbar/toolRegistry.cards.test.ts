/**
 * 落卡片工具注册契约（2026-11-07，M2 补齐后钉住）
 * ============================================================================
 * 为什么值得单测：工具是**注册表驱动**的（加一个工具 = 改 TOOL_IDS + 加定义 +
 * 画布分支）。历史上漏改任一处都不报错，症状是「工具条里有图标、点了没反应」
 * 或「热键按了没切换」。
 *
 * 这里钉三件事：
 *   ① `drop-card` 在 TOOL_IDS 里（否则热键/工具条都不认）；
 *   ② 定义里有 renderOptions（否则 8 种卡的子工具选择器**打不开**，
 *      正是 2026-09-21「子工具没有呢」的同款故障）；
 *   ③ 热键不与既有工具冲突（冲突会让先注册的那个永远按不出来）。
 */
import { describe, expect, it } from 'vitest';
import { TOOL_DEFINITIONS, TOOL_IDS, toolDefinitionOf } from './toolRegistry';

describe('drop-card 工具注册', () => {
  it('★ TOOL_IDS 含 drop-card', () => {
    expect(TOOL_IDS).toContain('drop-card');
  });

  it('★ 定义存在且带子工具选项渲染器（否则 8 种卡的选择器打不开）', () => {
    const def = toolDefinitionOf('drop-card');
    expect(def).toBeTruthy();
    expect(typeof def?.renderOptions).toBe('function');
    expect(def?.optionsOpenDefault).toBe(true);
    expect(def?.label).toContain('卡片');
  });

  it('热键 C 不与其它工具冲突', () => {
    const withC = TOOL_DEFINITIONS.filter((d) => (d.hotkey || '').toUpperCase() === 'C');
    expect(withC.map((d) => d.id)).toEqual(['drop-card']);
  });

  it('每个 TOOL_ID 都必须有定义（防"图标在、点了没反应"）', () => {
    for (const id of TOOL_IDS) {
      expect(toolDefinitionOf(id), `缺定义：${id}`).toBeTruthy();
    }
  });
});
