/**
 * editorStore.loadModels 分支测试（★ P0-1 / P0-A3 回归保护）
 *
 * 规范 §13 明确要求 P0-1 必须带该单测。覆盖 6 个分支：
 *  ① 空列表            → S0 + 自动开抽屉 + 提示
 *  ② **信封形状** `{data:[...]}` → 必须能取到模型（★ 真实返回形状，曾是「永远选不到模型」的根因）
 *  ③ 未指定 defaultModelId → 取 list[0]
 *  ④ defaultModelId 命中   → 取指定模型
 *  ⑤ defaultModelId **未命中** → 落 S0 且**不得**回退 list[0]（P0-A3 数据事故防线）
 *  ⑥ 当前模型仍存在        → 保持不变（刷新不跳走）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetchPublicModelsMock = vi.fn();
vi.mock('../../../../pages/Gallery/gallery.api', () => ({
  fetchPublicModels: (...args: unknown[]) => fetchPublicModelsMock(...args),
}));

import { createEditorStore } from './editorStore';

const toast = {
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
};

const makeStore = (defaultModelId?: string) =>
  createEditorStore({
    isZh: false,
    toast: toast as never,
    editable: true,
    presetAnnotationsJson: '',
    defaultModelId,
  });

/** 后端真实返回形状（信封） */
const envelope = (ids: string[]) => ({
  data: ids.map((id) => ({ id, name: id })),
  total: ids.length,
  page: 1,
  page_size: 100,
  total_pages: 1,
});

beforeEach(() => {
  fetchPublicModelsMock.mockReset();
  toast.error.mockReset();
  toast.success.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
});

describe('loadModels', () => {
  it('① 空列表 → 无模型 + 自动打开抽屉 + 提示', async () => {
    fetchPublicModelsMock.mockResolvedValue(envelope([]));
    const store = makeStore();

    await store.getState().loadModels();

    const s = store.getState();
    expect(s.currentModel).toBeNull();
    expect(s.showSwitcher).toBe(true);
    expect(toast.info).toHaveBeenCalled();
  });

  it('② 信封形状 {data:[...]} 能正确取到模型（回归：曾恒为空列表）', async () => {
    fetchPublicModelsMock.mockResolvedValue(envelope(['a', 'b']));
    const store = makeStore();

    await store.getState().loadModels();

    expect(store.getState().models.map((m) => m.id)).toEqual(['a', 'b']);
    expect(store.getState().currentModel?.id).toBe('a');
  });

  it('③ 裸数组形状同样兼容', async () => {
    fetchPublicModelsMock.mockResolvedValue([{ id: 'z', name: 'z' }]);
    const store = makeStore();

    await store.getState().loadModels();

    expect(store.getState().currentModel?.id).toBe('z');
  });

  it('④ defaultModelId 命中 → 取指定模型（不发警告）', async () => {
    fetchPublicModelsMock.mockResolvedValue(envelope(['a', 'b']));
    const store = makeStore('b');

    await store.getState().loadModels();

    expect(store.getState().currentModel?.id).toBe('b');
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('⑤ defaultModelId 未命中 → 落 S0 且不回退第一个（P0-A3）', async () => {
    fetchPublicModelsMock.mockResolvedValue(envelope(['a', 'b']));
    const store = makeStore('zzz-not-exist');

    await store.getState().loadModels();

    const s = store.getState();
    // ★ 关键：绝不能静默加载 'a'——否则用户以为开的是 A，标注却写到 B 上
    expect(s.currentModel).toBeNull();
    expect(toast.warning).toHaveBeenCalled();
    expect(s.showSwitcher).toBe(true);
  });

  it('⑥ 当前模型仍在列表中 → 保持不跳走', async () => {
    fetchPublicModelsMock.mockResolvedValue(envelope(['a', 'b']));
    const store = makeStore();
    await store.getState().loadModels();
    expect(store.getState().currentModel?.id).toBe('a');

    // 顺序变化但 a 仍存在
    fetchPublicModelsMock.mockResolvedValue(envelope(['b', 'a']));
    await store.getState().loadModels();

    expect(store.getState().currentModel?.id).toBe('a');
  });

  it('⑦ 请求失败 → 记录错误并提示，不抛异常', async () => {
    fetchPublicModelsMock.mockRejectedValue(new Error('boom'));
    const store = makeStore();

    await store.getState().loadModels();

    expect(store.getState().error).toContain('boom');
    expect(toast.error).toHaveBeenCalled();
    expect(store.getState().loading).toBe(false);
  });
});
