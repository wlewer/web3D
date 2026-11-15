/**
 * 实例动效·自转（2026-09-24 P1）纯函数单测
 *
 * 覆盖两类风险：
 *  ① sanitizeSpin：脏数据（NaN/超域/非法轴）必须回退安全缺省，绝不产出会影响渲染的非法值；
 *  ② spinAngleDeg：延迟/相位/正反向语义 —— 这是双端（编辑器/展厅）唯一的时间-角度契约，
 *     算错的表现是"转速不对/延迟失效/方向反转"，肉眼难判，必须由测试钉死。
 */
import { describe, expect, it } from 'vitest';
import { sanitizeMotion, sanitizeSpin, particleProgressAt, spinAngleDeg, spinDurationMs } from './types';

describe('sanitizeSpin', () => {
  it('非对象输入返回 undefined（旧文档零负担）', () => {
    expect(sanitizeSpin(undefined)).toBeUndefined();
    expect(sanitizeSpin(null)).toBeUndefined();
    expect(sanitizeSpin('spin')).toBeUndefined();
  });

  it('缺省值：速度 30、轴 y、延迟 0、相位 0、常转、不循环、时长 0', () => {
    const s = sanitizeSpin({ enabled: true });
    expect(s).toEqual({
      enabled: true, speedDegPerSec: 30, axis: 'y', startDelayMs: 0, phaseDeg: 0,
      trigger: 'always', loop: false, durationMs: 0,
    });
  });

  it('超域速度被钳到 ±360，非法速度回退 30', () => {
    expect(sanitizeSpin({ enabled: true, speedDegPerSec: 9999 })?.speedDegPerSec).toBe(360);
    expect(sanitizeSpin({ enabled: true, speedDegPerSec: -9999 })?.speedDegPerSec).toBe(-360);
    expect(sanitizeSpin({ enabled: true, speedDegPerSec: Number.NaN })?.speedDegPerSec).toBe(30);
    expect(sanitizeSpin({ enabled: true, speedDegPerSec: 'fast' })?.speedDegPerSec).toBe(30);
  });

  it('非法轴回退 y；延迟钳 ≤60s', () => {
    expect(sanitizeSpin({ enabled: true, axis: 'w' as never })?.axis).toBe('y');
    expect(sanitizeSpin({ enabled: true, startDelayMs: 999999 })?.startDelayMs).toBe(60000);
    expect(sanitizeSpin({ enabled: true, startDelayMs: -5 })?.startDelayMs).toBe(0);
  });

  it('enabled 非 true 一律视为关闭（防字符串 "true" 误开）', () => {
    expect(sanitizeSpin({ enabled: 'true' })?.enabled).toBe(false);
    expect(sanitizeSpin({ enabled: 1 })?.enabled).toBe(false);
  });

  it('触发方式白名单：缺省 always（旧数据行为不变），只认 click', () => {
    expect(sanitizeSpin({ enabled: true })?.trigger).toBe('always');
    expect(sanitizeSpin({ enabled: true, trigger: 'click' })?.trigger).toBe('click');
    expect(sanitizeSpin({ enabled: true, trigger: 'hover' })?.trigger).toBe('always');
    expect(sanitizeSpin({ enabled: true, trigger: 1 })?.trigger).toBe('always');
  });

  it('循环默认关；时长域 [0, 60s]', () => {
    expect(sanitizeSpin({ enabled: true })?.loop).toBe(false);
    expect(sanitizeSpin({ enabled: true, loop: 'yes' })?.loop).toBe(false);
    expect(sanitizeSpin({ enabled: true, durationMs: 999999 })?.durationMs).toBe(60000);
    expect(sanitizeSpin({ enabled: true, durationMs: -1 })?.durationMs).toBe(0);
  });
});

describe('spinDurationMs（点击播放的单次时长）', () => {
  it('显式时长优先', () => {
    expect(spinDurationMs({ enabled: true, durationMs: 2500 })).toBe(2500);
  });

  it('缺省 = 恰好一整圈：30°/秒 → 12 秒；90°/秒 → 4 秒', () => {
    expect(spinDurationMs({ enabled: true, speedDegPerSec: 30 })).toBeCloseTo(12000, 6);
    expect(spinDurationMs({ enabled: true, speedDegPerSec: 90 })).toBeCloseTo(4000, 6);
  });

  it('负速度取绝对值（反着转也是一整圈）', () => {
    expect(spinDurationMs({ enabled: true, speedDegPerSec: -60 })).toBeCloseTo(6000, 6);
  });

  it('速度为 0 兜底 4s（避免除零 → Infinity）', () => {
    expect(spinDurationMs({ enabled: true, speedDegPerSec: 0 })).toBe(4000);
  });
});

describe('sanitizeMotion', () => {
  it('无 spin 配置返回 undefined（不产生空对象脏键）', () => {
    expect(sanitizeMotion({})).toBeUndefined();
    expect(sanitizeMotion({ spin: null })).toBeUndefined();
    expect(sanitizeMotion(undefined)).toBeUndefined();
  });

  it('有 spin 配置时原样保留结构', () => {
    const m = sanitizeMotion({ spin: { enabled: true, speedDegPerSec: 45 } });
    expect(m?.spin?.enabled).toBe(true);
    expect(m?.spin?.speedDegPerSec).toBe(45);
  });
});

describe('spinAngleDeg', () => {
  const on = { enabled: true, speedDegPerSec: 30, axis: 'y' as const, startDelayMs: 0, phaseDeg: 0 };

  it('未开启/未开始计时 → 0（保持文档基准角）', () => {
    expect(spinAngleDeg(undefined, 5000)).toBe(0);
    expect(spinAngleDeg({ ...on, enabled: false }, 5000)).toBe(0);
    expect(spinAngleDeg(on, 0)).toBe(0);
    expect(spinAngleDeg(on, -100)).toBe(0);
  });

  it('30°/秒：1 秒 = 30°，10 秒 = 300°（不取模，连续增长）', () => {
    expect(spinAngleDeg(on, 1000)).toBeCloseTo(30, 6);
    expect(spinAngleDeg(on, 10000)).toBeCloseTo(300, 6);
  });

  it('负速度 = 反向', () => {
    expect(spinAngleDeg({ ...on, speedDegPerSec: -30 }, 2000)).toBeCloseTo(-60, 6);
  });

  it('启动延迟：延迟内为 0，之后按 (已过时间 − 延迟) 计角', () => {
    const delayed = { ...on, startDelayMs: 2000 };
    expect(spinAngleDeg(delayed, 1500)).toBe(0);
    expect(spinAngleDeg(delayed, 2000)).toBe(0);
    expect(spinAngleDeg(delayed, 4000)).toBeCloseTo(60, 6);
  });

  it('相位偏移直接加到角度上（多实例错开起始角）', () => {
    expect(spinAngleDeg({ ...on, phaseDeg: 90 }, 1000)).toBeCloseTo(120, 6);
  });

  it('点击播放 + 不循环：播到时长即定格（终态回到相位角，不会停在半圈）', () => {
    const click = { ...on, trigger: 'click' as const, loop: false, speedDegPerSec: 90 };
    // 缺省时长 = 一整圈 = 4s（90°/秒）
    expect(spinAngleDeg(click, 2000)).toBeCloseTo(180, 6);
    expect(spinAngleDeg(click, 4000)).toBeCloseTo(360, 6);
    expect(spinAngleDeg(click, 99999)).toBeCloseTo(360, 6);      // 定格，不再增长
    expect(spinAngleDeg({ ...click, phaseDeg: 45 }, 99999)).toBeCloseTo(405, 6);
  });

  it('点击播放 + 循环：不钳制，持续增长', () => {
    const looped = { ...on, trigger: 'click' as const, loop: true, speedDegPerSec: 90 };
    expect(spinAngleDeg(looped, 99999)).toBeCloseTo(8999.91, 1);
  });

  it('常转模式不受时长钳制（loop/durationMs 对它无意义）', () => {
    const always = { ...on, trigger: 'always' as const, durationMs: 1000, speedDegPerSec: 90 };
    expect(spinAngleDeg(always, 5000)).toBeCloseTo(450, 6);
  });
});

describe('particleProgressAt（分解→整合曲线，三段非对称）', () => {
  it('端点：u=0 实体、u=1 归位；u 超界钳制', () => {
    expect(particleProgressAt(0)).toBe(0);
    expect(particleProgressAt(1)).toBe(0);
    expect(particleProgressAt(-0.5)).toBe(0);
    expect(particleProgressAt(1.5)).toBe(0);
  });

  it('分解段（0→0.42）ease-in-out：半程散开一半（过程看得见，不是瞬散）', () => {
    expect(particleProgressAt(0.21)).toBeCloseTo(0.5, 3);
    expect(particleProgressAt(0.42)).toBeCloseTo(1, 6);
  });

  it('悬停段（0.42→0.52）保持全散（读得清"分解完成"）', () => {
    expect(particleProgressAt(0.47)).toBe(1);
  });

  it('整合段（0.52→1）ease-in-out 归位：中点值 0.5', () => {
    expect(particleProgressAt(0.76)).toBeCloseTo(0.5, 3);
    expect(particleProgressAt(1)).toBe(0);
  });

  it('全程不超过 [0,1]（不会有"飞出再飞回过头"的过冲）', () => {
    for (let i = 0; i <= 100; i += 1) {
      const v = particleProgressAt(i / 100);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});
