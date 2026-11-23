/**
 * 触发半径的显示口径单元测试（本轮审计 §2g 第 14 项，任务 #36）
 *
 * 缺陷本体：运行层对没配 cardNearM 的卡片直接跳过（worldPanelManager.js:104-105，
 * 注释"没配触发半径就不该凭空出现"），而卡片标签写的是
 * `触发 ${nearM ?? 3}–${farM ?? 10} m`（cardType.tsx:146）——
 * 显示层自己编了一份默认值冒充配置。于是 import/预设来的卡片明明永远不会出现，
 * 标签却告诉运营"触发 3–10 m"。
 *
 * 所以 label 只有一个职责：**说实话**。三种组合各自断言，期望值全部现算，不抄常数。
 */
import { describe, it, expect } from 'vitest';
import { triggerLabel } from './cardType';

describe('cardType · triggerLabel（显示口径必须与运行口径一致）', () => {
  it('两个半径都配了 → 写成区间', () => {
    const near = 4.5;
    const far = 12;
    expect(triggerLabel({ nearM: near, farM: far }, true)).toBe(`触发 ${near}–${far} m`);
  });

  it('没配近触发 → 不许编一个 3 出来，要写"不会自动出现"（这正是运行层跳过的条件）', () => {
    const zh = triggerLabel({ nearM: undefined, farM: 10 }, true);
    expect(zh).not.toMatch(/3\s*–/);
    expect(zh).toContain('不会自动出现');
    const en = triggerLabel({ nearM: null, farM: null }, false);
    expect(en.toLowerCase()).toContain("won't appear");
  });

  it('配了近触发、没配远触发 → 只说"从几米起"，不许编上界 10', () => {
    const zh = triggerLabel({ nearM: 6, farM: undefined }, true);
    expect(zh).toContain('6');
    expect(zh).not.toMatch(/–\s*10\s*m/);
    expect(zh).not.toContain('–');
  });

  it('非数字（脏数据 import 进来）也不许静默显示成默认区间', () => {
    expect(triggerLabel({ nearM: 'abc' as any, farM: 10 }, true)).toContain('不会自动出现');
  });
});
