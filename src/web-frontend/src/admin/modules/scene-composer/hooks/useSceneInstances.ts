/**
 * useSceneInstances —— 商品实例的 3D 挂载、变换同步与度量回填
 *
 * 【多格式共融】（2026-09-11 扩展）
 *   画布要能同时容纳**不同格式**的模型，不同族挂到不同父节点：
 *     · 高斯族（spz/splat/sog/rad/ksplat/高斯 ply/流式）→ SplatMesh → SparkRenderer
 *     · 网格族（glb/gltf/stl/obj/普通点云 ply）       → THREE.Object3D → THREE.Scene
 *   两族共存是安全的：Base3DViewer 走 Spark 路径时执行 `spark.render(scene, camera)`，
 *   其内部实现即 `renderer.render(scene, camera)`（Spark 只覆写高斯合成），
 *   因此整个场景的普通网格同样会被绘制。
 *
 * 【为什么不自己 new SplatMesh】(2026-09-11 修正)
 *   原先此处直接 `new SplatMesh({url})`，绕过了 ModelLoader 的格式分流，
 *   导致 GLB / SOG 等格式的实例必然失败。现统一交给 `ModelLoader.load()`，
 *   与基座模型、模型库预览走**同一套加载实现**，格式支持矩阵只有一份。
 *
 * 生命周期：
 *   新增 → ModelLoader.load → 应用变换 → 按族挂载 → 回填包围盒度量
 *   删除 → 从父节点摘除 + 按族释放（高斯 dispose / 网格遍历释放 geometry·material）
 *   变换变化 → 直接改 position / quaternion / scale（不重载模型）
 *
 * 【并发正确性】（易踩坑，改前必读）
 *   文档任何变更（拖动、改字段、加实例）都会让 `instances` 换新引用 → 本 hook 的
 *   effect 重跑。若用「effect 快照 + 代际号」判活，会出现：实例 A 在途加载中，新一轮
 *   因 A 仍在 inflight 而跳过它，旧一轮又因代际过期把结果丢掉并释放 —— **A 永久挂不上**。
 *   故此处判活一律读 `aliveRef`（最新存活集），宿主与变换在完成时取最新值。
 *
 * @date 2026-09-11
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import type React from 'react';
import * as THREE from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { ModelLoader } from '@/components/3d/engines/ModelLoader';
import { familyOf, isStreamInstance, loaderFormatOf, type ModelFamily } from '../format';
import type { InstanceTransform, SceneInstance } from '../types';

/** 度 → 弧度 */
const DEG = Math.PI / 180;

/** 度数欧拉角（THREE 默认 XYZ 序）→ 四元数。v2：支持完整 XYZ 旋转 */
function quatFromEulerDeg(rot: [number, number, number]): THREE.Quaternion {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG));
}

/**
 * 资产基准矩阵：来自模型库 `renderConfig.modelTransform`（单一真源）。
 * 典型用途是修正数据源坐标系导致的倒立/侧躺（rotation: [π,0,0]）。
 * 返回 null 表示无需校正。注意 rotation 为**弧度**（与 ModelTransformParams 契约一致）。
 */
function assetBasisMatrix(model: SceneInstance['model']): THREE.Matrix4 | null {
  const mt = model.modelTransform;
  if (!mt) return null;
  const rot = mt.rotation ?? [0, 0, 0];
  const pos = mt.position ?? [0, 0, 0];
  const s = mt.scale ?? 1;
  const scaleVec = Array.isArray(s) ? new THREE.Vector3(...s) : new THREE.Vector3(s, s, s);
  const isIdentity =
    rot.every((v) => v === 0) && pos.every((v) => v === 0) && scaleVec.x === 1 && scaleVec.y === 1 && scaleVec.z === 1;
  if (isIdentity) return null;
  const e = new THREE.Euler(rot[0], rot[1], rot[2]);
  return new THREE.Matrix4().compose(
    new THREE.Vector3(...pos),
    new THREE.Quaternion().setFromEuler(e),
    scaleVec,
  );
}

/** 模型加载完成后回填的几何度量（均为**模型局部**、未含实例 scale） */
export interface ModelMetrics {
  /** 包围盒高度（米）——实高反推用 */
  heightM: number;
  /** 包围盒底部 y（米）——贴地吸附用 */
  bottomM: number;
}

/** 一次测量：优先用模型自带包围盒，兜底用 Box3.setFromObject 实算 */
function measureMetrics(obj: THREE.Object3D, basis?: THREE.Matrix4 | null): ModelMetrics | null {
  let box: THREE.Box3 | null = null;

  const own = (obj as any).boundingBox;
  if (own instanceof THREE.Box3 && !own.isEmpty()) {
    box = own.clone();
  } else {
    const geoBox = (obj as any).geometry?.boundingBox;
    if (geoBox instanceof THREE.Box3 && !geoBox.isEmpty()) {
      box = geoBox.clone();
    } else {
      try {
        // setFromObject 内部会在 geometry.boundingBox 缺失时自动 compute
        const computed = new THREE.Box3().setFromObject(obj);
        if (!computed.isEmpty()) box = computed;
      } catch {
        box = null;
      }
    }
  }

  if (!box) return null;
  // ★ 资产基准（如倒立翻转）会改变局部包围盒的朝向——把盒变换进校正后空间再量，
  //   否则贴地吸附会按错误方向的底部计算（翻转模型会贴到"头顶"）。
  if (basis) {
    box.applyMatrix4(basis);
  }
  const size = new THREE.Vector3();
  box.getSize(size);
  if (!(size.y > 0)) return null;

  return {
    heightM: size.y,
    // ★ 用实际包围盒底部而非「原点在中心」的假设：不同导出工具的原点约定不同，
    //   只有 box.min.y 才能让贴地吸附对所有模型都算对。
    bottomM: box.min.y,
  };
}

/** 按族释放 GPU 资源 */
function disposeInstance(obj: THREE.Object3D, family: ModelFamily): void {
  try {
    if (family === 'splat') {
      (obj as any).dispose?.();
      return;
    }
    obj.traverse((child: any) => {
      child.geometry?.dispose?.();
      const mat = child.material;
      if (Array.isArray(mat)) mat.forEach((m: any) => m.dispose?.());
      else mat?.dispose?.();
    });
    (obj as any).dispose?.();
  } catch {
    /* 释放期异常不影响主流程 */
  }
}

/** 已挂载的实例条目 */
interface MountedEntry {
  obj: THREE.Object3D;
  family: ModelFamily;
  /** 资产基准矩阵（modelTransform 校正，如倒立翻转）；无校正为 null */
  basis: THREE.Matrix4 | null;
}

interface Params {
  viewerRef: React.RefObject<Base3DViewerRef>;
  /** 查看器模型加载完成（onLoadComplete）后才可挂载 */
  ready: boolean;
  instances: SceneInstance[];
  /** 几何度量回填（米），用于「实高反推缩放」与「贴地吸附」 */
  onModelMetrics?: (instanceId: string, metrics: ModelMetrics) => void;
  /** 挂载失败上报 */
  onError?: (instanceId: string, message: string) => void;
}

export interface SceneInstancesApi {
  /** instanceId → 挂载状态 */
  status: Record<string, 'loading' | 'ready' | 'error'>;
  /** 取实例的世界变换矩阵（供热点投影 / 世界↔局部互转） */
  getMatrix: (instanceId: string) => THREE.Matrix4 | null;
  /** 世界坐标 → 实例局部坐标（规格 §6.1 三层坐标链） */
  worldToLocal: (instanceId: string, world: THREE.Vector3) => THREE.Vector3 | null;
  /** 取实例的 Three.js Object3D（供 TransformControls 挂载 / 射线拾取） */
  getObject3D: (instanceId: string) => THREE.Object3D | null;
  /**
   * ★ 取实例的资产基准矩阵（modelTransform 校正，如倒立翻转），无校正返回 null。
   * 拖拽回读时必须用它做逆变换：挂载对象姿态 = 实例姿态 ∘ 基准，
   * 直接回写会把基准二次相乘 → 模型摇摆/旋转值漂移（2026-09-12 实测）。
   */
  getBasis: (instanceId: string) => THREE.Matrix4 | null;
}

export function useSceneInstances({ viewerRef, ready, instances, onModelMetrics, onError }: Params): SceneInstancesApi {
  const entriesRef = useRef<Map<string, MountedEntry>>(new Map());
  /** 在途加载的实例 id（防止 effect 重入导致同一实例被加载两次） */
  const inflightRef = useRef<Set<string>>(new Set());
  /**
   * ★ 当前仍存活的实例 id（每次 effect 重跑都**原地替换**）
   *
   * 为什么不能用「effect 运行时的快照 + 代际号」判活：
   *   若实例 A 在加载途中有任何一次文档变更（拖动、改字段都会让 instances 换新引用
   *   → effect 重跑），新的一轮会因 A 仍在 inflight 而跳过它；同时旧一轮因代际号过期
   *   丢弃结果并释放模型 —— 结果是 **A 永远挂不上画布**。
   *   正确做法：任务完成时读**最新**存活集，仍存活就挂载（宿主与变换都取最新值）。
   */
  const aliveRef = useRef<Set<string>>(new Set());
  /** 最新实例列表（供完成时读取权威变换，避免用过期快照） */
  const instancesRef = useRef(instances);
  instancesRef.current = instances;

  const [status, setStatus] = useState<Record<string, 'loading' | 'ready' | 'error'>>({});
  // 回调存入 ref，避免因回调变化触发整轮重挂载
  const cbRef = useRef({ onModelMetrics, onError });
  cbRef.current = { onModelMetrics, onError };

  /** 取实例在场景世界中的变换矩阵（顺序：缩放 → 旋转 → 平移；可复合资产基准） */
  const buildMatrix = (t: InstanceTransform, basis?: THREE.Matrix4 | null): THREE.Matrix4 => {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...t.position),
      quatFromEulerDeg(t.rotation),
      new THREE.Vector3(t.scale, t.scale, t.scale),
    );
    // 世界 = 实例摆放 ∘ 资产校正（校正属于模型本体，先于摆放生效）
    return basis ? m.multiply(basis) : m;
  };

  /** 把变换写到模型根节点（含资产基准复合，与 buildMatrix 严格同构） */
  const applyTransform = (obj: THREE.Object3D, t: InstanceTransform, basis?: THREE.Matrix4 | null) => {
    const m = buildMatrix(t, basis);
    m.decompose(obj.position, obj.quaternion, obj.scale);
  };

  // ── 增删实例 ──
  useEffect(() => {
    if (!ready) return;
    const viewer = viewerRef.current;
    if (!viewer) return;

    /** 解析挂载点：新增 API 优先，旧版 ref 无此方法时退回父链猜测以保持兼容 */
    const resolveHosts = () => {
      const legacyParent = (viewer.getModel() as THREE.Object3D | null)?.parent ?? null;
      return {
        splatHost: viewer.getSplatHost?.() ?? legacyParent,
        sceneRoot: viewer.getScene?.() ?? legacyParent?.parent ?? null,
      };
    };

    const alive = new Set(instances.map((it) => it.instanceId));
    aliveRef.current = alive;

    // ① 摘除已删除的实例（含在途加载的：其完成时会因 alive 不含而自释放）
    for (const [id, entry] of Array.from(entriesRef.current.entries())) {
      if (alive.has(id)) continue;
      try {
        entry.obj.parent?.remove(entry.obj);
      } catch (e) {
        console.warn('[scene-composer] 实例卸载失败', id, e);
      }
      disposeInstance(entry.obj, entry.family);
      entriesRef.current.delete(id);
      setStatus((s) => {
        const next = { ...s };
        delete next[id];
        return next;
      });
    }

    // ② 挂载新实例
    for (const inst of instances) {
      // 已在画布上、或已在加载途中 → 跳过（在途的那个完成时会自己挂上）
      if (entriesRef.current.has(inst.instanceId) || inflightRef.current.has(inst.instanceId)) continue;

      const { instanceId } = inst;
      const family = familyOf(inst.model);
      inflightRef.current.add(instanceId);
      setStatus((s) => ({ ...s, [instanceId]: 'loading' }));

      (async () => {
        try {
          const result = await ModelLoader.load(
            inst.model.url,
            undefined,
            loaderFormatOf(inst.model),
            { isStreaming: isStreamInstance(inst.model) },
          );

          // ★ 判活用「最新存活集」而非本次 effect 的快照
          if (!aliveRef.current.has(instanceId) || entriesRef.current.has(instanceId)) {
            disposeInstance(result.model as THREE.Object3D, family);
            return;
          }

          const obj = result.model as THREE.Object3D;
          const { splatHost, sceneRoot } = resolveHosts();
          const host = family === 'splat' ? (splatHost ?? sceneRoot) : (sceneRoot ?? splatHost);
          if (!host || typeof host.add !== 'function') {
            disposeInstance(obj, family);
            throw new Error('渲染场景尚未就绪');
          }

          // 变换取最新文档值（加载期间用户可能已改过摆放）
          const latest = instancesRef.current.find((it) => it.instanceId === instanceId);
          const useInst = latest ?? inst;
          // 资产基准（倒立/侧躺校正）——先于实例摆放、也先于度量生效
          const basis = assetBasisMatrix(useInst.model);
          applyTransform(obj, useInst.transform, basis);
          host.add(obj);
          entriesRef.current.set(instanceId, { obj, family, basis });

          setStatus((s) => ({ ...s, [instanceId]: 'ready' }));

          const metrics = measureMetrics(obj, basis);
          if (metrics) cbRef.current.onModelMetrics?.(instanceId, metrics);
        } catch (e: any) {
          if (aliveRef.current.has(instanceId)) {
            setStatus((s) => ({ ...s, [instanceId]: 'error' }));
            cbRef.current.onError?.(instanceId, e?.message || '模型加载失败');
          }
        } finally {
          inflightRef.current.delete(instanceId);
        }
      })();
    }
  }, [ready, instances, viewerRef]);

  // ── 变换同步（拖动/输入即时生效，不重载模型） ──
  useEffect(() => {
    for (const inst of instances) {
      const entry = entriesRef.current.get(inst.instanceId);
      if (!entry) continue;
      applyTransform(entry.obj, inst.transform, entry.basis);
    }
  }, [instances]);

  // ── 卸载清理 ──
  useEffect(
    () => () => {
      aliveRef.current = new Set(); // 让所有在途加载结果作废（完成时会自行释放）
      for (const [, entry] of entriesRef.current.entries()) {
        try {
          entry.obj.parent?.remove(entry.obj);
          disposeInstance(entry.obj, entry.family);
        } catch {
          /* 忽略卸载期异常 */
        }
      }
      entriesRef.current.clear();
      inflightRef.current.clear();
    },
    [viewerRef],
  );

  return {
    status,
    getMatrix: (instanceId) => {
      const inst = instances.find((it) => it.instanceId === instanceId);
      if (!inst) return null;
      // 必须与挂载变换同构：复合资产基准，热点投影才能落在校正后的模型表面
      const basis = entriesRef.current.get(instanceId)?.basis ?? assetBasisMatrix(inst.model);
      return buildMatrix(inst.transform, basis);
    },
    /**
     * ★ P0 闪烁修复（2026-09-14）：这三个函数必须用 useCallback 包裹且 deps=[]。
     * 它们只从 entriesRef / instancesRef（ref）读取数据，不依赖任何 state/props，
     * 所以引用永远稳定。如果不包裹，每次 instances 变化导致 hook 重渲染时
     * 会产生新函数引用 → TC effect 检测到依赖变化 → 反复 detach/attach → 画布闪烁。
     */
    worldToLocal: useCallback((instanceId: string, world: THREE.Vector3) => {
      const inst = instancesRef.current.find((it) => it.instanceId === instanceId);
      if (!inst) return null;
      const basis = entriesRef.current.get(instanceId)?.basis ?? assetBasisMatrix(inst.model);
      const inv = buildMatrix(inst.transform, basis).invert();
      return world.clone().applyMatrix4(inv);
    }, []), // eslint-disable-line react-hooks/exhaustive-deps

    getObject3D: useCallback((instanceId: string): THREE.Object3D | null => {
      return entriesRef.current.get(instanceId)?.obj ?? null;
    }, []), // eslint-disable-line react-hooks/exhaustive-deps

    getBasis: useCallback((instanceId: string) => {
      const inst = instancesRef.current.find((it) => it.instanceId === instanceId);
      if (!inst) return null;
      return entriesRef.current.get(instanceId)?.basis ?? assetBasisMatrix(inst.model);
    }, []), // eslint-disable-line react-hooks/exhaustive-deps
  };
}
