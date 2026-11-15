describe('Governor ladder: must cut gaussians first (not resolution)', () => {
  it('monotonic: cap and resident budget never increase as we degrade', () => {
    for (let i = 1; i < GOV_LEVELS.length; i += 1) {
      expect(GOV_LEVELS[i].tileLevelCap).toBeLessThanOrEqual(GOV_LEVELS[i - 1].tileLevelCap);
      expect(GOV_LEVELS[i].residentScale).toBeLessThanOrEqual(GOV_LEVELS[i - 1].residentScale);
      expect(GOV_LEVELS[i].sortMs).toBeGreaterThanOrEqual(GOV_LEVELS[i - 1].sortMs);
    }
  });

  it('L0 degrades nothing (otherwise full-quality is a lie)', () => {
    const l0 = GOV_LEVELS[0];
    expect(l0.tileLevelCap).toBe(100);
    expect(l0.residentScale).toBe(1);
    expect(l0.sortMs).toBe(0);
    expect(l0.pixelRatioScale).toBe(1);
  });

  it('heaviest level really cuts gaussians (cap <= 50, resident < 1)', () => {
    const last = GOV_LEVELS[GOV_LEVELS.length - 1];
    expect(last.tileLevelCap).toBeLessThanOrEqual(50);
    expect(last.residentScale).toBeLessThan(1);
  });
});
/**
 * VRLab · Governor 单测（Stage 3 的纯逻辑部分）
 * ---------------------------------------------------------------------------
 * 为什么必须锁：自动降档最怕"抖"——来回切换比不降更糟。所以滞回/冻结/恢复确认
 * 这几条规则必须逐条可验证，不能靠观察帧率"感觉稳"。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GOV_CONFIG,
  GOV_LEVELS,
  initialGovState,
  parseTargetFrameMs,
  stepGovernor,
  type GovState,
} from '../governor';

const cfg = { ...DEFAULT_GOV_CONFIG, targetFrameMs: 16.7 };
const MAX = GOV_LEVELS.length - 1;

function run(state: GovState, samples: Array<{ p90: number; at: number }>) {
  let s = state;
  let last: ReturnType<typeof stepGovernor>['action'] = 'none';
  for (const x of samples) {
    const r = stepGovernor(s, cfg, { p90Ms: x.p90 }, x.at);
    s = r.state;
    last = r.action;
  }
  return { state: s, lastAction: last };
}

describe('governor · 降档/恢复/冻结/熔断', () => {
  it('超目标 1.15 倍 → 降一级（p90 > 19.2ms）', () => {
    const r = stepGovernor(initialGovState(), cfg, { p90Ms: 25 }, 1000);
    expect(r.action).toBe('down');
    expect(r.state.level).toBe(1);
    expect(r.state.switches).toBe(1);
  });

  it('冻结窗内不连续切换（防抖）', () => {
    const first = stepGovernor(initialGovState(), cfg, { p90Ms: 30 }, 1000);
    const second = stepGovernor(first.state, cfg, { p90Ms: 30 }, 1100); // 100ms 后，仍在 300ms 冻结窗
    expect(second.action).toBe('none');
    expect(second.state.level).toBe(1);
    const third = stepGovernor(second.state, cfg, { p90Ms: 30 }, 1400); // 出冻结窗
    expect(third.action).toBe('down');
    expect(third.state.level).toBe(2);
  });

  it('熔断：p90 > 3×目标 → 直跳最低档并计数', () => {
    const r = stepGovernor(initialGovState(), cfg, { p90Ms: 60 }, 1000);
    expect(r.action).toBe('emergency');
    expect(r.state.level).toBe(MAX);
    expect(r.state.emergencies).toBe(1);
  });

  it('恢复：低于 0.8×目标需持续 1.5s 才升档', () => {
    const s: GovState = { ...initialGovState(), level: 2, lastChangeAt: 0 };
    const a = stepGovernor(s, cfg, { p90Ms: 10 }, 1000); // 开始计时
    expect(a.action).toBe('none');
    expect(a.state.recoverSince).toBe(1000);
    const b = stepGovernor(a.state, cfg, { p90Ms: 10 }, 2000); // 仅 1s，不够
    expect(b.action).toBe('none');
    const c = stepGovernor(b.state, cfg, { p90Ms: 10 }, 2600); // 累计 1.6s
    expect(c.action).toBe('up');
    expect(c.state.level).toBe(1);
  });

  it('恢复条件被打断即清零（不允许"攒够了就升"）', () => {
    const s: GovState = { ...initialGovState(), level: 2, lastChangeAt: 0 };
    const a = stepGovernor(s, cfg, { p90Ms: 10 }, 1000);
    const b = stepGovernor(a.state, cfg, { p90Ms: 18 }, 1200); // 回到中间区间
    expect(b.state.recoverSince).toBeNull();
    const c = stepGovernor(b.state, cfg, { p90Ms: 10 }, 1400);
    expect(c.state.recoverSince).toBe(1400); // 重新开始计时
  });

  it('无效采样（0 / NaN）不得触发任何切换', () => {
    for (const bad of [0, NaN, -1]) {
      const r = stepGovernor(initialGovState(), cfg, { p90Ms: bad }, 1000);
      expect(r.action).toBe('none');
      expect(r.state.level).toBe(0);
    }
  });

  it('已在最低档时不再继续降（不越界）', () => {
    const s: GovState = { ...initialGovState(), level: MAX, lastChangeAt: 0 };
    const r = stepGovernor(s, cfg, { p90Ms: 100 }, 2000);
    expect(['none', 'emergency']).toContain(r.action);
    expect(r.state.level).toBe(MAX);
  });

  it('档位表必须单调递减（越降越省）', () => {
    for (let i = 1; i < GOV_LEVELS.length; i += 1) {
      expect(GOV_LEVELS[i].pixelRatioScale).toBeLessThan(GOV_LEVELS[i - 1].pixelRatioScale);
      expect(GOV_LEVELS[i].sortMs).toBeGreaterThanOrEqual(GOV_LEVELS[i - 1].sortMs);
      expect(GOV_LEVELS[i].lodSplatScale).toBeLessThanOrEqual(GOV_LEVELS[i - 1].lodSplatScale);
    }
  });

  it('parseTargetFrameMs：fps 优先，其次 target，最后默认', () => {
    expect(parseTargetFrameMs('?fps=30')).toBeCloseTo(33.33, 1);
    expect(parseTargetFrameMs('?target=20')).toBe(20);
    expect(parseTargetFrameMs('')).toBe(DEFAULT_GOV_CONFIG.targetFrameMs);
    expect(parseTargetFrameMs('?fps=abc')).toBe(DEFAULT_GOV_CONFIG.targetFrameMs);
  });

  it('连续掉帧应一路降到最低档（多步串起来）', () => {
    const samples = [1000, 1400, 1800, 2200].map((at) => ({ p90: 25, at }));
    const { state } = run(initialGovState(), samples);
    expect(state.level).toBe(MAX);
    expect(state.switches).toBeGreaterThanOrEqual(1);
  });
});

