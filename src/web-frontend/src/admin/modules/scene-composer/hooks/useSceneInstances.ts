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
import { contentMatrix, pivotFromMeansBox } from '../transformMath';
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

/**
 * 一次测量：优先用模型自带包围盒，兜底用 Box3.setFromObject 实算。
 *
 * ★ pivot 参数（2026-09-17 枢轴归一后补）：挂载时内容被平移 −pivot 使「wrapper 原点 = 视觉
 *   底面中心」，度量必须**以 wrapper 原点为参照**（bottomM ≈ 0 才是对的），否则贴地吸附会
 *   按未被平移的原始盒底部再抬/降一次，把商品顶到空中或埋进地面。
 *   注意这里**不对 wrapper 做 setFromObject**——那样会丢失模型自带 boundingBox 的快捷路径，
 *   对高斯族（几何非标准三角网格）既慢又不可靠。
 */
function measureMetrics(
  obj: THREE.Object3D,
  basis?: THREE.Matrix4 | null,
  pivot?: THREE.Vector3 | null,
): ModelMetrics | null {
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
  // ★ 枢轴平移（与挂载时 content.position.sub(pivot) 同源）→ 换到 wrapper 参照系，
  //   归一后 bottomM 才会 ≈0（否则贴地吸附会按未平移的原始盒再抬降一次，商品悬空或入地）。
  if (pivot) {
    box.translate(new THREE.Vector3(-pivot.x, -pivot.y, -pivot.z));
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
  /** ★ 包裹组（Gizmo 挂点 / 射线拾取 / 变换同步目标）：其原点 = 视觉包围盒底面中心 */
  obj: THREE.Object3D;
  /** 内容根节点（基准校正 + 枢轴平移都作用在它身上，wrapper 的子节点） */
  content: THREE.Object3D;
  family: ModelFamily;
  /**
   * 内容节点矩阵 = T(basis.pos − pivot)·R_b·S_b（＝基准 ∘ T(−(R_bS_b)⁻¹pivot)）。
   * ★ 单源：transformMath.contentMatrix——全链 = 摆放(wrapper) × inner(内容)。
   */
  inner: THREE.Matrix4;
  /**
   * ★ S2-6 枢轴归一是否已生效（同步量盒或 onMeansBBox 延迟归一二者其一）。
   * 流式/异步填充模型挂载瞬间 content 还是空壳 ⇒ 同步量盒得 null ⇒ 等真实 means 盒
   * 晚到后补做；两路互斥靠本标记，杜绝双次平移（content 会被移动两个 pivot）。
   */
  pivotApplied: boolean;
}

interface Params {
  viewerRef: React.RefObject<Base3DViewerRef>;
  /**
   * ★ R3'（2026-10-17）：宿主（scene/spark）就绪即可挂载，与「底模是否下载解码完」无关。
   *   由 `useViewerHostReady` 供给——比「等底模 onLoadComplete」早 ≈60~80s，解商品串行阻塞。
   *   注意：这是「挂载点就绪」而非「空间渲染完成」。TC 挂载/热点投影/机位应用等确需底模在场的
   *   effect 仍应各自依赖调用方的 `ready`（底模 onLoadComplete），不要复用此信号。
   */
  hostReady: boolean;
  instances: SceneInstance[];
  /** ★ 编辑器隐藏集（只影响本机渲染/拾取，不进文档） */
  hiddenIds?: ReadonlySet<string>;
  /**
   * ★ 拖拽归属（任务#5 配套，2026-10-29）：该实例正被手拖（Gizmo / Alt 本体直拖）时，
   *   本 hook 的 doc→对象变换回写必须跳过它——拖拽期对象是唯一真源，
   *   否则任何一帧迟到的 doc 写回都会把物体拽回旧位置（用户看到的"回跳/一顿一顿"）。
   */
  isTransformOwner?: (instanceId: string) => boolean;
  /** 几何度量回填（米），用于「实高反推缩放」与「贴地吸附」 */
  onModelMetrics?: (instanceId: string, metrics: ModelMetrics) => void;
  /** 挂载失败上报 */
  onError?: (instanceId: string, message: string) => void;
  /**
   * ★ 枢轴归一记账（S2-6 两路共用入口）：模型几何自带烘焙偏移（原点≠视觉中心）时，
   *   挂载把内容平移 −pivot 使「摆放位置 = 视觉底面中心」。消费方按代际分流：
   *   pivotDone=false（存量）补偿 doc 位置 R·s·pivot（视觉不动）；pivotDone=true（新建）
   *   仅记 fit.pivot（位置保持落点，归一后模型从烘焙域偏移处吸附回落点）。
   *   同步量盒与 onMeansBBox 延迟归一都会调用；由 pivotApplied 互斥防双次。
   */
  onPivotFix?: (instanceId: string, pivot: [number, number, number]) => void;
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
   * ★ 枢轴归一后恒返回 null（2026-09-16）：挂载对象是 wrapper，其矩阵 = **纯摆放**，
   *   基准校正与枢轴平移都在内层 content 上 → 拖拽回读 wrapper 无需再做基准逆变换。
   *   （历史教训保留：旧结构"挂载对象 = 摆放 ∘ 基准"时，回读必须除基准，
   *   否则基准二次相乘 → 模型摇摆/旋转值漂移。改结构后此坑从机制上消失。）
   */
  getBasis: (instanceId: string) => THREE.Matrix4 | null;
}

/**
 * ★ R3' 挂载点就绪信号（2026-10-17）
 *   商品实例挂载只需要「宿主（scene/spark）就绪」，与「底模数据是否下载解码完」无关。
 *   但 Base3DViewer 的 initScene 经 `setTimeout` 延迟执行（见 Base3DViewer.tsx 初始化状态机），
 *   而 ref 变化不触发 React 重渲染，故这里轮询直到 `getSplatHost()` 非空即放行。
 *   比「等底模 onLoadComplete」早 ≈60~80 秒，直接解掉商品被底模串行阻塞的问题
 *   （见《场景编辑器画布体验提升设计方案 v4.0》· S1-1）。宿主就绪后只置位一次，无持续开销。
 */
export function useViewerHostReady(viewerRef: React.RefObject<Base3DViewerRef>): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const v = viewerRef.current;
      if (v?.getScene?.() && v?.getSplatHost?.()) {
        setReady(true);
        return;
      }
      timer = setTimeout(tick, 80);
    };
    tick();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [viewerRef]);
  return ready;
}

export function useSceneInstances({ viewerRef, hostReady, instances, hiddenIds, isTransformOwner, onModelMetrics, onError, onPivotFix }: Params): SceneInstancesApi {
  const entriesRef = useRef<Map<string, MountedEntry>>(new Map());
  const hiddenRef = useRef<ReadonlySet<string>>(hiddenIds ?? new Set());
  hiddenRef.current = hiddenIds ?? new Set();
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
  /** 隐藏集变化：已挂载对象逐个同步 visible（不卸载、不重建，取消隐藏立即可见） */
  useEffect(() => {
    const hidden = hiddenIds ?? new Set<string>();
    for (const [id, entry] of entriesRef.current) entry.obj.visible = !hidden.has(id);
  }, [hiddenIds]);
  // 回调存入 ref，避免因回调变化触发整轮重挂载
  const cbRef = useRef({ onModelMetrics, onError, onPivotFix });
  cbRef.current = { onModelMetrics, onError, onPivotFix };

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
    if (!hostReady) return;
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
      // ★ 释放内容节点（wrapper 只是容器，GPU 资源都在 content 上）
      disposeInstance(entry.content, entry.family);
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
        // ★ S2-6（Gizmo 与模型分离修复）：流式/异步填充模型（meta.json/LOD/SOG 渐现）
        //   在 load 返回、wrapper 挂载的瞬间 content 还是空壳 ⇒ 下方 pivotBox.setFromObject
        //   量到空盒 ⇒ pivot=null ⇒ 枢轴归一整条链失效。后果（用户实测）：
        //   Gizmo/落点/坐标读数在 wrapper 原点（=落点），模型高斯视觉却渲染在烘焙域
        //   偏移处（如 SSOG means 域中心 z≈-1.2，经 R·s 放大甩到几米外），选中 03 女武士
        //   时「坐标移动工具没法与模型在一起」。修法：loadSogs/loadStream 在 meta 解析后
        //   会把真实 means 盒经 onMeansBBox 送上来——闭包缓存，挂载后用它补做延迟归一。
        let pendingMeans: readonly [number[], number[]] | null = null;
        let mounted: MountedEntry | null = null;
        /** 取该实例最新定义（回调可能在 doc 更新后触发，禁用过期快照） */
        const latestInst = () => instancesRef.current.find((it) => it.instanceId === instanceId);

        /** 由真实 means 盒算 pivot（基准校正后取「盒底面中心」，单源 transformMath） */
        const pivotFromMeans = (): THREE.Vector3 | null => {
          const inst = latestInst();
          if (!pendingMeans || !inst) return null;
          const p = pivotFromMeansBox(pendingMeans[0] as [number, number, number], pendingMeans[1] as [number, number, number], inst.model.modelTransform ?? null);
          return p ? new THREE.Vector3(...p) : null;
        };

        /** 延迟枢轴归一：content 平移 −pivot + inner 重算 + fit.pivot 记账 + 贴地度量回填 */
        const tryDeferredPivot = () => {
          if (!mounted || mounted.pivotApplied) return;
          const inst = latestInst();
          if (!inst) return;
          const pivot = pivotFromMeans();
          if (!pivot || !pendingMeans) return;
          mounted.pivotApplied = true;
          mounted.content.position.sub(pivot);
          // inner 与同步路径单源同构（contentMatrix），热点投影/世界↔局部经 getMatrix 自动生效
          mounted.inner = contentMatrix(inst.model.modelTransform, [pivot.x, pivot.y, pivot.z]);
          // 记账（SceneCanvas.handlePivotFix 分流：pivotDone=false 补偿 doc 位置；true 仅记账）
          cbRef.current.onPivotFix?.(instanceId, [pivot.x, pivot.y, pivot.z]);
          // 贴地吸附度量：以 wrapper 参照系重算（挂载时量到的是空盒，当时不会回填）
          const box = new THREE.Box3(new THREE.Vector3(...pendingMeans[0]), new THREE.Vector3(...pendingMeans[1]));
          const basis = assetBasisMatrix(inst.model);
          if (basis) box.applyMatrix4(basis);
          box.translate(new THREE.Vector3(-pivot.x, -pivot.y, -pivot.z));
          const size = box.getSize(new THREE.Vector3());
          if (size.y > 0) cbRef.current.onModelMetrics?.(instanceId, { heightM: size.y, bottomM: box.min.y });
        };

        try {
          const result = await ModelLoader.load(
            inst.model.url,
            undefined,
            loaderFormatOf(inst.model),
            {
              isStreaming: isStreamInstance(inst.model),
              onMeansBBox: (mn, mx) => {
                pendingMeans = [mn, mx] as const;
                // 回调可能早于 load 返回（meta 先解析）——此时 mounted 尚空，仅缓存；
                // 晚于挂载（SOG 解包路径）则当场补做归一。
                tryDeferredPivot();
              },
            },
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
          // 资产基准（倒立/侧躺校正）
          const basis = assetBasisMatrix(useInst.model);

          // ★★ 枢轴归一（修「XYZ 世界坐标与实际模型不在一个点位」）：
          //   部分模型几何自带烘焙偏移（顶点不在原点），若直接把"摆放∘基准"写到模型根节点，
          //   Gizmo/文档坐标在根节点原点、视觉却在别处。改为：
          //     wrapper（挂载对象）原点 = 内容包围盒底面中心；内容在 wrapper 内平移 −pivot。
          //   ⇒ 摆放位置即视觉底面中心：落点即所见、Gizmo 贴着模型、旋转绕自身底面转。
          const wrapper = new THREE.Group();
          wrapper.name = `instance-${instanceId}`;
          const content = result.model as THREE.Object3D;
          if (basis) basis.decompose(content.position, content.quaternion, content.scale);
          wrapper.add(content);
          content.updateMatrixWorld(true);
          const pivotBox = new THREE.Box3().setFromObject(wrapper);
          let pivot: THREE.Vector3 | null = null;
          if (!pivotBox.isEmpty()) {
            const pc = pivotBox.getCenter(new THREE.Vector3());
            const p = new THREE.Vector3(pc.x, pivotBox.min.y, pc.z);
            // 偏移量可忽略（<1cm）就不折腾，避免无谓的数值漂移
            if (p.lengthSq() > 1e-4) pivot = p;
          }
          if (pivot) content.position.sub(pivot);
          // ★ 内容节点矩阵单源：transformMath.contentMatrix（与前台 worldOf / 服务端 local_to_world
          //   三方同构——任何一处改动必须同步其余两处，禁止手写第二份矩阵公式）
          const inner = contentMatrix(useInst.model.modelTransform, pivot ? [pivot.x, pivot.y, pivot.z] : null);

          host.add(wrapper);
          entriesRef.current.set(instanceId, { obj: wrapper, content, family, inner, pivotApplied: false });
          mounted = entriesRef.current.get(instanceId) ?? null;
          // ★ 隐藏集只影响本机渲染：挂载时立刻对齐（含「加载完成前就被隐藏」）
          wrapper.visible = !hiddenRef.current.has(instanceId);
          // 摆放写到 wrapper（无基准复合——基准已在内层内容节点上）
          const placed = instancesRef.current.find((it) => it.instanceId === instanceId) ?? useInst;
          applyTransform(wrapper, placed.transform, null);

          // ★ 枢轴归一（同步路径）：量到有效盒时当场生效；量不到（流式空壳）留给
          //   onMeansBBox 延迟补做（tryDeferredPivot，pivotApplied 互斥防双次平移）。
          if (pivot && mounted) {
            mounted.pivotApplied = true;
            // 记账走同一分流入口：pivotDone=false 存量补偿 doc 位置（视觉不动）；
            // pivotDone=true 新建仅记 fit.pivot（前台热点投影读它），position 保持落点。
            cbRef.current.onPivotFix?.(instanceId, [pivot.x, pivot.y, pivot.z]);
          }
          setStatus((s) => ({ ...s, [instanceId]: 'ready' }));
          // 挂载早于 meta 解析（罕见时序）时 onMeansBBox 已缓存了盒——补一次延迟归一
          tryDeferredPivot();

          // ★ 传 content（保留模型自带 boundingBox 快捷路径）+ 基准矩阵 + 枢轴平移，
          //   三者合成即「wrapper 参照系下的包围盒」，与挂载变换严格同构。
          const metrics = measureMetrics(content, basis, pivot);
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
  }, [hostReady, instances, viewerRef]);

  // ── 变换同步（拖动/输入即时生效，不重载模型） ──
  //   ★ 只把"摆放"写到 wrapper（无基准复合——基准/枢轴平移都在内层 content 上）
  //   ★ 拖拽中的实例跳过（任务#5 配套）：那一刻**对象才是真源**，doc 值可能来自一帧之前，
  //     写回去就是把已经拖到更前面的物体拽回旧位置（松手后归属清空，等值写回无副作用）。
  useEffect(() => {
    for (const inst of instances) {
      const entry = entriesRef.current.get(inst.instanceId);
      if (!entry) continue;
      if (isTransformOwner?.(inst.instanceId)) continue;
      applyTransform(entry.obj, inst.transform, null);
    }
  }, [instances, isTransformOwner]);

  // ── 卸载清理 ──
  useEffect(
    () => () => {
      aliveRef.current = new Set(); // 让所有在途加载结果作废（完成时会自行释放）
      for (const [, entry] of entriesRef.current.entries()) {
        try {
          entry.obj.parent?.remove(entry.obj);
          disposeInstance(entry.content, entry.family);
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
    // ★ 2026-10-29 与下方三个同权处理：必须 useCallback（见 P0 闪烁修复注释）。
    //   它是**唯一漏掉的**一个 ⇒ 每次渲染都是新身份 → instanceWorldCenter → retargetOrbitToInstance
    //   身份连锁变 → 「把轨道中心贴到选中商品」的 effect 每帧重跑。拖拽期预览写库走 startTransition
    //   后，这次重跑被推迟到松手提交的那一刻 ⇒ 相机+目标**整体瞬移到商品包围盒中心**，
    //   位移量恰等于刚才拖了多少（取证 tests/_drag_cam_trace.mjs：camDelta 与对象位移同量、
    //   环绕半径 5.492→5.492 恒定 = 纯平移，正是该 effect 的手法，而非 followSelected）。
    getMatrix: useCallback((instanceId) => {
      const inst = instancesRef.current.find((it) => it.instanceId === instanceId);
      if (!inst) return null;
      const entry = entriesRef.current.get(instanceId);
      if (!entry) return null;
      // ★ 全链 = 摆放(wrapper) ∘ 内容(inner = 基准 ∘ 枢轴平移)——热点投影必须走完整链
      return buildMatrix(inst.transform, null).multiply(entry.inner);
    }, []),  
    /**
     * ★ P0 闪烁修复（2026-09-14）：这三个函数必须用 useCallback 包裹且 deps=[]。
     * 它们只从 entriesRef / instancesRef（ref）读取数据，不依赖任何 state/props，
     * 所以引用永远稳定。如果不包裹，每次 instances 变化导致 hook 重渲染时
     * 会产生新函数引用 → TC effect 检测到依赖变化 → 反复 detach/attach → 画布闪烁。
     */
    worldToLocal: useCallback((instanceId: string, world: THREE.Vector3) => {
      const inst = instancesRef.current.find((it) => it.instanceId === instanceId);
      if (!inst) return null;
      const entry = entriesRef.current.get(instanceId);
      if (!entry) return null;
      const inv = buildMatrix(inst.transform, null).multiply(entry.inner).invert();
      return world.clone().applyMatrix4(inv);
    }, []),  

    getObject3D: useCallback((instanceId: string): THREE.Object3D | null => {
      return entriesRef.current.get(instanceId)?.obj ?? null;
    }, []),  

    getBasis: useCallback((_instanceId: string): THREE.Matrix4 | null => {
      // ★ 枢轴归一后：Gizmo 挂在 wrapper 上，wrapper 矩阵 = 纯摆放（基准/枢轴都在内层 content）
      //   → 拖拽回读 wrapper 无需再做基准逆变换，恒返回 null。
      return null;
    }, []),  
  };
}
