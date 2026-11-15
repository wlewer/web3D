/**
 * editorStore 撤销体系单元测试（第 22 轮新增）
 *
 * ★ 守护 B4（属性修改纳入 undo）与 B2/B3（几何平移）两条修复线：
 *   1. updateAnnotationUndo 必须能撤销，且**连续输入只压一条**（时间窗合并）；
 *   2. 不同字段 / 不同标注 / 超过时间窗的修改必须**各自成条**；
 *   3. batchUpdateAnnotations 多选批量只压一条，一次 Ctrl+Z 全回退；
 *   4. 普通 updateAnnotation（拖拽逐帧用）保持不入栈，避免刷爆撤销栈。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

/**
 * 造两个标注，返回 store、两个 id 与各自的初始 title。
 * ⚠ placeAnnotationAt 会给默认标题（'Pin 1' / 'Pin 2'），
 *   断言「撤销回初始值」时必须拿真实初始值比，不能假设为空串。
 */
const seedTwo = () => {
  const store = makeStore();
  store.getState().placeAnnotationAt([0, 0, 0]);
  store.getState().placeAnnotationAt([1, 1, 1]);
  const [a, b] = store.getState().annotations;
  return { store, idA: a.id, idB: b.id, titleA0: a.title, titleB0: b.title };
};

/** 造一个标注，返回 store、id 与初始 title */
const seedOne = () => {
  const { store, idA, titleA0 } = seedTwo();
  return { store, id: idA, title0: titleA0 };
};

describe('editorStore · updateAnnotationUndo', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('属性修改可被 Ctrl+Z 回退（B4 核心诉求）', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([0, 0, 0]);
    const id = store.getState().annotations[0].id;

    store.getState().updateAnnotationUndo(id, { title: '改名了' });
    expect(store.getState().annotations[0].title).toBe('改名了');

    store.getState().undo();
    expect(store.getState().annotations[0].title).not.toBe('改名了');
  });

  it('★ 时间窗内连续修改同字段只压一条 undo（避免每敲一个字符一条）', () => {
    const { store, id, title0 } = seedOne();

    // 模拟用户连打 5 个字
    for (const t of ['A', 'AB', 'ABC', 'ABCD', 'ABCDE']) {
      store.getState().updateAnnotationUndo(id, { title: t }, 'title');
    }
    expect(store.getState().annotations[0].title).toBe('ABCDE');

    // 只按一次 Ctrl+Z 就应该回到「开始输入之前」
    store.getState().undo();
    expect(store.getState().annotations[0].title).toBe(title0);
  });

  it('★ 超过时间窗（700ms）的修改各自成条', () => {
    const { store, id, title0 } = seedOne();

    store.getState().updateAnnotationUndo(id, { title: '第一段' }, 'title');
    vi.advanceTimersByTime(1000);
    store.getState().updateAnnotationUndo(id, { title: '第二段' }, 'title');

    store.getState().undo();
    expect(store.getState().annotations[0].title).toBe('第一段');
    store.getState().undo();
    expect(store.getState().annotations[0].title).toBe(title0);
  });

  it('★ 不同字段的修改各自成条（合并键含字段名）', () => {
    const { store, id, title0 } = seedOne();
    const color0 = store.getState().annotations[0].color;

    store.getState().updateAnnotationUndo(id, { title: 'T' }, 'title');
    store.getState().updateAnnotationUndo(id, { color: '#ff0000' }, 'color');

    store.getState().undo();
    expect(store.getState().annotations[0].color).toBe(color0);
    expect(store.getState().annotations[0].title).toBe('T');

    store.getState().undo();
    expect(store.getState().annotations[0].title).toBe(title0);
  });

  it('★ 不同标注的修改各自成条（合并键含标注 id）', () => {
    const { store, idA, idB, titleA0, titleB0 } = seedTwo();
    store.getState().updateAnnotationUndo(idA, { title: 'A改' }, 'title');
    store.getState().updateAnnotationUndo(idB, { title: 'B改' }, 'title');

    store.getState().undo();
    // B 回到初始值，A 仍保留自己的修改
    expect(store.getState().annotations.find((a) => a.id === idB)!.title).toBe(titleB0);
    expect(store.getState().annotations.find((a) => a.id === idA)!.title).toBe('A改');

    store.getState().undo();
    expect(store.getState().annotations.find((a) => a.id === idA)!.title).toBe(titleA0);
  });
});

describe('editorStore · batchUpdateAnnotations', () => {
  it('★ 多选批量只压一条 undo，一次撤销全部回退', () => {
    const { store, idA, idB } = seedTwo();
    const before = store.getState().undoStack.length;

    store.getState().batchUpdateAnnotations([idA, idB], { locked: true });

    expect(store.getState().annotations.every((a) => a.locked === true)).toBe(true);
    expect(store.getState().undoStack.length).toBe(before + 1);

    // 一次 Ctrl+Z 全回退
    store.getState().undo();
    expect(store.getState().annotations.every((a) => a.locked === true)).toBe(false);
  });

  it('空 id 列表不压栈、不抛异常', () => {
    const { store } = seedTwo();
    const before = store.getState().undoStack.length;
    expect(() => store.getState().batchUpdateAnnotations([], { locked: true })).not.toThrow();
    expect(store.getState().undoStack.length).toBe(before);
  });

  it('只改选中项，不误伤其它标注', () => {
    const { store, idA, idB } = seedTwo();
    store.getState().batchUpdateAnnotations([idA], { visible: false });
    const a = store.getState().annotations.find((x) => x.id === idA)!;
    const b = store.getState().annotations.find((x) => x.id === idB)!;
    expect(a.visible).toBe(false);
    expect(b.visible).not.toBe(false);
  });
});

describe('editorStore · 拖拽路径不污染撤销栈', () => {
  it('★ 普通 updateAnnotation（拖拽逐帧调用）不入 undo 栈', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([0, 0, 0]);
    const id = store.getState().annotations[0].id;
    const before = store.getState().undoStack.length;

    // 模拟拖拽过程中 60 次逐帧更新
    for (let i = 1; i <= 60; i++) {
      store.getState().updateAnnotation(id, { position: [i / 10, 0, 0] });
    }
    expect(store.getState().undoStack.length).toBe(before);
    // 位置确实更新了
    expect(store.getState().annotations[0].position[0]).toBeCloseTo(6, 5);
  });

  it('几何平移（corners/points）写入后数据正确（B2/B3 数据层契约）', () => {
    const store = makeStore();
    store.getState().placeAnnotationAt([1, 0.5, 0]);
    const id = store.getState().annotations[0].id;
    store.getState().updateAnnotation(id, {
      corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
      points: [[5, 5, 5], [6, 6, 6]],
    } as any);

    const ann = store.getState().annotations[0] as any;
    expect(ann.corners).toHaveLength(4);
    expect(ann.points).toHaveLength(2);
  });
});
