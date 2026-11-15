/**
 * editorStore 快捷键与微移 单元测试（第 22 轮新增）
 *
 * ★ 守护 C3 新增的三条标准编辑器能力：
 *   - Ctrl+A 全选（含空列表不炸）
 *   - 方向键微移：无引擎时安全降级、锁定标注不被移动、rect/几何的顶点同步平移
 *   - nudgeSelected 的返回值能如实反映"到底动没动"（调用方据此决定要不要压 undo）
 */
import { describe, it, expect, beforeEach } from 'vitest';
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

/** 伪装一个 viewer 句柄：相机在原点朝 -Z，模型为单位矩阵，视口 800×600，fov 90° */
const fakeViewer = (overrides: Record<string, any> = {}) => ({
  getCamera: () => ({
    position: { x: 0, y: 0, z: 10 },
    fov: 90,
    // 单位矩阵：right=(1,0,0) up=(0,1,0)
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    getWorldDirection: (v: any) => ({ ...v, x: 0, y: 0, z: -1 }),
  }),
  getModel: () => ({
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    scale: { x: 1, y: 1, z: 1 },
    localToWorld: (v: any) => v,
    worldToLocal: (v: any) => v,
  }),
  getSize: () => ({ width: 800, height: 600 }),
  ...overrides,
});

const seed = (n: number) => {
  const store = makeStore();
  for (let i = 0; i < n; i++) store.getState().placeAnnotationAt([i, 0, 0]);
  return store;
};

describe('editorStore · selectAll（Ctrl+A）', () => {
  it('全选后 selectedIds 覆盖全部标注', () => {
    const store = seed(3);
    store.getState().selectAll();
    expect(store.getState().selectedIds.size).toBe(3);
  });

  it('空列表调用不抛异常、不产生选中', () => {
    const store = makeStore();
    expect(() => store.getState().selectAll()).not.toThrow();
    expect(store.getState().selectedIds.size).toBe(0);
  });
});

describe('editorStore · nudgeSelected（方向键微移）', () => {
  let store: ReturnType<typeof makeStore>;
  beforeEach(() => { store = seed(1); });

  it('无 viewer 时安全降级并返回 false（不移动、不报错）', () => {
    store.getState().selectAll();
    expect(store.getState().nudgeSelected(1, 0)).toBe(false);
    expect(store.getState().annotations[0].position[0]).toBe(0);
  });

  it('无选中时返回 false', () => {
    store.setState({ viewer: fakeViewer() as any });
    // ⚠ placeAnnotationAt 会自动选中新建的标注，必须显式清空才是真正的"无选中"
    store.setState({ selectedIds: new Set() });
    expect(store.getState().nudgeSelected(1, 0)).toBe(false);
  });

  it('★ 沿屏幕平面平移：右移 → x 增大，y/z 不变（相机为单位矩阵）', () => {
    store.setState({ viewer: fakeViewer() as any });
    store.getState().selectAll();
    const before = [...store.getState().annotations[0].position];

    expect(store.getState().nudgeSelected(10, 0)).toBe(true);
    const after = store.getState().annotations[0].position;
    expect(after[0]).toBeGreaterThan(before[0]);
    expect(after[1]).toBeCloseTo(before[1], 6);
    expect(after[2]).toBeCloseTo(before[2], 6);
  });

  it('★ 锁定标注不参与微移（与拖拽口径一致）', () => {
    store.setState({ viewer: fakeViewer() as any });
    const id = store.getState().annotations[0].id;
    store.getState().updateAnnotation(id, { locked: true });
    store.getState().selectAll();

    expect(store.getState().nudgeSelected(10, 0)).toBe(false);
    expect(store.getState().annotations[0].position[0]).toBe(0);
  });

  it('★ rect 的 corners 与 position 同步平移（否则"点动了框没动"）', () => {
    store.setState({ viewer: fakeViewer() as any });
    const id = store.getState().annotations[0].id;
    store.getState().updateAnnotation(id, {
      corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
    } as any);
    store.getState().selectAll();

    store.getState().nudgeSelected(10, 0);
    const ann = store.getState().annotations[0] as any;
    expect(ann.corners[1][0]).toBeGreaterThan(1); // 右上角也跟着右移
    expect(ann.corners[0][0]).toBeCloseTo(ann.position[0], 6); // 与 position 同步
  });

  it('★ measure/shape 的 points 同步平移', () => {
    store.setState({ viewer: fakeViewer() as any });
    const id = store.getState().annotations[0].id;
    store.getState().updateAnnotation(id, { points: [[5, 5, 5], [6, 6, 6]] } as any);
    store.getState().selectAll();

    store.getState().nudgeSelected(10, 0);
    const pts = (store.getState().annotations[0] as any).points;
    expect(pts[0][0]).toBeGreaterThan(5);
    expect(pts[1][0]).toBeGreaterThan(6);
  });

  it('只移动选中的标注，不误伤其它', () => {
    const s2 = seed(3);
    s2.setState({ viewer: fakeViewer() as any });
    const ids = s2.getState().annotations.map((a) => a.id);
    s2.setState({ selectedIds: new Set([ids[1]]) });

    s2.getState().nudgeSelected(10, 0);
    const list = s2.getState().annotations;
    expect(list[0].position[0]).toBe(0);
    expect(list[1].position[0]).toBeGreaterThan(1);
    expect(list[2].position[0]).toBe(2);
  });
});
