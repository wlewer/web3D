/**
 * 后台配置（nav_menu.config）闭环测试
 * ---------------------------------------------------------------------------
 * 需求原文："入口必须后台可配，不写死"。
 * 这一类 bug 的典型形态是：**解析器支持某个键，但忘了接**（写了配置也不生效），
 * 单元测试看不出，只有"逐个键回填再读出来"才能锁住 —— 本文件就是干这个。
 *
 * 覆盖两件事：
 *   ① `knobs.ts` 的**每一个**旋钮：后台 snake_case 键生效 + URL 优先
 *   ② `deviceBudget.parseVrLabConfig` 的开关：cam_mode / occlusion_mode / tier_auto / tiers / tier_bands / pose / fov
 */
import { describe, expect, it } from 'vitest';
import { KNOB_DEFAULTS, KNOB_DOCS, parseKnobs, type VrKnobs } from '../knobs';
import { parseVrLabConfig } from '../deviceBudget';

describe('后台配置 · 每个旋钮的 server 键都必须生效', () => {
  const keys = Object.keys(KNOB_DOCS) as Array<keyof VrKnobs>;

  it(`旋钮数量 > 0（当前 ${keys.length} 个）`, () => {
    expect(keys.length).toBeGreaterThan(10);
  });

  it('每个旋钮：后台键回填 → 读出来等于该值（范围内）', () => {
    for (const k of keys) {
      const doc = KNOB_DOCS[k];
      // 取范围中间值，避免被夹紧影响判断
      const mid = Number((doc.min + (doc.max - doc.min) / 2).toFixed(4));
      const got = parseKnobs('', { [doc.server]: mid })[k];
      expect(
        Math.abs(Number(got) - mid) <= Math.max(1e-6, Math.abs(mid) * 1e-6),
        `${k}（server=${doc.server}）回填 ${mid} 读回 ${got}`,
      ).toBe(true);
    }
  });

  it('每个旋钮：URL 优先于后台', () => {
    for (const k of keys) {
      const doc = KNOB_DOCS[k];
      const urlVal = doc.min + (doc.max - doc.min) * 0.25;
      const serverVal = doc.min + (doc.max - doc.min) * 0.75;
      const got = Number(parseKnobs(`?${doc.url}=${urlVal}`, { [doc.server]: serverVal })[k]);
      expect(Math.abs(got - urlVal) <= Math.max(1e-3, Math.abs(urlVal) * 1e-3), `${k} 未按 URL 优先`).toBe(true);
    }
  });

  it('无 URL 无后台 ⇒ 默认值', () => {
    const k = parseKnobs('');
    for (const key of keys) expect(k[key]).toBe(KNOB_DEFAULTS[key]);
  });

  it('后台给了非法值 ⇒ 回落默认（不产生 NaN）', () => {
    const k = parseKnobs('', { stream_init: 'abc', stream_max_resident_mb: 'x' });
    expect(k.streamInit).toBe(KNOB_DEFAULTS.streamInit);
    expect(k.streamMaxResidentMB).toBe(KNOB_DEFAULTS.streamMaxResidentMB);
  });
});

describe('后台配置 · 实验台开关（此前只能 URL 配）', () => {
  it('cam_mode：后台可配相机模式，URL 优先', () => {
    expect(parseVrLabConfig('', { cam_mode: 'fly' }).cam).toBe('fly');
    expect(parseVrLabConfig('', { cam_mode: 'walk' }).cam).toBe('walk');
    expect(parseVrLabConfig('?cam=orbit', { cam_mode: 'fly' }).cam).toBe('orbit');
    expect(parseVrLabConfig('', { cam_mode: 'nonsense' }).cam).toBe('orbit');
  });

  it('occlusion_mode：后台可配遮挡判定方式', () => {
    expect(parseVrLabConfig('', { occlusion_mode: 'ray' }).occMode).toBe('ray');
    expect(parseVrLabConfig('', { occlusion_mode: 'hiz' }).occMode).toBe('hiz');
    expect(parseVrLabConfig('?occm=ray', { occlusion_mode: 'hiz' }).occMode).toBe('ray');
  });

  it('tier_auto：后台可开"按设备只下发一档"', () => {
    expect(parseVrLabConfig('', { tier_auto: true }).tierAuto).toBe(true);
    expect(parseVrLabConfig('', { tier_auto: '1' }).tierAuto).toBe(true);
    expect(parseVrLabConfig('?tier=auto').tierAuto).toBe(true);
    expect(parseVrLabConfig('', {}).tierAuto).toBe(false);
  });

  it('tiers：后台可给数组或逗号串', () => {
    expect(parseVrLabConfig('', { tiers: ['/a.spz', '/b.spz'] }).tiers).toEqual(['/a.spz', '/b.spz']);
    expect(parseVrLabConfig('', { tiers: '/a.spz, /b.spz ,' }).tiers).toEqual(['/a.spz', '/b.spz']);
    expect(parseVrLabConfig('?tiers=/x.spz', { tiers_urls: '/y.spz' }).tiers).toEqual(['/x.spz']);
  });

  it('tier_bands：后台可配距离分档阈值', () => {
    expect(parseVrLabConfig('', { tier_bands: '1,2.5,5' }).tierBands).toEqual([1, 2.5, 5]);
    expect(parseVrLabConfig('?tierBands=3', { tier_bands: '1,2' }).tierBands).toEqual([3]);
  });

  it('pose / fov：后台可写"最佳机位"，URL 优先', () => {
    const p = parseVrLabConfig('', { pose: '1,2,3,0,1,0', fov: 75 });
    expect(p.pose).toEqual({ position: [1, 2, 3], target: [0, 1, 0] });
    expect(p.fov).toBe(75);
    const over = parseVrLabConfig('?pose=9,9,9,0,0,0&fov=50', { pose: '1,2,3,0,1,0', fov: 75 });
    expect(over.pose?.position).toEqual([9, 9, 9]);
    expect(over.fov).toBe(50);
  });
});
