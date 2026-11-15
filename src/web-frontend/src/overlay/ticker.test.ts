// @vitest-environment jsdom
/**
 * ticker 单测 —— jsdom + 手工 stub 的 rAF/时钟（桩驱动，推进多少帧就是多少，绝不依赖假定时器
 * 对 rAF 的实现细节），锁死审查项 #2 的四条行为契约：
 *   (a) 零订阅者时循环不存在；
 *   (b) 每订阅者调用频率不超过 maxFps；
 *   (c) 最后一个订阅者退出后循环真停（卸载即取消）；
 *   (d) 单个订阅者抛错不带走全页唯一的循环，且有 warn。
 * 另补两条实现纪律的回归：不续订的订阅者自动停摆（markDirty 可再唤醒）、
 * document.hidden 期间不跑回调且恢复后续跑。
 *
 * @date 2026-11-07
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type TickerModule = typeof import('./ticker');

/** rAF 桩：注册表驱动的「手动 vsync」，pump() 一帧 = 时钟 +16ms 并跑一帧回调 */
let frameCbs = new Map<number, (t: number) => void>();
let frameId = 1;
let fakeNow = 0;

function pump(frames = 1): void {
  for (let i = 0; i < frames; i += 1) {
    fakeNow += 16;
    const due = [...frameCbs.values()];
    frameCbs.clear();
    due.forEach((cb) => cb(fakeNow));
  }
}

async function freshTicker(): Promise<TickerModule> {
  vi.resetModules();
  return await import('./ticker');
}

beforeEach(() => {
  vi.restoreAllMocks();
  frameCbs = new Map();
  frameId = 1;
  fakeNow = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => {
    const id = frameId += 1;
    frameCbs.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frameCbs.delete(id); });
  Object.defineProperty(window.performance, 'now', { configurable: true, value: () => fakeNow });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (document as unknown as { hidden?: boolean }).hidden;
});

describe('overlay ticker', () => {
  it('(a) 零订阅者时没有共享循环', async () => {
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame');
    const t = await freshTicker();
    expect(t.activeTickerCount()).toBe(0);
    expect(rafSpy).not.toHaveBeenCalled();
    expect((window as unknown as { __overlayTickers?: unknown }).__overlayTickers).toBeUndefined();
  });

  it('(b) 调用频率不超过 maxFps（缺省 30）', async () => {
    const t = await freshTicker();
    let calls = 0;
    const h = t.subscribe((self) => { calls += 1; self.markDirty(); });
    pump(60);   // 60 帧 × 16ms = 960ms
    h.stop();
    // 16ms 网格 + 33.3ms 节律 → 每 3 帧跑 2 次≈20/s；「上限 ≤30/s」必须成立，且确实在跑
    expect(calls).toBeGreaterThan(5);
    expect(calls).toBeLessThanOrEqual(31);
  });

  it('(c) 最后一个订阅者退出后循环停下', async () => {
    const t = await freshTicker();
    let callsA = 0;
    let callsB = 0;
    const a = t.subscribe((self) => { callsA += 1; self.markDirty(); });
    const b = t.subscribe((self) => { callsB += 1; self.markDirty(); });
    expect(t.activeTickerCount()).toBe(1);
    pump(20);
    expect(callsA).toBeGreaterThan(0);
    const seenB = callsB;
    a.stop();
    pump(20);
    expect(t.activeTickerCount()).toBe(1);   // 还剩一个订阅者：循环继续
    expect(callsB).toBeGreaterThan(seenB);
    b.stop();
    expect(t.activeTickerCount()).toBe(0);   // 最后一个离开：循环必须散掉
    const seenA = callsA;
    const seenB2 = callsB;
    pump(60);
    expect(callsA).toBe(seenA);              // 退订后一次都不再被调
    expect(callsB).toBe(seenB2);
    expect(frameCbs.size).toBe(0);           // 没有残留的 rAF 链
  });

  it('(d) 抛错的订阅者不杀掉循环，且打 warn', async () => {
    const t = await freshTicker();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { /* 吞掉噪音，断言在末尾 */ });
    let healthy = 0;
    const bad = t.subscribe((self) => {
      self.markDirty();       // 故意每次续订 → 每轮都抛
      throw new Error('boom');
    });
    const good = t.subscribe((self) => { healthy += 1; self.markDirty(); });
    pump(30);
    expect(healthy).toBeGreaterThan(1);            // 抛错者存在时，健康订阅者照常按节律跑
    expect(warn).toHaveBeenCalled();               // 崩溃必须被明确记录
    expect(t.activeTickerCount()).toBe(1);
    bad.stop();
    good.stop();
  });

  it('不续订即停摆；markDirty 可从停摆唤醒；__overlayTickers 如实发布', async () => {
    const t = await freshTicker();
    let calls = 0;
    const h = t.subscribe(() => { calls += 1; });   // 首帧跑一次，不 markDirty → 自动停摆
    pump(30);
    expect(calls).toBe(1);
    expect(t.activeTickerCount()).toBe(0);
    const w = window as unknown as { __overlayTickers: { loops: number; subscribers: number } };
    expect(w.__overlayTickers.subscribers).toBe(1); // 订阅还在（只是不脏）
    h.markDirty();
    pump(5);
    expect(calls).toBe(2);
    h.stop();
    expect(w.__overlayTickers).toMatchObject({ loops: 0, subscribers: 0 });
  });

  it('document.hidden 期间不跑回调，恢复后续跑且不丢脏标记', async () => {
    const t = await freshTicker();
    let calls = 0;
    const h = t.subscribe((self) => { calls += 1; self.markDirty(); });
    pump(5);
    // jsdom 的 document.hidden 在原型上，用实例上的可配置 getter 覆盖（用完即删）
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    const before = calls;
    pump(30);
    expect(calls).toBe(before);                     // 后台：一帧都不跑
    delete (document as unknown as { hidden?: boolean }).hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    pump(20);
    expect(calls).toBeGreaterThan(before);          // 回前台：按原节奏续
    h.stop();
  });
});
