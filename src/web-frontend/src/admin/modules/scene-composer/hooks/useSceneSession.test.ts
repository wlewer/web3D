// @vitest-environment jsdom
/**
 * useSceneSession 会话存续测试 —— 把「画板切换不丢数据、不乱序」这条地基钉死。
 *
 * 覆盖（对应 §14.4 R1 / §14.3）：
 *   1. **切换乱序守卫（R1）**：连点画板 A→B 时，A 的慢响应后到**不得覆盖** B；
 *   2. **切换前必 flush**：防抖窗口内的编辑不会因切换而丢失；
 *   3. 切换失败（场景不存在）时给出可读 notice，且不污染当前文档。
 *
 * @date 2026-09-13
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSceneSession, type SceneSessionDeps } from './useSceneSession';
import type { SceneDocument } from '../types';

/** 可控的场景文档工厂（只填会话层关心的字段） */
function mkDoc(id: string, version = 1): SceneDocument {
  return {
    id,
    name: `画板 ${id}`,
    status: 'draft',
    version,
    room: null,
    instances: [],
    cruise: { enabled: false, intervalMs: 4000 },
  } as unknown as SceneDocument;
}

/**
 * ★ 必须用 vi.hoisted：vi.mock 的工厂会被提升到 import 之前执行，
 *   工厂内直接引用外部 const 会触发 TDZ（表现为 mock 静默失效 → 真 axios 请求挂起 → 测试超时）。
 */
const mocks = vi.hoisted(() => ({
  listScenes: vi.fn(async (..._a: unknown[]) => [] as { id: string }[]),
  fetchScene: vi.fn(async (..._a: unknown[]) => null as SceneDocument | null),
  createScene: vi.fn(async (..._a: unknown[]) => null as SceneDocument | null),
}));

vi.mock('../api', () => ({
  sceneApi: {
    listScenes: mocks.listScenes,
    fetchScene: mocks.fetchScene,
    createScene: mocks.createScene,
    deleteScene: vi.fn(async () => true),
    publishScene: vi.fn(async () => ({ ok: true })),
  },
  loadLocalDoc: () => null,
}));

/** 构造会话依赖（记录 hydrate 调用） */
function makeDeps(sceneId: string | null = null) {
  const hydrate = vi.fn();
  // ★ S2-1：flush 契约升级为返回落地结果（默认按"已落库"成功）
  const flush = vi.fn(async () => ({ ok: true, state: 'saved' as const, message: null }));
  const deps: SceneSessionDeps = {
    sceneId,
    hydrate,
    flush,
    setVersion: vi.fn(),
    markClean: vi.fn(),
    patchDoc: vi.fn(),
    skipNext: vi.fn(),
  };
  return { deps, hydrate, flush };
}

/** 等待 bootstrap 首屏流程结束（listScenes→createScene→hydrate 空文档）后清账 */
async function settleBootstrap(hydrate: ReturnType<typeof vi.fn>) {
  for (let i = 0; i < 100 && hydrate.mock.calls.length === 0; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  expect(hydrate).toHaveBeenCalled();
  hydrate.mockClear();
}

beforeEach(() => {
  mocks.listScenes.mockReset().mockResolvedValue([]);
  mocks.fetchScene.mockReset().mockResolvedValue(null);
  mocks.createScene.mockReset().mockResolvedValue(null);
});

describe('useSceneSession · 画板切换（§14.3/§14.4）', () => {
  it('R1 乱序守卫：A 的慢响应后到，不得覆盖已载入的 B', async () => {
    /** 挂起请求的 resolve 队列（key = 场景 id） */
    const pending = new Map<string, (() => void)[]>();
    mocks.fetchScene.mockImplementation(
      (id: unknown) =>
        new Promise((resolve) => {
          const key = String(id);
          const list = pending.get(key) ?? [];
          list.push(() => resolve(mkDoc(key)));
          pending.set(key, list);
        }),
    );

    const { deps, hydrate } = makeDeps();
    const { result } = renderHook(() => useSceneSession(deps));
    await settleBootstrap(hydrate);

    // 连点：同一 act 内发起 A（慢）与 B（快）。
    // ★ 必须 `await act(async …)` + 让出微任务，否则 flush→fetch 尚未执行，resolve 句柄为空。
    let pA!: Promise<boolean>;
    let pB!: Promise<boolean>;
    await act(async () => {
      pA = result.current.switchScene('A');
      pB = result.current.switchScene('B');
      await Promise.resolve();
    });

    // B 先返回 → 正常载入
    await act(async () => {
      pending.get('B')?.shift()?.();
      await pB;
    });
    expect(hydrate).toHaveBeenCalledTimes(1);
    expect((hydrate.mock.calls[0][0] as SceneDocument).id).toBe('B');

    // A 后返回（乱序守卫下 A 可能压根未发出请求）→ 结果必须被丢弃
    await act(async () => {
      pending.get('A')?.forEach((r) => r());
      await pA;
    });
    expect(hydrate).toHaveBeenCalledTimes(1);
    expect((hydrate.mock.calls[0][0] as SceneDocument).id).toBe('B');
  });

  it('切换画板前必先 flush（防抖窗口内的编辑不丢）', async () => {
    const order: string[] = [];
    mocks.fetchScene.mockImplementation(async (id: unknown) => {
      const key = String(id);
      order.push(`fetch:${key}`);
      return mkDoc(key);
    });
    const { deps, hydrate, flush } = makeDeps();
    flush.mockImplementation(async () => {
      order.push('flush');
      return { ok: true, state: 'saved' as const, message: null };
    });

    const { result } = renderHook(() => useSceneSession(deps));
    await settleBootstrap(hydrate);

    await act(async () => {
      await result.current.switchScene('A');
    });

    expect(order).toEqual(['flush', 'fetch:A']);
    expect(hydrate).toHaveBeenCalledTimes(1);
    expect((hydrate.mock.calls[0][0] as SceneDocument).id).toBe('A');
  });

  it('切到不存在的画板：给出 notice，且不 hydrate 任何文档（返回 false 供上层回滚）', async () => {
    mocks.fetchScene.mockResolvedValue(null);
    const { deps, hydrate } = makeDeps();
    const { result } = renderHook(() => useSceneSession(deps));
    await settleBootstrap(hydrate);

    let ok = true;
    await act(async () => {
      ok = await result.current.switchScene('ghost');
    });

    expect(ok).toBe(false);
    expect(hydrate).toHaveBeenCalledTimes(0);
    expect(result.current.notice).toContain('场景不存在');
  });

  it('删除激活画板：按 preferNext 载入邻居（避免"先载列表首项再跳"的双载入），返回 true', async () => {
    mocks.listScenes.mockResolvedValue([{ id: 's1' }, { id: 's2' }, { id: 's3' }]);
    mocks.fetchScene.mockImplementation(async (id: unknown) => mkDoc(String(id)));
    const { deps, hydrate } = makeDeps('s2');
    const { result } = renderHook(() => useSceneSession(deps));
    await settleBootstrap(hydrate);

    let ok = false;
    await act(async () => {
      ok = await result.current.deleteScene('s2', 's3');
    });

    expect(ok).toBe(true);
    const calls = hydrate.mock.calls;
    expect((calls[calls.length - 1][0] as SceneDocument).id).toBe('s3');
  });
});
