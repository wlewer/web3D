/**
 * GlobalModelCache 单测（2026-10-25）
 *
 * 背景：用户主诉「每次进场景编辑器都重新渲染画布等待」。根因之一是本缓存的
 * 生命周期被组件卸载掐断（卸载即 dispose + delete）。修复包含三件事，本文件逐条锁死：
 *   A. 真 LRU：`get()` 必须刷新热度（原实现是 FIFO，常驻底模会被反复误淘汰）
 *   B. 双预算：条数上限 + 总点数上限，防止显存/内存被大底模吃穿
 *   C. hasValue()：按**对象引用**判定归属，供卸载时判断「这个对象能不能 dispose」
 *   D. isCachedModelAlive()：死对象不得上屏（否则黑屏），但结构不透明时必须放行
 *
 * ★ 阴性对照要求：每条判据都要能「改回旧写法就变红」，注释里已逐条标注。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { globalModelCache, isCachedModelAlive } from './GlobalModelCache';

/** 造一个最小可用替身：只要 numSplats 与 dispose 钩子（真实 SplatMesh 的核心契约） */
function fakeSplat(numSplats: number) {
  return {
    numSplats,
    disposed: false,
    dispose() { this.disposed = true; },
  } as any;
}

describe('GlobalModelCache — 真 LRU / 双预算 / hasValue', () => {
  beforeEach(() => {
    globalModelCache.clear();
  });

  it('C. hasValue 按对象引用判定，clone 不算命中', () => {
    const m = fakeSplat(1000);
    globalModelCache.set('a.sog', m);
    expect(globalModelCache.hasValue(m)).toBe(true);
    // 阴性对照：结构相同但**不是同一个对象**（如 deriveModelFromCache 的 clone）必须判 false，
    // 否则卸载时会误判「上屏的 clone 就是缓存原件」而跳过释放，导致 GPU 资源泄漏。
    expect(globalModelCache.hasValue(fakeSplat(1000))).toBe(false);
    expect(globalModelCache.hasValue(null)).toBe(false);
    expect(globalModelCache.hasValue(undefined)).toBe(false);
  });

  it('A. get() 刷新热度：被读过的老条目不会被接下来的插入淘汰（真 LRU 而非 FIFO）', () => {
    const ms = Array.from({ length: 8 }, () => fakeSplat(1000));
    ms.forEach((m, i) => globalModelCache.set(`m${i}.sog`, m));
    expect(globalModelCache.size).toBe(8);

    // 读一次最老的那条（m0），把它变成「最近使用」
    expect(globalModelCache.get('m0.sog')).toBe(ms[0]);

    // 再插一条 ⇒ 触发淘汰
    globalModelCache.set('new.sog', fakeSplat(1000));

    // 阴性对照：若 get() 不刷新热度（旧 FIFO 写法），被淘汰的会是 m0 ⇒ 下面第一条断言变红。
    expect(globalModelCache.get('m0.sog')).toBe(ms[0]);      // 读过 ⇒ 存活
    expect(ms[0].disposed).toBe(false);
    expect(globalModelCache.get('m1.sog')).toBeUndefined();  // 最久未用 ⇒ 被淘汰
    expect(ms[1].disposed).toBe(true);                        // 淘汰必须真的释放
  });

  it('B. 条数上限：超过上限时淘汰最久未用者', () => {
    const ms = Array.from({ length: 10 }, () => fakeSplat(1000));
    ms.forEach((m, i) => globalModelCache.set(`m${i}.sog`, m));
    expect(globalModelCache.size).toBeLessThanOrEqual(8);
    // 先插的先走
    expect(ms[0].disposed).toBe(true);
    expect(ms[1].disposed).toBe(true);
    // 最后两条必须还在
    expect(globalModelCache.get('m8.sog')).toBe(ms[8]);
    expect(globalModelCache.get('m9.sog')).toBe(ms[9]);
  });

  it('B. 总点数预算：少量超大底模也会被淘汰（条数远未达上限时预算先生效）', () => {
    // 每个 1000 万点，预算 2400 万 ⇒ 最多容 2 条
    const a = fakeSplat(10_000_000);
    const b = fakeSplat(10_000_000);
    const c = fakeSplat(10_000_000);
    globalModelCache.set('a.sog', a);
    globalModelCache.set('b.sog', b);
    globalModelCache.set('c.sog', c);

    expect(globalModelCache.size).toBe(2);
    expect(a.disposed).toBe(true);            // 最久未用的超大件先走
    expect(globalModelCache.get('b.sog')).toBe(b);
    expect(globalModelCache.get('c.sog')).toBe(c);
  });

  it('clear() 释放全部条目', () => {
    const ms = Array.from({ length: 3 }, () => fakeSplat(1000));
    ms.forEach((m, i) => globalModelCache.set(`m${i}.sog`, m));
    globalModelCache.clear();
    expect(globalModelCache.size).toBe(0);
    expect(ms.every(m => m.disposed)).toBe(true);
  });
});

describe('isCachedModelAlive — 死对象不得上屏', () => {
  it('null / undefined → false', () => {
    expect(isCachedModelAlive(null)).toBe(false);
    expect(isCachedModelAlive(undefined)).toBe(false);
  });

  it('已 dispose（disposed / isDisposed 标记）→ false', () => {
    expect(isCachedModelAlive({ numSplats: 100, disposed: true })).toBe(false);
    expect(isCachedModelAlive({ numSplats: 100, isDisposed: true })).toBe(false);
  });

  it('点数为 0 或负 → false', () => {
    expect(isCachedModelAlive({ numSplats: 0 })).toBe(false);
    expect(isCachedModelAlive({ numSplats: -1 })).toBe(false);
  });

  it('底层纹理 CPU 数据被清空 → false', () => {
    expect(isCachedModelAlive({ numSplats: 100, packedSplats: { texture: { image: { data: new Uint8Array(0) } } } })).toBe(false);
    expect(isCachedModelAlive({ numSplats: 100, packedSplats: { texture: { source: { data: [] } } } })).toBe(false);
  });

  it('健康模型 → true', () => {
    expect(isCachedModelAlive({ numSplats: 1_000_000 })).toBe(true);
    expect(isCachedModelAlive({ packedSplats: { numSplats: 500, texture: { image: { data: new Uint8Array(64) } } } })).toBe(true);
  });

  it('★ 结构不透明 → 放行（宁可多一次冷加载，也不能把正常底模误判成失效）', () => {
    // 阴性对照：若这里改成 false，则换个 Spark 版本（字段改名）就会全场退化成冷加载，
    // 「缓存修复」直接失效 —— 这正是本条要锁死的行为。
    expect(isCachedModelAlive({})).toBe(true);
    expect(isCachedModelAlive({ whatever: 1 })).toBe(true);
  });
});
