// @vitest-environment jsdom
/**
 * useSceneInstances 挂载集成测试 —— 把"操作模型嵌入空间"这条最关键的逻辑钉死。
 *
 * 用户核心诉求：操作模型嵌入融合到空间模型当中必须达到实际效果（打得到实际效果）。
 * 本测试在不依赖 WebGL/浏览器的前提下，证明：
 *   1. 商品模型按实例 transform（position/rotation/scale）被**挂到正确的渲染宿主**
 *      —— 高斯族挂 SparkRenderer 宿主（splatHost），网格族挂 THREE.Scene 宿主（sceneRoot）；
 *   2. 同一份 transform 在挂载时被精确应用（世界坐标落位真实有效，而非叠在世界原点）；
 *   3. 实例从列表移除时，模型被从宿主摘除并释放（不残留、不泄漏）；
 *   4. 模型加载完成后触发几何度量回填（贴地缩放的前置数据真实可得）。
 *
 * 这正是对「嵌入打不到实际效果」的根因（旧代码所有商品默认 position [0,0,0] 叠在原点）
 * 的反向约束：挂载逻辑本身正确，配合编排器的相机感知落位 + 自动贴地缩放，
 * 商品必然落在空间里合理位置。
 *
 * @date 2026-09-12
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import * as THREE from 'three';
import { ModelLoader } from '@/components/3d/engines/ModelLoader';
import { useSceneInstances, type ModelMetrics } from './useSceneInstances';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { SceneInstance } from '../types';

// ★ 隔离 Spark/WebGL：用假模型对象代替真实加载，但保留 format.ts 依赖的 isSplatFormat 等导出
vi.mock('@/components/3d/engines/ModelLoader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/3d/engines/ModelLoader')>();
  return {
    ...actual,
    ModelLoader: { ...actual.ModelLoader, load: vi.fn() },
  };
});

function makeInstance(partial: Partial<SceneInstance> & { instanceId: string }): SceneInstance {
  return {
    instanceId: partial.instanceId,
    alias: partial.alias ?? '测试商品',
    model: partial.model ?? {
      modelId: 'm-1',
      name: '测试模型',
      url: 'http://x/test.spz',
      format: 'spz',
      streaming: false,
    },
    transform: partial.transform ?? { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
    fit: partial.fit ?? {},
    hotspot: partial.hotspot ?? null,
    notes: partial.notes ?? [],
    info: partial.info ?? { category: '未分类', tagline: '', price: null, dimension: null, specs: [], summary: '' },
    posterImage: partial.posterImage ?? null,
    shotCamera: partial.shotCamera ?? null,
  };
}

/** 构造一个带包围盒的假模型（measureMetrics 会读到 heightM=1, bottomM=-0.5） */
function fakeLoadedModel() {
  const o = new THREE.Object3D() as THREE.Object3D & { boundingBox?: THREE.Box3 };
  o.boundingBox = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
  return o;
}

describe('useSceneInstances · 嵌入挂载', () => {
  let splatHost: THREE.Object3D;
  let sceneRoot: THREE.Object3D;
  let viewerRef: { current: Base3DViewerRef | null };

  beforeEach(() => {
    splatHost = new THREE.Object3D();
    sceneRoot = new THREE.Object3D();
    viewerRef = {
      current: {
        getSplatHost: () => splatHost,
        getScene: () => sceneRoot,
        getModel: () => null,
        getCamera: () => null,
      } as unknown as Base3DViewerRef,
    };
    const loaded: THREE.Object3D[] = [];
    vi.mocked(ModelLoader.load).mockImplementation(async () => {
      const o = fakeLoadedModel();
      loaded.push(o);
      return { model: o } as never;
    });
  });

  it('高斯族商品挂到 SparkRenderer 宿主，且世界变换精确落位', async () => {
    const inst = makeInstance({
      instanceId: 'inst-A',
      model: { modelId: 'm-a', name: 'A', url: 'http://x/a.spz', format: 'spz', streaming: false },
      transform: { position: [1, 2, 3], rotation: [0, 90, 0], scale: 2 },
    });

    const onModelMetrics = vi.fn();
    const { rerender } = renderHook(
      ({ instances }) =>
        useSceneInstances({ viewerRef: viewerRef as never, hostReady: true, instances, onModelMetrics }),
      { initialProps: { instances: [inst] } },
    );

    await waitFor(() => {
      expect(splatHost.children.length).toBe(1);
    });

    const obj = splatHost.children[0] as THREE.Object3D;
    // 位置精确 = transform.position
    expect(obj.position.toArray()).toEqual([1, 2, 3]);
    // 缩放精确 = transform.scale
    expect(obj.scale.x).toBeCloseTo(2);
    expect(obj.scale.y).toBeCloseTo(2);
    expect(obj.scale.z).toBeCloseTo(2);
    // 绕 Y 轴 90°：四元数 y 分量 ≈ sin(45°)
    expect(obj.quaternion.y).toBeCloseTo(Math.sin(Math.PI / 4), 5);

    // 网格宿主不应被污染
    expect(sceneRoot.children.length).toBe(0);

    // 度量回填触发
    expect(onModelMetrics).toHaveBeenCalledWith('inst-A', expect.objectContaining({ heightM: 1, bottomM: -0.5 }));

    // 卸载：实例移除 → 从宿主摘除
    rerender({ instances: [] });
    await waitFor(() => expect(splatHost.children.length).toBe(0));
  });

  it('网格族商品挂到 THREE.Scene 宿主（双族共融，不串宿主）', async () => {
    const inst = makeInstance({
      instanceId: 'inst-B',
      model: { modelId: 'm-b', name: 'B', url: 'http://x/b.glb', format: 'glb', streaming: false },
      transform: { position: [-4, 0, 6], rotation: [0, 0, 0], scale: 1.5 },
    });

    renderHook(
      ({ instances }) => useSceneInstances({ viewerRef: viewerRef as never, hostReady: true, instances }),
      { initialProps: { instances: [inst] } },
    );

    await waitFor(() => {
      expect(sceneRoot.children.length).toBe(1);
      expect(splatHost.children.length).toBe(0);
    });
    const obj = sceneRoot.children[0] as THREE.Object3D;
    expect(obj.position.toArray()).toEqual([-4, 0, 6]);
    expect(obj.scale.x).toBeCloseTo(1.5);
  });

  it('加载失败上报 onError 且不残留于宿主', async () => {
    vi.mocked(ModelLoader.load).mockImplementationOnce(async () => {
      throw new Error('SOG 解码失败');
    });
    const inst = makeInstance({ instanceId: 'inst-C', model: { modelId: 'm-c', name: 'C', url: 'http://x/c.spz', format: 'spz' } });
    const onError = vi.fn();

    renderHook(
      ({ instances }) => useSceneInstances({ viewerRef: viewerRef as never, hostReady: true, instances, onError }),
      { initialProps: { instances: [inst] } },
    );

    await waitFor(() => expect(onError).toHaveBeenCalledWith('inst-C', expect.stringContaining('SOG 解码失败')));
    expect(splatHost.children.length).toBe(0);
  });

  it('资产基准 modelTransform（倒立修正）复合进世界变换与度量，不被实例变换覆盖', async () => {
    // 非对称包围盒（底部 -0.2 / 顶部 0.8）：对称盒区分不出翻转，非对称才能验证度量方向
    vi.mocked(ModelLoader.load).mockImplementation(async () => {
      const o = new THREE.Object3D() as THREE.Object3D & { boundingBox?: THREE.Box3 };
      o.boundingBox = new THREE.Box3(new THREE.Vector3(-0.5, -0.2, -0.5), new THREE.Vector3(0.5, 0.8, 0.5));
      return { model: o } as never;
    });

    // 资产库声明 π 翻转（倒立修正）——最终姿态 = 摆放(rotY) ∘ 资产翻转，二者必须同时生效
    const inst = makeInstance({
      instanceId: 'inst-D',
      model: {
        modelId: 'm-d', name: 'D', url: 'http://x/d.spz', format: 'spz', streaming: false,
        modelTransform: { rotation: [Math.PI, 0, 0] },
      },
      transform: { position: [5, 0.7, 2], rotation: [0, 0, 0], scale: 0.5 },
    });
    const onModelMetrics = vi.fn();

    const { rerender } = renderHook(
      ({ instances }) =>
        useSceneInstances({ viewerRef: viewerRef as never, hostReady: true, instances, onModelMetrics }),
      { initialProps: { instances: [inst] } },
    );

    await waitFor(() => expect(splatHost.children.length).toBe(1));
    // ★ 2026-09-17 枢轴归一后结构：host 下第一层是 wrapper（**纯实例摆放**），
    //   模型本体（content）在 wrapper 内，资产基准与枢轴平移都作用在它身上。
    const wrapper = splatHost.children[0] as THREE.Object3D;
    const obj = wrapper.children[0] as THREE.Object3D;
    expect(obj).toBeTruthy();

    // 位置/缩放来自实例摆放（挂在 wrapper 上）
    expect(wrapper.position.toArray()).toEqual([5, 0.7, 2]);
    expect(wrapper.scale.x).toBeCloseTo(0.5);
    // ★ 关键：基准的 π 翻转分量必须体现**在世界复合姿态**上（纯 rotY=0 时 |x|≈1、w≈0），
    //   证明校正既没被 applyTransform 覆盖、也没在 wrapper/content 拆分中被丢掉。
    const worldQ0 = new THREE.Quaternion().multiplyQuaternions(wrapper.quaternion, obj.quaternion);
    expect(Math.abs(worldQ0.x)).toBeCloseTo(1, 5);
    expect(Math.abs(worldQ0.w)).toBeLessThan(1e-6);

    // ★ 度量必须是「校正后」包围盒：盒 y∈[-0.2,0.8] 翻转后 → [-0.8,0.2]，bottom≈-0.8、height≈1
    //   若实现漏乘基准，bottom 会按未翻转盒的 -0.2 计算，贴地吸附就会贴到"头顶"
    expect(onModelMetrics).toHaveBeenCalledTimes(1);
    const metrics = onModelMetrics.mock.calls[0][1] as ModelMetrics;
    expect(metrics.heightM).toBeCloseTo(1, 6);
    expect(metrics.bottomM).toBeCloseTo(-0.8, 6);

    // 变换同步重跑（拖动场景）后基准仍保持：rotY(90°)∘flipX(π) 复合把局部 +Z 映射到世界 -X
    //   （flip 先把 +Z 翻成 -Z，再绕 Y 转 90° → -X。若校正被覆盖，+Z 会映射到 +X）
    rerender({ instances: [{ ...inst, transform: { ...inst.transform, rotation: [0, 90, 0] } }] });
    await waitFor(() => {
      const q = new THREE.Quaternion().multiplyQuaternions(wrapper.quaternion, obj.quaternion);
      const v = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      expect(v.x).toBeCloseTo(-1, 5);
      expect(v.y).toBeCloseTo(0, 5);
      expect(v.z).toBeCloseTo(0, 5);
    });
  });
});
