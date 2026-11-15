/**
 * editorStore 单元测试（D3 切片后 · 锁定核心 actions + 跨模型 engineReady 修复）
 *
 * 仅测纯逻辑（不触发 loadModels/save 的网络依赖）。
 */
import { describe, it, expect } from 'vitest';
import { createEditorStore, mediaBaseSize } from './editorStore';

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

  // ---- Phase 0 测试基线：Schema 驱动的 placeAnnotationAt（Phase 1 锁定） ----

  it('pin 默认值：类型/标题/序号/schema 默认 size 生效', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([1, 2, 3]);
    const ann = store.getState().annotations[0] as any;
    expect(ann.type).toBe('pin');
    expect(ann.title).toBe('Pin 1');
    expect(ann.number).toBe(1);
    expect(ann.size).toBe(24); // schema.defaults.pin.size
  });

  it('placeAnnotationAt 走 schema.onCreate：measure 自动算距离（3-4-5）', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([1.5, 2, 0], { type: 'measure', points: [[0, 0, 0], [3, 4, 0]] });
    const ann = store.getState().annotations[0] as any;
    expect(ann.type).toBe('measure');
    expect(ann.measureValue).toBe(5);
    expect(ann.points).toEqual([[0, 0, 0], [3, 4, 0]]);
  });

  it('placeAnnotationAt 走 schema.onCreate：rect 生成 4 角 corners', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([1, 0.5, 0], { type: 'rect', points: [[0, 0, 0], [2, 1, 0]] });
    const ann = store.getState().annotations[0] as any;
    expect(ann.type).toBe('rect');
    expect(ann.corners).toHaveLength(4);
    expect(ann.corners[0]).toEqual([0, 0, 0]);
    expect(ann.corners[2]).toEqual([2, 1, 0]);
  });

  it('placeAnnotationAt 走 schema.onCreate：text 补富文本与背景', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([0, 0, 0], { type: 'text' });
    const ann = store.getState().annotations[0] as any;
    expect(ann.richContent).toBeTruthy();
    expect(ann.decorBg).toBe('rgba(15,17,23,0.92)');
  });

  it('工具默认值(toolDefaults) 覆盖 schema 默认值', () => {
    const store = makeStore();
    store.getState().setToolDefaults(() => ({ pin: { size: 40 } } as any));
    store.getState().placeAnnotationAt([0, 0, 0]);
    expect((store.getState().annotations[0] as any).size).toBe(40);
  });

  it('pick:error 不建标注（核心诉求 C1 兜底）', () => {
    const store = makeStore();
    store.getState().setPlacingMode(true);
    store.getState()._handlePickMessage({ type: 'pick:error', message: 'no surface hit' });
    expect(store.getState().annotations.length).toBe(0);
    expect(store.getState().placingMode).toBe(false);
  });

  it('mediaBaseSize 推适中基础尺寸并保持宽高比（修复海报跟着屏幕）', () => {
    const t = mediaBaseSize({ width: 1920, height: 1080 });
    expect(t.baseW).toBe(120);
    expect(t.baseH).toBe(68); // 120 * 1080/1920 = 67.5 → round
    const sq = mediaBaseSize({ width: 800, height: 800 });
    expect(sq.baseW).toBe(120);
    expect(sq.baseH).toBe(120); // 1:1
    const dflt = mediaBaseSize();
    expect(dflt.baseW).toBe(120);
    expect(dflt.baseH).toBe(68); // 缺省 16:9
  });
});
