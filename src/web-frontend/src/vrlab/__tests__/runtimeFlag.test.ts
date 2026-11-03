/**
 * 生产闸门单测（Stage 1 的"默认关"铁律）
 * ---------------------------------------------------------------------------
 * 为什么必须锁：`runtimeFlag` 是产品链路的唯一开关。它一旦默认打开，
 * 所有线上页面的画质/排序时序都会被悄悄改掉——这是本方案里风险最高的一行代码。
 * 浏览器环境下 `window.location.search` 由参数注入；这里用 jsdom 之外的 node 环境，
 * 通过显式传参走纯逻辑路径。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { resolveVrRuntime, sparkVrOptions, budgetForTier } from '../runtimeFlag';

const g = globalThis as unknown as { window?: unknown };

beforeEach(() => {
  // 提供最小 window（resolveVrRuntime 会读 window.__wbVr）
  g.window = { location: { search: '' } };
});
afterEach(() => {
  delete g.window;
});

describe('runtimeFlag · 默认关 / 显式开 / 显式熔断', () => {
  it('不带参数 ⇒ null（零行为变化）', () => {
    expect(resolveVrRuntime('')).toBeNull();
    expect(resolveVrRuntime('?model=/models/x.spz')).toBeNull();
  });

  it('?vr=0 ⇒ null（显式熔断压过一切）', () => {
    (g.window as { __wbVr?: number }).__wbVr = 1; // 即使控制台开了也要被 URL 压过
    expect(resolveVrRuntime('?vr=0')).toBeNull();
    expect(resolveVrRuntime('?vr=false')).toBeNull();
  });

  it('?vr=1 ⇒ 返回预设预算且 enableLod 跟随 ?lod', () => {
    const a = resolveVrRuntime('?vr=1');
    expect(a).not.toBeNull();
    expect(a!.enableLod).toBe(false); // 默认不建 LoD 树（实测 LoD 降质）
    expect(a!.budget.lodSplatCount).toBeGreaterThan(0);

    const b = resolveVrRuntime('?vr=1&lod=1');
    expect(b!.enableLod).toBe(true);
  });

  it('控制台 window.__wbVr=1 也能开（真机排查路径）', () => {
    (g.window as { __wbVr?: number }).__wbVr = 1;
    const r = resolveVrRuntime('');
    expect(r).not.toBeNull();
    expect(r!.source).toBe('window');
  });

  it('sparkVrOptions 只在启用时产出参数，且与预算逐字段一致', () => {
    expect(sparkVrOptions(null)).toEqual({});
    const budget = budgetForTier('medium');
    const opts = sparkVrOptions({ budget, enableLod: true });
    expect(opts.lodSplatCount).toBe(budget.lodSplatCount);
    expect(opts.lodSplatScale).toBe(budget.lodSplatScale);
    expect(opts.lodRenderScale).toBe(budget.lodRenderScale);
    expect(opts.minSortIntervalMs).toBe(budget.minSortIntervalMs);
    expect(opts.coneFov0).toBe(budget.coneFov0);
  });

  it('未开 LoD 时不得把 lodSplatCount 塞进 Spark（否则会误以为预算生效）', () => {
    const opts = sparkVrOptions({ budget: budgetForTier('low'), enableLod: false });
    expect('lodSplatCount' in opts).toBe(false);
    expect(opts.enableLod).toBe(false);
  });
});
