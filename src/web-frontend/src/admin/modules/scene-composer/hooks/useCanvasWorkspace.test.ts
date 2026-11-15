// @vitest-environment jsdom
/**
 * useCanvasWorkspace 测试 —— 把画板工作区的「槽位 ≤3 / 失效自愈 / 关闭语义 / URL 真源」钉死。
 *
 * 覆盖（§14.2 / §14.3）：
 *   1. 槽位播种与顺序（首屏无槽位 → 用当前激活画板播种）；
 *   2. **失效自愈**：场景被删/换库后，槽位自动剔除死槽并重新播种（不留死槽、不白屏）；
 *   3. 上限 3：已满时 openCanvas 拒绝、createCanvas 返回 null；
 *   4. closeCanvas：仅移出工作区；关闭激活项时**顺位激活邻居**（右邻优先）；
 *   5. **URL 同步**：激活画板写入 `?scene=`（刷新/分享恢复的第一真源）。
 *
 * @date 2026-09-13
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useCanvasWorkspace, MAX_CANVAS_SLOTS, readSceneIdFromUrl } from './useCanvasWorkspace';
import type { SceneSummary } from '../api';

/** ★ 与 hook 内 SLOTS_KEY 保持一致（改 key 时两处同步） */
const SLOTS_KEY = 'web3d:composer:canvas-slots';

function mkScene(id: string): SceneSummary {
  return { id, name: `画板 ${id}`, status: 'draft', instanceCount: 0, hotspotCount: 0 } as unknown as SceneSummary;
}

function setup(scenes: SceneSummary[], sceneId: string | null = null) {
  // ★ switchScene 现在返回「是否成功载入」：默认成功；失败用例单独 mockResolvedValue(false)
  const switchScene = vi.fn(async () => true);
  const newScene = vi.fn(async () => 'new-1');
  // ★ deleteScene(id, preferNext?) 返回是否删除成功
  const deleteScene = vi.fn(async () => true);
  const view = renderHook(
    (props: { scenes: SceneSummary[]; sceneId: string | null }) =>
      useCanvasWorkspace({ ...props, switchScene, newScene, deleteScene }),
    { initialProps: { scenes, sceneId } },
  );
  return { ...view, switchScene, newScene, deleteScene };
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/admin/scene-composer');
});

describe('useCanvasWorkspace · 槽位与真源（§14.2）', () => {
  it('首屏无槽位 → 用当前激活画板播种', async () => {
    const { result } = setup([mkScene('s1'), mkScene('s2')], 's2');
    await act(async () => {});
    expect(result.current.slots.map((s) => s.id)).toEqual(['s2']);
    expect(result.current.others.map((s) => s.id)).toEqual(['s1']);
    expect(readSceneIdFromUrl()).toBe('s2');
  });

  it('失效自愈：槽位里的已删画板被剔除', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['gone', 's1']));
    const { result } = setup([mkScene('s1'), mkScene('s2')], 's1');
    await act(async () => {});
    expect(result.current.slots.map((s) => s.id)).toEqual(['s1']);
  });

  it('槽位全失效 → 重新播种（不留死槽）', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['gone1', 'gone2']));
    const { result } = setup([mkScene('s1'), mkScene('s2')], null);
    await act(async () => {});
    expect(result.current.slots.map((s) => s.id)).toEqual(['s1']);
  });

  it('URL 同步：激活画板写入 ?scene=', async () => {
    const { rerender, result } = setup([mkScene('s1'), mkScene('s2')], 's1');
    await act(async () => {});
    rerender({ scenes: [mkScene('s1'), mkScene('s2')], sceneId: 's2' });
    await act(async () => {});
    expect(readSceneIdFromUrl()).toBe('s2');
    expect(result.current.activeId).toBe('s2');
  });
});

describe('useCanvasWorkspace · 上限与关闭语义（§14.3）', () => {
  it('已满 3 个：openCanvas 拒绝新画板，createCanvas 返回 null', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['s1', 's2', 's3']));
    const { result, switchScene, newScene } = setup(
      [mkScene('s1'), mkScene('s2'), mkScene('s3'), mkScene('s4')],
      's1',
    );
    await act(async () => {});
    expect(result.current.full).toBe(true);
    expect(MAX_CANVAS_SLOTS).toBe(3);

    let ok = true;
    await act(async () => {
      ok = await result.current.openCanvas('s4');
    });
    expect(ok).toBe(false);
    expect(switchScene).not.toHaveBeenCalled();

    let created: string | null = 'x';
    await act(async () => {
      created = await result.current.createCanvas('新画板');
    });
    expect(created).toBeNull();
    expect(newScene).not.toHaveBeenCalled();
  });

  it('未满时 openCanvas 入槽位并切换；上限内的 createCanvas 激活并保留新画板', async () => {
    const { result, switchScene, newScene, rerender } = setup([mkScene('s1'), mkScene('s2')], 's1');
    await act(async () => {});

    let ok = false;
    await act(async () => {
      ok = await result.current.openCanvas('s2');
    });
    expect(ok).toBe(true);
    expect(switchScene).toHaveBeenCalledWith('s2');
    expect(result.current.slots.map((s) => s.id)).toEqual(['s1', 's2']);

    let created: string | null = null;
    await act(async () => {
      created = await result.current.createCanvas('第三个');
    });
    expect(created).toBe('new-1');
    expect(newScene).toHaveBeenCalledWith('第三个');

    // ① 真实时序窗口：session.newScene 已 hydrate（激活 = 新画板），但 refreshList 尚未返回，
    //    新 id 还不在 scenes 里 → 激活项豁免生效，tab 不消失（真实隐患防护）。
    rerender({ scenes: [mkScene('s1'), mkScene('s2')], sceneId: 'new-1' });
    await act(async () => {});
    expect(result.current.slots.map((s) => s.id)).toContain('new-1');

    // ② 列表刷新完成 → 正式入列
    rerender({ scenes: [mkScene('s1'), mkScene('s2'), mkScene('new-1')], sceneId: 'new-1' });
    await act(async () => {});
    expect(result.current.slots.map((s) => s.id)).toEqual(['s1', 's2', 'new-1']);
  });

  it('closeCanvas（激活项）：移出工作区并顺位激活右邻，不删数据', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['s1', 's2', 's3']));
    const { result, switchScene, deleteScene } = setup(
      [mkScene('s1'), mkScene('s2'), mkScene('s3')],
      's2',
    );
    await act(async () => {});

    act(() => {
      result.current.closeCanvas('s2');
    });
    await act(async () => {});

    expect(result.current.slots.map((s) => s.id)).toEqual(['s1', 's3']);
    expect(switchScene).toHaveBeenCalledWith('s3');
    expect(deleteScene).not.toHaveBeenCalled();
  });

  it('closeCanvas（非激活项）：只移出槽位，不切换', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['s1', 's2']));
    const { result, switchScene } = setup([mkScene('s1'), mkScene('s2')], 's1');
    await act(async () => {});

    act(() => {
      result.current.closeCanvas('s2');
    });
    await act(async () => {});

    expect(result.current.slots.map((s) => s.id)).toEqual(['s1']);
    expect(switchScene).not.toHaveBeenCalled();
  });
});

describe('useCanvasWorkspace · 工作区不变量（2026-09-13 审查修复）', () => {
  it('P1：关闭「唯一」画板时换入库中其它画板（不让工作区变空）', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['s1']));
    const { result, switchScene } = setup([mkScene('s1'), mkScene('s2')], 's1');
    await act(async () => {});

    let ok = false;
    act(() => {
      ok = result.current.closeCanvas('s1');
    });
    await act(async () => {});

    expect(ok).toBe(true);
    expect(result.current.slots.map((s) => s.id)).toEqual(['s2']);
    expect(switchScene).toHaveBeenCalledWith('s2');
  });

  it('P1：库中再无其它画板 → 拒绝关闭（返回 false，槽位不变）', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['s1']));
    const { result, switchScene } = setup([mkScene('s1')], 's1');
    await act(async () => {});

    let ok = true;
    act(() => {
      ok = result.current.closeCanvas('s1');
    });
    await act(async () => {});

    expect(ok).toBe(false);
    expect(result.current.slots.map((s) => s.id)).toEqual(['s1']);
    expect(switchScene).not.toHaveBeenCalled();
  });

  it('P1：关闭激活画板但切换失败 → 槽位恢复该画板（不变量兜底，不出现"有文档无 tab"）', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['s1', 's2']));
    const { result, switchScene } = setup([mkScene('s1'), mkScene('s2')], 's1');
    switchScene.mockResolvedValue(false);
    await act(async () => {});

    act(() => {
      result.current.closeCanvas('s1');
    });
    await act(async () => {});

    expect(result.current.slots.map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('P2：localStorage 脏数据（重复 id）自动去重（防 tab key 重复）', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['s1', 's1']));
    const { result } = setup([mkScene('s1'), mkScene('s2')], 's1');
    await act(async () => {});

    expect(result.current.slots.map((s) => s.id)).toEqual(['s1']);
  });

  it('P2：删除失败时槽位保持不变（不出现"画板消失但数据还在"），并把邻居作为 preferNext 传给会话层', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['s1', 's2', 's3']));
    const { result, deleteScene } = setup(
      [mkScene('s1'), mkScene('s2'), mkScene('s3')],
      's2',
    );
    deleteScene.mockResolvedValue(false);
    await act(async () => {});

    await act(async () => {
      await result.current.removeCanvas('s2');
    });

    expect(result.current.slots.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(deleteScene).toHaveBeenCalledWith('s2', 's3'); // 右邻优先（避免双载入）
  });

  it('P2：删除成功后才移出槽位', async () => {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(['s1', 's2']));
    const { result } = setup([mkScene('s1'), mkScene('s2')], 's1');
    await act(async () => {});

    await act(async () => {
      await result.current.removeCanvas('s2');
    });

    expect(result.current.slots.map((s) => s.id)).toEqual(['s1']);
  });
});
