/**
 * editorStore 单元测试（D3 切片后 · 锁定核心 actions + 跨模型 engineReady 修复）
 *
 * 仅测纯逻辑（不触发 loadModels/save 的网络依赖）。
 */
import { describe, it, expect } from 'vitest';
import { createEditorStore } from './editorStore';

const stubToast = { error() {}, success() {}, info() {}, warning() {} } as any;

const makeStore = () =>
  createEditorStore({
    isZh: false,
    toast: stubToast,
    editable: true,
    presetAnnotationsJson: '',
    defaultModelId: undefined,
  });

describe('editorStore', () => {
  it('初始 state 正确', () => {
    const s = makeStore().getState();
    expect(s.annotations).toEqual([]);
    expect(s.selectedIds.size).toBe(0);
    expect(s.engineReady).toBe(false);
    expect(s.placingMode).toBe(false);
  });

  it('placeAnnotationAt 新增并选中标注', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([1, 2, 3]);
    const st = store.getState();
    expect(st.annotations.length).toBe(1);
    expect(st.selectedIds.size).toBe(1);
    expect(st.placingMode).toBe(false);
  });

  it('deleteAnnotation 删除标注', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([0, 0, 0]);
    const id = store.getState().annotations[0].id;
    store.getState().deleteAnnotation(id);
    expect(store.getState().annotations.length).toBe(0);
  });

  it('undo 恢复被删标注', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([0, 0, 0]);
    const id = store.getState().annotations[0].id;
    store.getState().deleteAnnotation(id);
    store.getState().undo();
    expect(store.getState().annotations.length).toBe(1);
  });

  it('setCurrentModel 重置 engineReady（回归锁定：跨模型切换不再卡在旧 ready）', () => {
    const store = makeStore();
    store.getState().setEngineReady(true);
    expect(store.getState().engineReady).toBe(true);
    store.getState().setCurrentModel({ id: 'm2', title: 'M2' } as any);
    expect(store.getState().currentModel?.id).toBe('m2');
    expect(store.getState().engineReady).toBe(false);
  });
});
