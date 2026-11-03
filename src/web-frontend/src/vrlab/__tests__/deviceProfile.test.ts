/**
 * 设备档判定单测（"按设备能力下发"的判定规则必须可预测、可解释）
 */
import { describe, expect, it } from 'vitest';
import { classifyDevice, pickTierUrl, type DeviceSignals } from '../deviceProfile';

const sig = (o: Partial<DeviceSignals>): DeviceSignals => ({
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130',
  cores: 8,
  memoryGB: 8,
  devicePixelRatio: 1,
  screenW: 1920,
  screenH: 1080,
  hasWebGPU: false,
  touch: false,
  ...o,
});

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const ANDROID_LOW = 'Mozilla/5.0 (Linux; Android 10; SM-A105F) AppleWebKit/537.36 Mobile Safari/537.36';

describe('deviceProfile · 设备档判定', () => {
  it('桌面 8 核以上 ⇒ desktop / 资产 100%', () => {
    const p = classifyDevice(sig({ cores: 12 }));
    expect(p.tier).toBe('desktop');
    expect(p.assetTier).toBe(100);
  });

  it('高端手机（≥6 核且 ≥3GB）⇒ mobileHigh / 100%', () => {
    const p = classifyDevice(sig({ userAgent: IPHONE, cores: 6, memoryGB: 4, touch: true, screenW: 390, devicePixelRatio: 3 }));
    expect(p.tier).toBe('mobileHigh');
    expect(p.assetTier).toBe(100);
  });

  it('中端手机（≥4 核）⇒ mobileMid / 50%', () => {
    const p = classifyDevice(sig({ userAgent: IPHONE, cores: 4, memoryGB: 3, touch: true, screenW: 390 }));
    expect(p.tier).toBe('mobileMid');
    expect(p.assetTier).toBe(50);
  });

  it('低端手机 ⇒ mobileLow / 25%', () => {
    const p = classifyDevice(sig({ userAgent: ANDROID_LOW, cores: 2, memoryGB: 2, touch: true, screenW: 360 }));
    expect(p.tier).toBe('mobileLow');
    expect(p.assetTier).toBe(25);
  });

  it('完全拿不到 UA ⇒ 保守回落到 mobileMid / 50%（不猜高端）', () => {
    const p = classifyDevice(sig({ userAgent: '', cores: 0, memoryGB: 0 }));
    expect(p.tier).toBe('mobileMid');
    expect(p.assetTier).toBe(50);
    expect(p.reasons.join('')).toContain('保守');
  });

  it('桌面但核数不明 ⇒ 保守 50%（不用 100% 冒险）', () => {
    const p = classifyDevice(sig({ cores: 0, memoryGB: 0 }));
    expect(p.assetTier).toBe(50);
  });

  it('低端设备应更保守：预取并发/常驻更小', () => {
    const low = classifyDevice(sig({ userAgent: ANDROID_LOW, cores: 2, memoryGB: 2, touch: true }));
    const high = classifyDevice(sig({ cores: 16 }));
    expect(Number(low.knobs.streamConcurrency)).toBeLessThan(Number(high.knobs.streamConcurrency));
    expect(Number(low.knobs.streamMaxResident)).toBeLessThan(Number(high.knobs.streamMaxResident));
  });
});

describe('deviceProfile · 强制档位（对照实验/手动锁档）', () => {
  it('devtier 强制 mobileLow ⇒ 资产 25% 且更保守', () => {
    const p = classifyDevice(sig({ cores: 16, memoryGB: 16 }), 'mobileLow');
    expect(p.tier).toBe('mobileLow');
    expect(p.assetTier).toBe(25);
    expect(p.reasons.join('')).toContain('强制');
    expect(Number(p.knobs.streamMaxResident)).toBeLessThanOrEqual(32);
  });

  it('强制 desktop ⇒ 资产 100%（忽略弱信号）', () => {
    const p = classifyDevice(sig({ userAgent: ANDROID_LOW, cores: 2 }), 'desktop');
    expect(p.tier).toBe('desktop');
    expect(p.assetTier).toBe(100);
  });
});

describe('deviceProfile · 选档', () => {
  const tiers = [
    { ratio: 100, url: '/a-d100.spz' },
    { ratio: 50, url: '/a-d50.spz' },
    { ratio: 25, url: '/a-d25.spz' },
  ];

  it('精确匹配优先', () => {
    expect(pickTierUrl(tiers, 50)?.ratio).toBe(50);
  });

  it('没有精确档 ⇒ 取不超过建议档的最接近者', () => {
    const only = [{ ratio: 100, url: 'x' }, { ratio: 25, url: 'y' }];
    expect(pickTierUrl(only, 50)?.ratio).toBe(25);
  });

  it('都不满足 ⇒ 取最轻档（宁可轻，不要卡）', () => {
    const heavier = [{ ratio: 100, url: 'x' }];
    expect(pickTierUrl(heavier, 25)?.ratio).toBe(100);
  });

  it('空列表 ⇒ null（调用方回退 model 参数）', () => {
    expect(pickTierUrl([], 100)).toBeNull();
  });
});

