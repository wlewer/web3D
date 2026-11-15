/**
 * useNoteSigns —— 编辑器画布「标注展签」挂载（2026-09-21 A+B 混合）
 * ============================================================================
 * 目标：子标注不再只活在右栏表单里 —— 画布上就能看到「徽章 + 展签卡」，与展厅
 * （`showroom/NoteSignLayer`）**共用同一个渲染器**（noteSignRenderer），所见即所得。
 *
 * 与展厅层的差异：
 *   · 数据源是**文档实例**（instances[].notes），锚点走 `anchorWorldOf` 全链（摆放 ∘ 资产基准 ∘ 枢轴）；
 *   · 空正文文案是「编辑态：请在右栏填写讲解内容」（展厅用另一套）；
 *   · 拖动实例高频路径只调 `setAnchor`（零纹理开销），内容变化才 updateNote 重绘。
 *
 * @date 2026-09-21
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import * as THREE from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { cameraPoseKey, subscribe } from '@/overlay/ticker';
import { NoteSignRenderer, syncNoteSigns, type NoteSignHit, type NoteSignSig, type NoteSignSpec } from '@/showroom/noteSignRenderer';
import { anchorWorldOf } from '../transformMath';
import type { SceneInstance } from '../types';

/** 编辑态空正文引导（展厅口径不同，见 noteSignLayer） */
const EDITOR_EMPTY_TEXT = '正文待填写：在右栏「细节标注」→ 点笔形图标录入讲解内容';

export interface UseNoteSignsOptions {
  viewerRef: React.RefObject<Base3DViewerRef | null> | React.RefObject<Base3DViewerRef>;
  /** Base3DViewer 就绪（scene 可用）后才创建渲染器 */
  ready: boolean;
  instances: SceneInstance[];
  /** 展签总开关（设置面板「显示说明标注」） */
  enabled: boolean;
  /** 当前选中的实例：其名下标注徽章高亮（与展厅三栏联动同语义） */
  activeProductKey?: string | null;
  /** 实例世界矩阵真源：兼作遮挡盒与锚点派生 */
  getMatrix?: (instanceId: string) => THREE.Matrix4 | null;
  /** 实例真实对象：遮挡盒来源（缺失则不做遮挡淡化） */
  getObject3D?: (instanceId: string) => THREE.Object3D | null;
}

/** 拾取接口：select 模式优先拾取展签（徽章/卡片可能挡在商品前） */
export interface NoteSignsApi {
  /** 命中展签（徽章常显；卡片仅展开时） */
  pickNote: (raycaster: THREE.Raycaster) => NoteSignHit | null;
  /** 展开/收起某条展签（同一条再点 = 收起）；key = `${instanceId}:${noteId}` */
  toggleNote: (key: string) => void;
  /** 直接展开某条（落点后即时预览用） */
  expandNote: (key: string) => void;
  /** 全部收起 */
  collapse: () => void;
  /** ★ Gizmo 挂点（2026-10-02 标注画布拖拽定位）：返回徽章 group，供 TransformControls 挂载拖拽 */
  getObject3D: (id: string) => THREE.Object3D | null;
}

/** ★ 徽章直径推导源缓存（2026-10-02 修复 P0「假缓存」）：原声明在 buildSpecs **函数体内**
 *   → 每次调用即重建丢弃，跨帧缓存从未生效（旧注释宣称的「按 transform+模型签名失效」是假的），
 *   于是编辑标注/运营信息这类**与 transform 无关**的改动也会触发全量 Box3.setFromObject
 *   （重模型包围盒很贵）。提到模块级后：签名未变则命中缓存，只有真正变化才重算。 */
const _dimCache = new Map<string, { sig: string; dim: number | null }>();

/** 把实例数组拍平成展签规格（key 必须**实例内唯一**：noteId 只在实例内唯一） */
function buildSpecs(instances: SceneInstance[], getObject3D?: (id: string) => THREE.Object3D | null): NoteSignSpec[] {
  const out: NoteSignSpec[] = [];
  const dimCache = _dimCache;
  for (const inst of instances) {
    const t = inst.transform;
    const basis = inst.model.modelTransform ?? null;
    const pivot = inst.fit.pivot ?? null;
    // 卡片偏出方向参考点：实例内容原点（换模型/改枢轴都跟着走，无需另存方向）
    const ref = anchorWorldOf({ position: t.position, rotation: t.rotation, scale: t.scale }, [0, 0, 0], basis, pivot);
    const productRef = new THREE.Vector3(ref[0], ref[1], ref[2]);
    // ★ 自动徽章直径推导源（2026-09-22「标注比例随商品」）：商品世界包围盒最长边。
    //   只对该实例**确有标注**时才算（重模型包围盒不便宜）。
    //   ★ 缓存签名（2026-10-02 性能优化）：仅含 `scale + rotation + 模型`，**剔除 position**。
    //   商品包围盒尺寸只随缩放/旋转/模型几何变，与平移无关；原签名含全量 transform →
    //   拖拽实例（只改 position）每帧令缓存失效、每帧重算 Box3.setFromObject（重模型很贵，
    //   即编辑器拖实例掉帧的真凶）。去 position 后纯拖动命中缓存、零包围盒重算。
    let productMaxDim: number | null = null;
    if (inst.notes.length && getObject3D) {
      const sig = `${inst.model.url ?? ''}|s:${JSON.stringify(t.scale)}|r:${JSON.stringify(t.rotation)}`;
      const hit = dimCache.get(inst.instanceId);
      if (hit && hit.sig === sig) {
        productMaxDim = hit.dim;
      } else {
        const obj = getObject3D(inst.instanceId);
        if (obj) {
          try {
            const box = new THREE.Box3().setFromObject(obj);
            if (Number.isFinite(box.min.x) && Number.isFinite(box.max.x)) {
              productMaxDim = Math.max(
                box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z,
              );
            }
          } catch { /* 高斯族包围盒可能退化：回退 font 档 */ }
        }
        dimCache.set(inst.instanceId, { sig, dim: productMaxDim });
      }
    }
    inst.notes.forEach((n, i) => {
      const w = anchorWorldOf({ position: t.position, rotation: t.rotation, scale: t.scale }, n.anchor, basis, pivot);
      out.push({
        id: `${inst.instanceId}:${n.id}`,
        seq: i + 1,
        title: n.title,
        description: n.description,
        imageUrl: n.imageUrl,
        anchor: new THREE.Vector3(w[0], w[1], w[2]),
        productRef,
        productKey: inst.instanceId,
        alias: inst.alias,
        style: n.style,
        badgeSize: n.badgeSize,
        productMaxDim,
        font: n.font,
        emptyText: EDITOR_EMPTY_TEXT,
      });
    });
  }
  return out;
}

export function useNoteSigns({
  viewerRef, ready, instances, enabled, activeProductKey, getMatrix, getObject3D,
}: UseNoteSignsOptions): NoteSignsApi {
  const rendererRef = useRef<NoteSignRenderer | null>(null);
  /** 每条标注的签名：content=内容，anchor=世界锚点 */
  const sigRef = useRef<Map<string, NoteSignSig>>(new Map());
  /** 场景代际：Base3DViewer 重建 THREE.Scene（切底模/配置）时递增 */
  const [sceneEpoch, setSceneEpoch] = useState(0);
  const floorCalibratedRef = useRef(false);
  /**
   * 展开态真源在渲染器（无需驱动 React 重渲）；此 ref 只为「同一条再点 = 收起」的判定，
   * 兼作渲染器重建前的待展开缓存（刚落完点就切底模的场景）。
   */
  const expandedRef = useRef<string | null>(null);
  /**
   * 展签同步唤醒位（审查项 #9）：循环改为相机键门控后，「相机没动但展签本身变了」
   * （新挂载/改锚点/展开卡片/换遮挡盒）不会改相机键——由对应 effect/回调置位，
   * 让下一 tick 必跑一次 update()（朝向/剔除/遮挡淡化按新状态重算）。
   */
  const wakePaintRef = useRef(false);
  // getMatrix/getObject3D 每次渲染都是新引用 → 存 ref，避免同步 effect 空转
  const getMatrixRef = useRef(getMatrix);
  getMatrixRef.current = getMatrix;

  // 渲染器生命周期：跟随 scene 就绪创建；随卸载 / 场景重建 dispose
  useEffect(() => {
    if (!ready) return;
    const scene = viewerRef.current?.getScene();
    if (!scene) return;
    const renderer = new NoteSignRenderer({ scene });
    renderer.setExpanded(expandedRef.current);   // 场景重建后恢复展开态
    renderer.setActiveProduct(activeProductKey ?? null);
    rendererRef.current = renderer;
    sigRef.current.clear();
    floorCalibratedRef.current = false;
    return () => {
      renderer.dispose();
      rendererRef.current = null;
      sigRef.current.clear();
    };
    // activeProductKey 只在建渲染器时取一次快照：后续变化走下面独立 effect（避免重建渲染器）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, viewerRef, sceneEpoch]);

  // ★ 地面标定（与数据面板同口径）：3DGS 房间地板不一定在 y=0（实测茶馆≈-3m）
  useEffect(() => {
    if (!ready || floorCalibratedRef.current) return;
    const renderer = rendererRef.current;
    const model = viewerRef.current?.getModel?.();
    if (!renderer || !model) return;
    try {
      const box = new THREE.Box3().setFromObject(model);
      if (Number.isFinite(box.min.y) && box.max.y - box.min.y > 0.5) {
        renderer.setFloorY(box.min.y);
        floorCalibratedRef.current = true;
      }
    } catch { /* 高斯族包围盒可能不可用：保持 y=0，下次同步再试 */ }
  }, [ready, viewerRef, instances, sceneEpoch]);

  // 展签同步（与展厅共用 syncNoteSigns：内容/锚点分轨增量更新）
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !ready) return;
    syncNoteSigns(renderer, enabled ? buildSpecs(instances, getObject3D) : [], sigRef.current);
    wakePaintRef.current = true;   // 集合/锚点可能已变：唤醒门控循环（见 wakePaintRef）
  }, [instances, ready, enabled, sceneEpoch]);

  // 遮挡盒：商品包围盒（高斯族包围盒退化时自动跳过 → 该件不参与遮挡淡化）
  // ★ 2026-10-29 通道拆分：本 hook 现在吃**原始 doc.instances**（见 SceneCanvas 调用处注释：
  //   stableInstances 的 key 不含 notes，改锚点/撤销后 syncNoteSigns 不跑 ⇒ 徽章停在拖后位置，
  //   实测 doc 已回滚而画面没回，取证 tests/_note_undo_probe.mjs）。
  //   但遮挡盒只随「挂载集合 + 摆放变换」变，与标注内容/锚点无关 ⇒ 不能再依赖 instances 引用，
  //   否则每次改标注文案都把全部商品 Box3.setFromObject 重算一遍（重模型很贵，同 _dimCache 教训）。
  const instancesRef = useRef(instances);
  instancesRef.current = instances;
  const geometryKey = useMemo(
    () => instances
      .map((it) => `${it.instanceId}|${it.transform.position.join(',')}|${it.transform.rotation.join(',')}|${it.transform.scale}`)
      .join(';'),
    [instances],
  );
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !ready || !enabled) {
      renderer?.setOccluders([]);
      wakePaintRef.current = true;
      return;
    }    const boxes: { box: THREE.Box3; id: string }[] = [];
    for (const inst of instancesRef.current) {
      if (!getMatrixRef.current?.(inst.instanceId)) continue;   // 未挂载：跳过
      const obj = getObject3D?.(inst.instanceId);
      if (!obj) continue;
      try {
        const b = new THREE.Box3().setFromObject(obj);
        // 退化盒 / 离谱巨盒（含噪点云）不进遮挡集，否则展签会被"透明墙"整片压暗
        const size = b.getSize(new THREE.Vector3());
        if (!Number.isFinite(size.x) || size.x <= 0) continue;
        if (Math.max(size.x, size.y, size.z) > 50) continue;
        boxes.push({ box: b, id: inst.instanceId });
      } catch { /* 忽略该实例 */ }
    }
    renderer.setOccluders(boxes);
    wakePaintRef.current = true;   // 遮挡盒变了：淡化结论下一 tick 重算
     
  }, [geometryKey, ready, enabled, getObject3D, sceneEpoch]);

  // 每帧：yaw-billboard + 剔除 + 遮挡淡化；并自愈「场景已重建」
  // ★ 审查项 #9：不再是无条件 60fps 的独立 rAF —— 挂进全页共享 ticker（30fps 上限），
  //   只有「相机键变化 / 展签同步·展开·遮挡盒变化」才跑 renderer.update(cam)，
  //   闸门口径与 useHotspotProjection.ts:52-77 同款。
  //   已知代价：呼吸光环相位由 update() 推进，静止相机下编辑器主循环本就不出画（WebGL
  //   按需渲染），画面无处可显；若其他键（如视频）按住主循环，光环会暂显静止——权衡记录于此。
  useEffect(() => {
    if (!ready) return;
    let lastCamKey = '';
    const h = subscribe((self) => {
      const cam = viewerRef.current?.getCamera();
      const renderer = rendererRef.current;
      if (cam && renderer) {
        const key = cameraPoseKey(cam);
        if (key !== lastCamKey || wakePaintRef.current) {
          lastCamKey = key;
          wakePaintRef.current = false;
          renderer.update(cam);
        }
      }
      const sceneNow = viewerRef.current?.getScene();
      if (renderer && sceneNow && sceneNow !== renderer.mountedScene) {
        renderer.dispose();
        rendererRef.current = null;
        sigRef.current.clear();
        setSceneEpoch((v) => v + 1);
      }
      self.markDirty();
    }, { maxFps: 30 });
    return () => h.stop();
  }, [ready, viewerRef]);

  // 选中商品 → 其名下标注徽章高亮（与展厅同语义）
  useEffect(() => {
    rendererRef.current?.setActiveProduct(activeProductKey ?? null);
  }, [activeProductKey, ready, sceneEpoch]);

  const pickNote = useCallback(
    (raycaster: THREE.Raycaster) => rendererRef.current?.pick(raycaster) ?? null,
    [],
  );

  const applyExpanded = useCallback((key: string | null) => {
    expandedRef.current = key;
    rendererRef.current?.setExpanded(key);
    wakePaintRef.current = true;   // 展开卡片的朝向只在 update() 里补（setYawFacing(e.card)），必须唤醒
  }, []);

  const toggleNote = useCallback((key: string) => {
    applyExpanded(expandedRef.current === key ? null : key);
  }, [applyExpanded]);

  const expandNote = useCallback((key: string) => applyExpanded(key), [applyExpanded]);

  const collapse = useCallback(() => applyExpanded(null), [applyExpanded]);

  return { pickNote, toggleNote, expandNote, collapse, getObject3D: (id: string) => rendererRef.current?.getObject3D(id) ?? null };
}
