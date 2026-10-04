/**
 * sparkTeardownGuard 单测（2026-10-02）
 *
 * 为什么必须有这层测试：Spark 卸载期的两类 unhandled rejection
 * （`Worker terminate` / `No target`，源码 spark.module.js:8930 与 :14425）
 * 是**时敏感**的浏览器复现（必须让排序 worker 正好在途），单跑浏览器探针命中率不稳。
 * 守卫的判定逻辑是纯函数式的「三闸口」，这里用确定性的合成事件把它钉死，
 * 保证「窗口内 + 白名单 ⇒ 吞且留痕；窗口外 / 非白名单 ⇒ 绝不吞」这条红线不退化。
 *
 * 红线（对应 `sparkTeardownGuard.ts` 的三重闸口）：
 *  · **全新会话**（从没 dispose 过 Spark）出现同名错误 ⇒ **必须**放行（真实错误不能被掩盖）
 *  · **宽限期外**（距上次 dispose 已超 60s）出现同名错误 ⇒ **必须**放行
 *  · 宽限期内出现白名单错误 ⇒ 吞掉 + preventDefault + 计数留痕
 *  · 宽限期内出现**其他**错误 ⇒ **必须**放行
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ★ 必须在 import 之前打桩：守卫在模块首次调用时就会往 window 上装监听
const listeners: Record<string, Array<(e: unknown) => void>> = {};
/** 受控的 `performance.now()`（守卫唯一的时序依赖，用例里显式拨表） */
let clock = 1000;
beforeEach(() => {
  // ★ 必须 resetModules 让每个用例拿到**全新模块实例**：守卫的 installed/lastDisposeAt/stats
  //   都是模块级单例，不清就会「第二个用例找不到 handler」（2026-10-02 实测踩坑）
  vi.resetModules();
  clock = 1000;
  listeners['unhandledrejection'] = [];
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      (listeners[type] ||= []).push(fn);
    },
  });
  vi.stubGlobal('performance', { now: () => clock });
  vi.stubGlobal('setTimeout', globalThis.setTimeout);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

async function freshGuard() {
  // 用动态 import + 唯一 query 拿到全新模块实例（模块内 installed/armedUntil 是模块级状态）。
  // ★ query 必须非数字：纯数字 query 会被 vite:esbuild 当成 loader 值，报
  //   `Invalid loader value`（2026-10-02 实测踩坑）。
  const mod = await import("../showcase/engine/sparkTeardownGuard");
  return mod;
}

/** 合成一个最小可用的 PromiseRejectionEvent（只提供守卫会读的 reason / preventDefault） */
interface FakeRejection {
  reason?: unknown;
  defaultPrevented: boolean;
  preventDefault(): void;
}

function fire(msg?: string): FakeRejection {
  const ev: FakeRejection = {
    reason: msg === undefined ? undefined : new Error(msg),
    defaultPrevented: false,
    preventDefault() { ev.defaultPrevented = true; },
  };
  return ev;
}

function dispatch(ev: FakeRejection): FakeRejection {
  for (const fn of listeners['unhandledrejection'] || []) fn(ev);
  return ev;
}

describe('sparkTeardownGuard —— 卸载期 unhandled rejection 精准拦截', () => {
  it('宽限内 + 白名单 `Worker terminate` ⇒ 吞掉、留痕、计数 +1', async () => {
    const { armSparkTeardownGuard, readSparkTeardownStats } = await freshGuard();
    armSparkTeardownGuard(); // 默认 60s 宽限

    const ev = fire('Worker terminate');
    dispatch(ev);

    expect(ev.defaultPrevented).toBe(true);
    expect(readSparkTeardownStats().swallowed).toBe(1);
    expect(readSparkTeardownStats().lastMessage).toBe('Worker terminate');
    expect(console.warn).toHaveBeenCalled(); // 留痕，禁止静默吞
  });

  it('宽限内 + 白名单 `No target` ⇒ 吞掉', async () => {
    const { armSparkTeardownGuard } = await freshGuard();
    armSparkTeardownGuard();
    const ev = fire('No target');
    dispatch(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('★ 全新会话（从未 dispose 过 Spark）同名错误 ⇒ 放行，绝不吞（红线：不许掩盖真实错误）', async () => {
    const { readSparkTeardownStats } = await freshGuard();
    // 注意：本例**不调用** armSparkTeardownGuard，即 lastDisposeAt = -Infinity

    const ev = fire('Worker terminate');
    dispatch(ev);

    expect(ev.defaultPrevented).toBe(false);
    expect(readSparkTeardownStats().swallowed).toBe(0);
  });

  it('★ 宽限期自然到期后（>60s）同名错误 ⇒ 放行（红线：不许掩盖真实错误）', async () => {
    const { armSparkTeardownGuard } = await freshGuard();
    armSparkTeardownGuard(); // t=1000，宽限到 t=61000
    clock = 61_500; // 慢机/浏览器派发延迟后拨表

    const ev = fire('Worker terminate');
    dispatch(ev);

    expect(ev.defaultPrevented).toBe(false);
  });

  it('★ 宽限内但**非白名单**错误 ⇒ 放行（红线：只在卸载竞态下拦那几类）', async () => {
    const { armSparkTeardownGuard } = await freshGuard();
    armSparkTeardownGuard();

    const ev = fire('Some real bug in app code');
    dispatch(ev);

    expect(ev.defaultPrevented).toBe(false);
  });

  it('reason 为 undefined 的 rejection ⇒ 不放行（不做无差别吞）', async () => {
    const { armSparkTeardownGuard } = await freshGuard();
    armSparkTeardownGuard();

    const ev = fire(undefined);
    dispatch(ev);

    expect(ev.defaultPrevented).toBe(false);
  });

  it('disarm() 立即收归「非卸载期」⇒ 后续同名错误放行（关闸语义，防吞异常面扩大）', async () => {
    const { armSparkTeardownGuard } = await freshGuard();
    const disarm = armSparkTeardownGuard();
    dispatch(fire('No target')); // 宽限内 ⇒ 吞
    disarm();

    const ev = fire('No target'); // 已关闸 ⇒ 必须放行
    dispatch(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('多次 arm 只按「最近一次 dispose」算宽限（前一次的同名噪音不再被吞）', async () => {
    const { armSparkTeardownGuard, readSparkTeardownStats } = await freshGuard();
    armSparkTeardownGuard(); // t0 = 1000，宽限到 61000
    clock = 5_000;
    armSparkTeardownGuard(); // t1 = 5000，新宽限到 65000

    // 距 t1 = 0s ⇒ 吞
    expect(dispatch(fire('No target')).defaultPrevented).toBe(true);
    expect(readSparkTeardownStats().swallowed).toBe(1);

    // 距 t1 = 55s（新宽限内、旧宽限也在）⇒ 吞
    clock = 60_000;
    expect(dispatch(fire('Worker terminate')).defaultPrevented).toBe(true);
    expect(readSparkTeardownStats().swallowed).toBe(2);

    // 距 t1 = 61s（新宽限到期）⇒ 放行
    clock = 66_000;
    expect(dispatch(fire('Worker terminate')).defaultPrevented).toBe(false);
    expect(readSparkTeardownStats().swallowed).toBe(2);
  });
});
