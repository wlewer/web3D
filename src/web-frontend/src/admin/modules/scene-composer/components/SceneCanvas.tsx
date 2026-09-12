/**
 * SceneCanvas —— 中栏 3D 编排画布（v2 对标 SuperSplat）
 *
 * 四件事：
 *   1. 渲染空间底模（Base3DViewer）
 *   2. 商品实例挂载（useSceneInstances，按格式族分流）
 *   3. 编号热点叠加层（useHotspotProjection）
 *   4. ★ TransformControls 变换 Gizmo + 属性面板（对标 SuperSplat）
 *
 * ★ v2 改进（对标 SuperSplat）：
 *   - TC 可靠显示：确保加入正确的 THREE.Scene、绑定正确的 canvas DOM
 *   - 选择拾取增强：支持 SplatMesh（屏幕投影兜底）+ 热点按钮直达选中
 *   - 属性面板：右侧详情区显示选中实例的 XYZ 位置 / XYZ 欧拉旋转 / 统一缩放（均可编辑）
 *   - 拖拽实时预览：silent 更新 + 松手 commit（undo 友好）
 *
 * @date 2026-09-12
 */
import React, { useCallback, useRef, useState, useEffect } from 'react';
import { Alert, Empty, Tooltip, message, InputNumber } from 'antd';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { Base3DViewer, type Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { useComposer } from '../store';
import { useSceneInstances, type ModelMetrics } from '../hooks/useSceneInstances';
import { useHotspotProjection } from '../hooks/useHotspotProjection';
import { isStreamInstance } from '../format';
import { TARGET_DISPLAY_HEIGHT_M } from '../types';

/** 画布工具：选择 / 落编号热点 / 落子标注 */
export type CanvasTool = 'select' | 'drop-hotspot' | 'drop-note';

/** TransformControls 模式（对标 SuperSplat：移动 / 旋转 / 缩放） */
export type TransformMode = 'translate' | 'rotate' | 'scale';

/** 变换面板的实时数值（位置 XYZ / 欧拉角 XYZ 度 / 统一缩放） */
interface LiveTransform {
  x: number; y: number; z: number;
  rx: number; ry: number; rz: number;
  s: number;
}

/** Object3D 世界姿态 → 面板数值（欧拉取 THREE 默认 XYZ 序，转度） */
function readLiveTransform(obj: THREE.Object3D): LiveTransform {
  const r = obj.rotation;
  return {
    x: Number(obj.position.x.toFixed(3)),
    y: Number(obj.position.y.toFixed(3)),
    z: Number(obj.position.z.toFixed(3)),
    rx: Number(((r.x * 180) / Math.PI).toFixed(1)),
    ry: Number(((r.y * 180) / Math.PI).toFixed(1)),
    rz: Number(((r.z * 180) / Math.PI).toFixed(1)),
    s: Number(obj.scale.x.toFixed(3)),
  };
}

export function SceneCanvas({
  tool,
  onToolChange,
  viewerRef: externalRef,
  transformMode,
  onTransformModeChange,
}: {
  tool: CanvasTool;
  onToolChange: (t: CanvasTool) => void;
  viewerRef?: React.RefObject<Base3DViewerRef>;
  /** 当前变换模式（平移 / 旋转），仅 select 模式下生效 */
  transformMode?: TransformMode;
  /** 变换模式切换回调 */
  onTransformModeChange?: (mode: TransformMode) => void;
}) {
  const { doc, selectedId, select, setHotspot, addNote, silent, commit } = useComposer();
  const internalRef = useRef<Base3DViewerRef>(null);
  const viewerRef = externalRef ?? internalRef;
  const stageRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // ── TransformControls 状态 ──
  const tcRef = useRef<TransformControls | null>(null);
  const tcAttachedRef = useRef<string | null>(null);
  const draggingRef = useRef(false);
  /** 最近一次命中 Gizmo 手柄的时间戳（画布 click 的点选豁免；时间戳天然自愈不会卡死） */
  const gizmoHitAtRef = useRef(0);
  /** 本次按下后 Gizmo 是否真实移动过（objectChange 触发过）——区分「点击」与「拖拽」，防 commit 污染 undo 栈 */
  const movedRef = useRef(false);
  /** 实时坐标（供属性面板展示和编辑） */
  const [liveCoords, setLiveCoords] = useState<LiveTransform | null>(null);
  /** 编辑中的坐标（InputNumber 未确认前不写入） */
  const [editingCoords, setEditingCoords] = useState<LiveTransform | null>(null);

  // ── 几何度量回填 ──
  const handleModelMetrics = useCallback(
    (instanceId: string, metrics: ModelMetrics) => {
      silent((d) => ({
        ...d,
        instances: d.instances.map((it) => {
          if (it.instanceId !== instanceId) return it;
          const needHeight = !it.fit.modelHeightM;
          const needBottom = typeof it.fit.modelBottomM !== 'number';
          if (it.fit.autoScaled && !needHeight && !needBottom) return it;
          const scale = Math.min(60, Math.max(0.02, TARGET_DISPLAY_HEIGHT_M / Math.max(metrics.heightM, 1e-3)));
          const posY = -metrics.bottomM * scale;
          return {
            ...it,
            transform: {
              ...it.transform,
              scale,
              position: [it.transform.position[0], Number(posY.toFixed(3)), it.transform.position[2]],
            },
            fit: {
              ...it.fit,
              modelHeightM: metrics.heightM,
              modelBottomM: metrics.bottomM,
              autoScaled: true,
            },
          };
        }),
      }));
    },
    [silent],
  );

  const { status, worldToLocal, getObject3D, getMatrix } = useSceneInstances({
    viewerRef,
    ready,
    instances: doc.instances,
    onModelMetrics: handleModelMetrics,
    onError: (id, msg) => setErrors((e) => ({ ...e, [id]: msg })),
  });

  // ★ 投影用完整世界矩阵（含资产基准校正）——与锚点采集 worldToLocal 同源，标注才不偏位
  const pins = useHotspotProjection({ viewerRef, containerRef: stageRef, instances: doc.instances, getMatrix });
  const room = doc.room;
  const effectiveRoomTransform = room?.overrideTransform ?? room?.model.modelTransform;

  // ── TransformControls 生命周期管理 ──
  useEffect(() => {
    if (!ready || !stageRef.current || !viewerRef.current) return;

    const viewer = viewerRef.current;
    const scene = viewer.getScene();
    const camera = viewer.getCamera();
    // ★ 关键修复：必须用 Base3DViewer 内部的 canvas（不是 stageRef div 本身）
    const canvas = stageRef.current.querySelector('canvas') as HTMLCanvasElement | undefined;

    if (!scene || !camera || !canvas) {
      console.warn('[SceneCanvas] ⚠️ TC 初始化条件不足', { scene: !!scene, camera: !!camera, canvas: !!canvas });
      return;
    }

    // 创建 TransformControls（传入正确的 camera 和 canvas DOM）
    const tc = new TransformControls(camera as THREE.Camera, canvas);
    tc.setSize(1.0);
    tc.setSpace('world');

    // ★ three r169+ 的 TransformControls 不再是 Object3D：
    //   可视化 Gizmo 必须通过 getHelper() 取出并加入场景——直接 scene.add(tc) 会
    //   静默失败，这正是此前「Gizmo 一直不显示」的根因。旧版无 getHelper 时兜底加自身。
    const tcHelper = typeof (tc as any).getHelper === 'function'
      ? ((tc as any).getHelper() as THREE.Object3D)
      : (tc as unknown as THREE.Object3D);

    // ★ 只保留三根轴箭头（X红/Y绿/Z蓝），砍掉 XY/YZ/XZ 平面手柄与万能旋转球：
    //   平面手柄视觉噪音大、点击目标重叠易误触——从父节点摘除（渲染器不再绘制，
    //   updateMatrixWorld 对游离对象仅改属性无副作用），拾取也随之失效，一石二鸟。
    const planeKill = new Set(['XY', 'YZ', 'XZ', 'XYZE']);
    const doomed: THREE.Object3D[] = [];
    tcHelper.traverse((o) => { if (planeKill.has(o.name)) doomed.push(o); });
    doomed.forEach((o) => o.parent?.remove(o));

    // ★ Ctrl 按住时启用吸附（行业惯例：Blender/UE/three editor 同款）——
    //   平移 0.5m 一格、旋转 15° 一格、缩放 0.05 一格；松开 Ctrl 恢复自由拖拽。
    const applySnap = (e: KeyboardEvent) => {
      const snap = e.type === 'keydown' && e.ctrlKey;
      try {
        tc.setTranslationSnap(snap ? 0.5 : null);
        tc.setRotationSnap(snap ? THREE.MathUtils.degToRad(15) : null);
        (tc as any).setScaleSnap?.(snap ? 0.05 : null);
      } catch { /* ignore */ }
    };
    window.addEventListener('keydown', applySnap);
    window.addEventListener('keyup', applySnap);

    /** 拖 Gizmo 期间互斥禁用轨道/飞行控制器（否则移动模型的同时相机会跟着转） */
    const setViewerControlsEnabled = (enabled: boolean) => {
      try {
        const oc = viewer.getOrbitControls?.();
        if (oc) oc.enabled = enabled;
      } catch { /* ignore */ }
      try { ((viewer as any).getFlyControls?.() ?? { enabled: false }).enabled = enabled; } catch { /* ignore */ }
    };

    // ★ Gizmo 命中标记：TC 的 gizmo 画在 WebGL 里、没有 DOM，画布 onClick 的
    //   closest('.gizmo') 拦截是无效的。用 TC 的 mouseDown（仅命中手柄时派发）记时间戳，
    //   让随后的 click 跳过点选——否则点一下 Gizmo 空隙会误触发「取消选中/选到别的」。
    //   ★ 用时间戳而非布尔：即使 mouseUp 丢失（指针释放在窗外等），标记也会 300ms 自愈。
    tc.addEventListener('mouseDown', () => { gizmoHitAtRef.current = Date.now(); });

    // ★ 拖拽开始/结束：控制器互斥 + 唤醒动画
    tc.addEventListener('dragging-changed', (event: any) => {
      draggingRef.current = event.value;
      setViewerControlsEnabled(!event.value);
      try { (viewer as any).wakeAnimationLoop?.(); } catch { /* ignore */ }
    });

    // ★ 核心事件：Gizmo 拖拽中——实时静默更新实例变换（位置/完整欧拉/缩放）
    //   ★ 按帧节流：pointermove 触发频率远高于显示器刷新率，逐事件 setState 会让
    //     React 全页重渲染拖慢拖拽（"不丝滑"的主因）。rAF 合并到每帧一次。
    let dragRaf = 0;
    tc.addEventListener('objectChange', () => {
      const id = tcAttachedRef.current;
      if (!id || !draggingRef.current) return;
      const obj = tc.object as unknown as THREE.Object3D;
      if (!obj) return;

      movedRef.current = true;
      if (dragRaf) return;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        const t = readLiveTransform(obj);
        setLiveCoords(t);

        silent((d) => ({
          ...d,
          instances: d.instances.map((it) => {
            if (it.instanceId !== id) return it;
            return {
              ...it,
              transform: {
                ...it.transform,
                position: [t.x, t.y, t.z],
                rotation: [t.rx, t.ry, t.rz],
                scale: t.s,
              },
            };
          }),
        }));
      });
    });

    // ★ 松手兜底：无论 dragging-changed(false) 是否送达（指针窗外释放等异常路径），
    //   mouseup 时拖拽必然已结束 → 复位拖拽标记 + 恢复轨道控制器，杜绝「画布卡死不能转」。
    const handleMouseUp = () => {
      draggingRef.current = false;
      setViewerControlsEnabled(true);
      // 只有真实发生过拖拽（objectChange 触发过）才 commit——普通点击不能污染 undo 栈
      if (!movedRef.current || !tcAttachedRef.current) return;
      movedRef.current = false;
      const id = tcAttachedRef.current;
      const obj = tc.object as unknown as THREE.Object3D;
      if (!obj) return;

      const t = readLiveTransform(obj);
      commit((d) => ({
        ...d,
        instances: d.instances.map((it) => {
          if (it.instanceId !== id) return it;
          return {
            ...it,
            transform: {
              ...it.transform,
              position: [Number(t.x.toFixed(4)), Number(t.y.toFixed(4)), Number(t.z.toFixed(4))],
              rotation: [Number(t.rx.toFixed(2)), Number(t.ry.toFixed(2)), Number(t.rz.toFixed(2))],
              scale: Number(t.s.toFixed(4)),
            },
          };
        }),
      }));
    };

    window.addEventListener('mouseup', handleMouseUp);

    // ★ 自愈兜底：任何新指针交互开始时，若非 Gizmo 拖拽中，强制恢复轨道控制器——
    //   无论哪条异常路径（事件丢失、重载等）把控制器禁用了，下一次交互开始都会自愈，
    //   「画布永久卡死不能转」这一类 bug 从机制上被消灭。
    const onCanvasPointerDown = () => {
      if (!draggingRef.current) setViewerControlsEnabled(true);
    };
    canvas.addEventListener('pointerdown', onCanvasPointerDown);

    // ★ 加入 THREE.Scene（gizmo 可视 helper，见上方 getHelper 说明）
    scene.add(tcHelper);
    tcRef.current = tc;

    console.log('[SceneCanvas] ✅ TransformControls 已创建', { mode: transformMode ?? 'translate' });

    return () => {
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('keydown', applySnap);
      window.removeEventListener('keyup', applySnap);
      canvas.removeEventListener('pointerdown', onCanvasPointerDown);
      if (dragRaf) cancelAnimationFrame(dragRaf);
      try { tc.detach(); } catch { /* ignore */ }
      try { scene.remove(tcHelper); } catch { /* ignore */ }
      try { tc.dispose(); } catch { /* ignore */ }
      tcRef.current = null;
      tcAttachedRef.current = null;
    };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 选中实例变化 → 挂载/卸载 TC ──
  useEffect(() => {
    const tc = tcRef.current;
    if (!tc || !ready) return;

    if (tool !== 'select' || !selectedId) {
      tc.detach();
      tcAttachedRef.current = null;
      setLiveCoords(null);
      return;
    }

    if (tcAttachedRef.current === selectedId) return;

    const obj = getObject3D(selectedId);
    if (!obj) {
      console.warn(`[SceneCanvas] ⚠️ getObject3D("${selectedId}") 返回 null`);
      tc.detach();
      tcAttachedRef.current = null;
      setLiveCoords(null);
      return;
    }

    // 设置变换模式（移动 / 旋转 / 缩放）
    tc.setMode(transformMode ?? 'translate');
    tc.attach(obj);
    tcAttachedRef.current = selectedId;

    // 显示当前变换
    const inst = doc.instances.find((it) => it.instanceId === selectedId);
    if (inst) {
      setLiveCoords({
        x: inst.transform.position[0],
        y: inst.transform.position[1],
        z: inst.transform.position[2],
        rx: inst.transform.rotation[0],
        ry: inst.transform.rotation[1],
        rz: inst.transform.rotation[2],
        s: inst.transform.scale,
      });
    }

    try { (viewerRef.current as any)?.wakeAnimationLoop?.(); } catch { /* ignore */ }
    console.log(`[SceneCanvas] 🎯 TC 已挂载到 "${selectedId}"`, { mode: transformMode });
  }, [selectedId, tool, ready, getObject3D, transformMode, doc.instances]);

  // ── 变换模式切换 ──
  useEffect(() => {
    const tc = tcRef.current;
    if (!tc || !transformMode) return;
    tc.setMode(transformMode);
  }, [transformMode]);

  // ── 快捷键（对标 SuperSplat）：1/2/3 切移动/旋转/缩放，Esc 取消选中 ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // 输入框/文本域里打字时不劫持按键
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;

      if (e.key === 'Escape') {
        select(null);
        return;
      }
      if (tool !== 'select') return;
      if (e.key === '1') onTransformModeChange?.('translate');
      else if (e.key === '2') onTransformModeChange?.('rotate');
      else if (e.key === '3') onTransformModeChange?.('scale');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tool, select, onTransformModeChange]);

  // ── 属性面板：手动编辑变换后应用到实例（blur / Enter 提交，静默无 toast）──
  const applyEditedCoords = useCallback(() => {
    if (!editingCoords || !selectedId) return;
    commit((d) => ({
      ...d,
      instances: d.instances.map((it) => {
        if (it.instanceId !== selectedId) return it;
        return {
          ...it,
          transform: {
            ...it.transform,
            position: [editingCoords.x, editingCoords.y, editingCoords.z],
            rotation: [editingCoords.rx, editingCoords.ry, editingCoords.rz],
            scale: editingCoords.s,
          },
        };
      }),
    }));
    setLiveCoords(editingCoords);
    setEditingCoords(null);
  }, [editingCoords, selectedId, commit]);

  // ── 面板一键贴地：令包围盒底部落到世界 y=0（拖完 Y 轴悬空后的高频补救） ──
  const snapSelectedToGround = useCallback(() => {
    if (!selectedId) return;
    const inst = doc.instances.find((it) => it.instanceId === selectedId);
    if (!inst) return;
    const bottom = inst.fit.modelBottomM;
    const y = bottom != null ? Number((-bottom * inst.transform.scale).toFixed(4)) : 0;
    commit((d) => ({
      ...d,
      instances: d.instances.map((it) =>
        it.instanceId === selectedId
          ? { ...it, transform: { ...it.transform, position: [it.transform.position[0], y, it.transform.position[2]] } }
          : it,
      ),
    }));
    if (bottom != null) {
      message.success(`已贴地：y = ${y}`);
    } else {
      message.info('暂无包围盒数据（模型可能仍在加载），已按 y = 0 粗略落地');
    }
  }, [selectedId, doc.instances, commit]);

  // ── 选择拾取（SplatMesh 兼容）──
  const pickInstanceAt = useCallback((clientX: number, clientY: number): string | null => {
    const viewer = viewerRef.current;
    if (!viewer) return null;

    // 策略 1：pickPoint + 包围盒
    try {
      const pick = viewer.pickPoint(clientX, clientY);
      if (pick) {
        let closestId: string | null = null;
        let closestDist = Infinity;
        for (const inst of doc.instances) {
          const obj = getObject3D(inst.instanceId);
          if (!obj) continue;
          try {
            const box = new THREE.Box3().setFromObject(obj);
            if (box.containsPoint(pick.position)) {
              const dist = box.getCenter(new THREE.Vector3()).distanceTo(pick.position);
              if (dist < closestDist) { closestDist = dist; closestId = inst.instanceId; }
            }
          } catch { /* skip */ }
        }
        if (closestId) return closestId;
      }
    } catch { /* fallback */ }

    // 策略 2：屏幕空间投影
    try {
      const camera = viewer.getCamera();
      const canvasEl = stageRef.current?.querySelector('canvas') as HTMLCanvasElement | null;
      if (camera && canvasEl) {
        const rect = canvasEl.getBoundingClientRect();
        const perspCamera = camera instanceof THREE.PerspectiveCamera ? camera : null;
        let bestId: string | null = null;
        let bestDist = Infinity;

        for (const inst of doc.instances) {
          const obj = getObject3D(inst.instanceId);
          if (!obj) continue;
          try {
            const box = new THREE.Box3().setFromObject(obj);
            const center = box.getCenter(new THREE.Vector3());
            center.project(camera);
            const sx = (center.x * 0.5 + 0.5) * rect.width + rect.left;
            const sy = (-center.y * 0.5 + 0.5) * rect.height + rect.top;
            const dist = Math.hypot(sx - clientX, sy - clientY);
            let threshold = 100;
            if (perspCamera) {
              const size = box.getSize(new THREE.Vector3());
              const edge = Math.max(size.x, size.y, size.z);
              threshold = Math.max(threshold, (edge / camera.position.distanceTo(center)) * perspCamera.fov * rect.height / 90);
            }
            if (dist < threshold && dist < bestDist) { bestDist = dist; bestId = inst.instanceId; }
          } catch { /* skip */ }
        }
        if (bestId) return bestId;
      }
    } catch { /* fallback */ }

    // 策略 3：唯一实例兜底
    const loaded = doc.instances.filter((it) => getObject3D(it.instanceId));
    if (loaded.length === 1) return loaded[0].instanceId;
    return null;
  }, [viewerRef, doc.instances, getObject3D]);

  const handleStageClick = useCallback(
    (e: React.MouseEvent) => {
      if (tool === 'select') {
        // 本次点击来自 Gizmo 手柄（300ms 内命中过）→ 不是点选，直接豁免（时间戳自愈不卡死）
        if (Date.now() - gizmoHitAtRef.current < 300) {
          gizmoHitAtRef.current = 0;
          return;
        }
        const target = e.target as HTMLElement;
        // 热点按钮自带 stopPropagation；面板已 stopPropagation，这里只兜底
        if (target?.closest('.sc-pin, .sc-transform-panel')) return;

        const pickedId = pickInstanceAt(e.clientX, e.clientY);
        if (pickedId) {
          select(pickedId);
        } else {
          select(null);
        }
        return;
      }

      // ── 落热点 / 落标注 ──
      // ★ v3 判定：点击射线 ∩ 各商品世界包围盒——不依赖 pickPoint。
      //   原因：pickPoint 的 GPU 深度拾取对 Spark 高斯常失效，回退只对空间底模求交，
      //   返回的是房间表面点 → "明明点了鱼却说不在商品上"（实测两次翻车）。
      //   射线最近命中的商品即目标；锚点 = 射线与该商品包围盒的交点（转局部坐标）。
      const viewer = viewerRef.current;
      const camera = viewer?.getCamera();
      const canvasEl = stageRef.current?.querySelector('canvas') as HTMLCanvasElement | null;
      if (!viewer || !camera || !canvasEl) return;
      const rect = canvasEl.getBoundingClientRect();
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(
        new THREE.Vector2(
          ((e.clientX - rect.left) / rect.width) * 2 - 1,
          -((e.clientY - rect.top) / rect.height) * 2 + 1,
        ),
        camera as THREE.Camera,
      );

      let targetId: string | null = null;
      let anchorWorld: THREE.Vector3 | null = null;
      let bestT = Infinity;
      for (const inst of doc.instances) {
        const obj = getObject3D(inst.instanceId);
        if (!obj) continue;
        try {
          const box = new THREE.Box3().setFromObject(obj);
          if (box.isEmpty()) continue;
          const hit = raycaster.ray.intersectBox(box, new THREE.Vector3());
          if (!hit) continue;
          const t = hit.distanceTo(raycaster.ray.origin);
          if (t < bestT) {
            bestT = t;
            targetId = inst.instanceId;
            anchorWorld = hit;
          }
        } catch { /* 跳过包围盒异常的实例 */ }
      }

      if (!targetId || !anchorWorld) {
        message.warning('点击位置不在任何商品本体上，请对准商品再落点');
        return;
      }

      // 点中的商品 ≠ 当前选中 → 自动切换选中（所见即所得）
      if (targetId !== selectedId) {
        select(targetId);
        message.info(`已自动选中「${doc.instances.find((it) => it.instanceId === targetId)?.alias ?? targetId}」`);
      }

      // 锚点精修：网格族与实例自身 mesh 精确求交（真正贴在表面）；高斯族无三角面，保留包围盒交点
      const targetObj = getObject3D(targetId);
      if (targetObj) {
        try {
          const meshHits = raycaster.intersectObject(targetObj, true);
          if (meshHits.length > 0) anchorWorld = meshHits[0].point;
        } catch { /* 高斯族射线求交不支持，保留包围盒交点 */ }
      }

      const local = worldToLocal(targetId, anchorWorld);
      if (!local) return;
      const anchor: [number, number, number] = [local.x, local.y, local.z];
      const targetAlias = doc.instances.find((it) => it.instanceId === targetId)?.alias ?? '';
      if (tool === 'drop-hotspot') {
        setHotspot(targetId, anchor);
        message.success(`编号热点已锚定到「${targetAlias}」`);
        onToolChange('select');
      } else {
        const inst = doc.instances.find((it) => it.instanceId === targetId);
        addNote(targetId, `标注 ${(inst?.notes.length ?? 0) + 1}`, anchor);
        message.success(`子标注已添加到「${targetAlias}」`);
      }
    },
    [tool, selectedId, viewerRef, worldToLocal, setHotspot, addNote, doc.instances, onToolChange, select],
  );

  // ── 当前选中的实例（供属性面板使用）──
  const selectedInstance = selectedId ? doc.instances.find((it) => it.instanceId === selectedId) : null;
  const displayCoords = editingCoords ?? liveCoords;

  if (!room) {
    return (
      <div className="sc-stage sc-stage--empty">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span>
              还没有空间底模
              <br />
              <span style={{ fontSize: 12, color: '#8c8c8c' }}>
                在左栏「空间底模」里从模型库选一个（sog / splat / spz / glb 皆可），中栏才会出现可编排的空间
              </span>
            </span>
          }
        />
      </div>
    );
  }

  return (
    <div className="sc-stage">
      <div ref={stageRef} className="sc-stage__viewport" onClick={handleStageClick}>
        <Base3DViewer
          key={room.model.url}
          ref={viewerRef}
          modelUrl={room.model.url}
          modelFormat={room.model.format}
          isStreaming={isStreamInstance(room.model)}
          modelTransform={effectiveRoomTransform}
          showTitle={false}
          showStats={false}
          showControlsHint={false}
          autoRotate={false}
          backgroundColor="#111425"
          enableControls={tool === 'select'}
          height="100%"
          onLoadComplete={() => { setReady(true); setLoadError(null); }}
          onError={(err) => setLoadError(err?.message || '空间底模加载失败')}
        />

        {/* 热点叠加层 */}
        <div className="sc-pins">
          {doc.instances.map((inst) => {
            const pos = pins[inst.instanceId];
            if (!inst.hotspot || !pos || !pos.visible) return null;
            const active = inst.instanceId === selectedId;
            const failed = status[inst.instanceId] === 'error' || !!errors[inst.instanceId];
            return (
              <Tooltip key={inst.instanceId} title={`${inst.alias}${failed ? '（模型加载失败）' : ''}`}>
                <button
                  type="button"
                  className={`sc-pin${active ? ' is-active' : ''}${failed ? ' is-error' : ''}`}
                  style={{ left: pos.x, top: pos.y }}
                  onClick={(e) => { e.stopPropagation(); select(inst.instanceId); }}
                >
                  {String(inst.hotspot.seq).padStart(2, '0')}
                </button>
              </Tooltip>
            );
          })}
        </div>

        {tool !== 'select' && <div className="sc-stage__crosshair" />}

        {/* ★ 变换 HUD（底部单行：位置 X/Y/Z · 旋转 X/Y/Z · 缩放 S · 贴地；键入/失焦即改） */}
        {selectedInstance && displayCoords && tool === 'select' && (
          <div className="sc-transform-panel" onClick={(e) => e.stopPropagation()}>
            <span className="sc-transform-panel__glabel">位置</span>
            {(['x', 'y', 'z'] as const).map((axis) => (
              <span className="sc-transform-panel__cell" key={axis}>
                <span className={`sc-transform-panel__axis-label sc-transform-panel__axis-label--${axis}`}>
                  {axis.toUpperCase()}
                </span>
                <InputNumber
                  size="small"
                  controls={false}
                  value={editingCoords?.[axis] ?? displayCoords[axis]}
                  step={0.1}
                  onChange={(v) => setEditingCoords((prev) => ({ ...prev ?? displayCoords!, [axis]: v ?? 0 }))}
                  onPressEnter={applyEditedCoords}
                  onBlur={applyEditedCoords}
                />
              </span>
            ))}

            <span className="sc-transform-panel__divider" />
            <span className="sc-transform-panel__glabel">旋转</span>
            {([
              ['rx', 'x'],
              ['ry', 'y'],
              ['rz', 'z'],
            ] as const).map(([key, axis]) => (
              <span className="sc-transform-panel__cell" key={key}>
                <span className={`sc-transform-panel__axis-label sc-transform-panel__axis-label--${axis}`}>
                  {axis.toUpperCase()}
                </span>
                <InputNumber
                  size="small"
                  controls={false}
                  value={editingCoords?.[key] ?? displayCoords[key]}
                  step={5}
                  min={-3600}
                  max={3600}
                  onChange={(v) => setEditingCoords((prev) => ({ ...prev ?? displayCoords!, [key]: v ?? 0 }))}
                  onPressEnter={applyEditedCoords}
                  onBlur={applyEditedCoords}
                />
              </span>
            ))}

            <span className="sc-transform-panel__divider" />
            <span className="sc-transform-panel__glabel">缩放</span>
            <span className="sc-transform-panel__cell">
              <span className="sc-transform-panel__axis-label sc-transform-panel__axis-label--s">S</span>
              <InputNumber
                size="small"
                controls={false}
                value={editingCoords?.s ?? displayCoords.s}
                step={0.05}
                min={0.01}
                max={60}
                onChange={(v) => setEditingCoords((prev) => ({ ...prev ?? displayCoords!, s: v ?? 1 }))}
                onPressEnter={applyEditedCoords}
                onBlur={applyEditedCoords}
              />
            </span>

            <button
              type="button"
              className="sc-transform-panel__ground"
              title="一键贴地：包围盒底部落到 y=0"
              onClick={snapSelectedToGround}
            >
              贴地
            </button>
          </div>
        )}
      </div>

      {/* ★ 错误提示 */}
      {(loadError || Object.keys(errors).length > 0) && (
        <div className="sc-stage__alerts">
          {loadError && <Alert type="error" showIcon message={`空间底模加载失败：${loadError}`} />}
          {Object.entries(errors).map(([id, msg]) => (
            <Alert key={id} type="warning" showIcon message={`${doc.instances.find((it) => it.instanceId === id)?.alias ?? id}：${msg}`} />
          ))}
        </div>
      )}
    </div>
  );
}
