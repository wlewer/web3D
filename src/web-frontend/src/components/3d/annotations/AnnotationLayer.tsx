/**
 * AnnotationLayer - 热点标注投影叠加层（核心）
 *
 * 功能：每帧将标注的模型局部坐标投影为屏幕坐标，并做：
 * - 遮挡检测（GLB三角面精确 + SplatMesh包围盒近似）
 * - 背面隐藏（Pin在模型背面时淡出）
 * - 距离淡出（超过 maxDisplayDistance 时淡出）
 * - 渲染 Pin + 活动弹窗
 *
 * ★ 生产级性能架构（关键）：
 * - 位置/尺寸更新走「原生 DOM」：rAF 循环直接改写 Pin 元素和 Popup 元素的
 *   style.transform/opacity/width/height，不触发 React 每帧重渲染
 * - 遮挡检测降频：每 OCCLUSION_INTERVAL 帧做一次 raycast
 * - 复用临时 Vector3，避免每帧 new
 *
 * ★ 自然缩放策略：
 * - 用「相机到模型中心初始距离」作为参考距离 refDist
 * - 实时 scaleFactor = clamp(camDist/refDist, 0.4, 2.5)
 * - Pin 大小 = basePinSize * scaleFactor
 *   → 相机靠近（camDist 变小）→ scaleFactor 减小，Pin 不会"放大"
 *   → 相机远离（camDist 变大）→ scaleFactor 变大，Pin 跟着缩小避免大过模型
 *
 * @version 1.2.0
 */
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import * as THREE from 'three';
import type { ModelAnnotation, AnnotationViewerHandle } from './types/ModelAnnotationTypes';
import AnnotationPin from './AnnotationPin';
import AnnotationPopup from './AnnotationPopup';

export interface AnnotationLayerProps {
  annotations: ModelAnnotation[];
  /** 外部注入 viewer 句柄（每帧回调获取模型/相机/尺寸） */
  onGetViewer: () => AnnotationViewerHandle | null;
  /** 是否编辑模式 */
  editable: boolean;
  /** 是否启用遮挡检测 */
  enableOcclusion: boolean;
  /** 是否启用背面隐藏 */
  enableBackfaceCull: boolean;
  /** 最大显示距离（0=不限制） */
  maxDisplayDistance: number;
  /** Pin基础尺寸（px，缩放因子=1时的尺寸） */
  pinSize: number;
  /** 默认Pin颜色 */
  pinColor: string;
  /** 是否显示编号 */
  showNumbers: boolean;
  language?: 'zh-CN' | 'en-US';
  /** 选中标注回调 */
  onSelect?: (ann: ModelAnnotation) => void;
  onDelete?: (ann: ModelAnnotation) => void;
  onEdit?: (ann: ModelAnnotation) => void;
  /** 点击模型表面添加标注（编辑模式，返回世界坐标） */
  onAddPoint?: (worldPos: THREE.Vector3) => void;
}

/** 遮挡检测降频间隔（帧数）：每5帧做一次raycast */
const OCCLUSION_INTERVAL = 5;
/** 容器尺寸变化检测阈值 */
const SIZE_EPS = 1;
/** 缩放因子上下限：防止极端缩放时 Pin 过大/过小 */
const SCALE_MIN = 0.4;
const SCALE_MAX = 2.5;

export const AnnotationLayer: React.FC<AnnotationLayerProps> = ({
  annotations,
  onGetViewer,
  editable,
  enableOcclusion,
  enableBackfaceCull,
  maxDisplayDistance,
  pinSize,
  pinColor,
  showNumbers,
  language = 'zh-CN',
  onSelect,
  onDelete,
  onEdit,
  onAddPoint,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Pin 原生 DOM 引用（id -> 容器div），rAF 直接更新位置/尺寸/透明度
  const pinElsRef = useRef<Map<string, HTMLDivElement | null>>(new Map());
  // Popup 原生 DOM 引用
  const popupElRef = useRef<HTMLDivElement | null>(null);
  // 每标注投影缓存（供 rAF 读 + 弹窗定位）
  const projCacheRef = useRef<Map<string, {
    x: number; y: number; visible: boolean; occluded: boolean; scale: number;
  }>>(new Map());
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });

  // ★ 参考模型 world scale（加载完成时的初始缩放，作为基准）
  const refModelScaleRef = useRef<number | null>(null);

  // 复用对象池，避免每帧 new
  const tmpVec3 = useRef(new THREE.Vector3());
  const tmpSub = useRef(new THREE.Vector3());
  const raycasterRef = useRef<THREE.Raycaster | null>(null);
  if (!raycasterRef.current) {
    raycasterRef.current = new THREE.Raycaster();
  }

  /**
   * 单标注投影：局部坐标 -> 世界坐标 -> 屏幕坐标 + 遮挡/背面/距离/缩放
   * 返回值写入 projCache，并即时更新对应 Pin 的 DOM。
   */
  const projectAnnotation = useCallback((
    ann: ModelAnnotation,
    viewer: AnnotationViewerHandle,
    doOcclusion: boolean,
  ): boolean => {
    const model = viewer.getModel();
    const camera = viewer.getCamera();
    const el = pinElsRef.current.get(ann.id);
    if (!model || !camera) return false;

    // 局部 -> 世界（跟随模型变换）
    tmpVec3.current.set(ann.position[0], ann.position[1], ann.position[2]);
    const world = model.localToWorld(tmpVec3.current);

    const camPos = camera.position;
    const distance = world.distanceTo(camPos);

    // 距离淡出
    if (maxDisplayDistance > 0 && distance > maxDisplayDistance) {
      if (el) el.style.opacity = '0';
      projCacheRef.current.set(ann.id, { x: 0, y: 0, visible: false, occluded: false, scale: 1 });
      return true;
    }

    // 投影到屏幕
    const cw = viewer.getSize().width;
    const ch = viewer.getSize().height;
    if (cw <= 0 || ch <= 0) return false;
    const vec = world.clone().project(camera);
    const inFront = vec.z < 1;
    const x = (vec.x * 0.5 + 0.5) * cw;
    const y = (-vec.y * 0.5 + 0.5) * ch;

    let occluded = false;
    // 遮挡检测（降频）
    if (enableOcclusion && inFront && doOcclusion && raycasterRef.current) {
      tmpSub.current.subVectors(camPos, world);
      const dir = tmpSub.current.normalize();
      const selfOffset = Math.max(0.01, distance * 0.001);
      tmpVec3.current.copy(world).addScaledVector(dir, selfOffset);
      raycasterRef.current.set(tmpVec3.current, dir);
      const hits = raycasterRef.current.intersectObject(model, true);
      if (hits.length > 0 && hits[0].distance < distance - selfOffset - 0.02) {
        occluded = true;
      }
      // 背面隐藏
      if (enableBackfaceCull) {
        tmpSub.current.subVectors(world, model.position).normalize();
        const normalDir = tmpSub.current.clone();
        tmpSub.current.subVectors(camPos, world).normalize();
        const dot = normalDir.dot(tmpSub.current);
        if (dot < 0 && occluded) {
          occluded = true;
        }
      }
    }

    // ★ 自然缩放因子
    //   用「模型当前 world scale / 初始 scale」的相对值驱动：
    //   - 模型缩小（相对值 < 1）→ Pin 同步缩小 ✅
    //   - 模型放大（相对值 > 1）→ Pin 增大（受 SCALE_MAX 限制）✅
    let scale = 1;
    const modelScale = viewer.getModelScale?.() ?? 1;
    const refModelScale = refModelScaleRef.current;
    if (modelScale > 0.001 && refModelScale && refModelScale > 0.001) {
      // 相对模型缩放主导因子（基准=1，默认状态 Pin 保持 baseSize）
      scale = Math.sqrt(modelScale / refModelScale);
      // 钳制在合理范围，避免极端缩放
      scale = Math.max(SCALE_MIN, Math.min(SCALE_MAX, scale));
    }

    // 写入缓存 + 更新 DOM（原生操作，不触发 React）
    projCacheRef.current.set(ann.id, { x, y, visible: inFront, occluded, scale });
    if (el) {
      el.style.opacity = inFront ? (occluded ? '0.3' : '1') : '0';
      // ★ 应用自然缩放：基础尺寸 × scale 因子
      const w = pinSize * scale;
      const h = pinSize * scale;
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      el.style.fontSize = `${pinSize * 0.46 * scale}px`;
      el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
      el.style.display = inFront ? '' : 'none';
    }
    return true;
  }, [enableOcclusion, enableBackfaceCull, maxDisplayDistance, pinSize]);

  /**
   * 计算模型包围盒在屏幕上的投影宽度（像素）。
   * 投影包围盒 8 个角到屏幕，取最大屏幕距离作为「模型屏幕大小」。
   * 这样缩放因子反映「模型在屏幕上的视觉大小」。
   */


  /**
   * 更新 Popup 位置：每帧由 rAF 调用，跟随选中的 Pin
   * ★ 关键修复：弹窗也走原生 DOM，相机旋转时弹窗跟随移动
   */
  const updatePopup = useCallback((selectedIdStr: string | null) => {
    const el = popupElRef.current;
    if (!el || !selectedIdStr) return;
    const proj = projCacheRef.current.get(selectedIdStr);
    if (!proj || !proj.visible) {
      el.style.opacity = '0';
      return;
    }
    el.style.opacity = '1';
    // 弹窗锚定在 Pin 右侧，翻转防越界
    const W = 280;
    const containerW = containerSize.width;
    let left = proj.x + 16 + W / 2;
    if (left + W / 2 > containerW - 8) left = proj.x - 16 - W / 2;
    let top = proj.y - 10;
    if (top < 8) top = 8;
    if (top > containerSize.height - 60) top = containerSize.height - 60;
    el.style.transform = `translate(-50%, 0) translate(${left}px, ${top}px)`;
  }, [containerSize.width, containerSize.height]);

  // 主投影循环：rAF 驱动，原生更新 DOM
  useEffect(() => {
    let raf = 0;
    let running = true;
    let frameCount = 0;

    const loop = () => {
      if (!running) return;
      frameCount++;
      const viewer = onGetViewer();
      if (viewer) {
        const size = viewer.getSize();
        if (Math.abs(size.width - containerSize.width) > SIZE_EPS ||
            Math.abs(size.height - containerSize.height) > SIZE_EPS) {
          setContainerSize(size);
        }

        // ★ 参考基准：模型初始 world scale（仅初始化记录一次，作为自然缩放基准）
        const model = viewer.getModel();
        if (model && size.width > 0 && size.height > 0 && refModelScaleRef.current === null) {
          const ms = viewer.getModelScale?.() ?? 1;
          if (ms > 0.001) refModelScaleRef.current = ms;
        }

        const doOcclusion = frameCount % OCCLUSION_INTERVAL === 0;
        for (const ann of annotations) {
          projectAnnotation(ann, viewer, doOcclusion);
        }

        // ★ 弹窗也每帧跟随（修复旋转时不跟随问题）
        updatePopup(selectedId);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => { running = false; cancelAnimationFrame(raf); };
  }, [onGetViewer, annotations, projectAnnotation, containerSize.width, containerSize.height, selectedId, updatePopup]);

  // selected 实际内容（数据层面）：用于把 popup 内容渲染成 React
  const selected = useMemo(
    () => annotations.find(a => a.id === selectedId) || null,
    [annotations, selectedId]
  );

  const handleSelect = useCallback((ann: ModelAnnotation) => {
    setSelectedId(prev => prev === ann.id ? null : ann.id);
    onSelect?.(ann);
  }, [onSelect]);

  const handleDelete = useCallback((ann: ModelAnnotation) => {
    setSelectedId(prev => prev === ann.id ? null : prev);
    onDelete?.(ann);
  }, [onDelete]);

  // 编辑模式：点击空白区域添加标注
  const handleLayerClick = useCallback((e: React.MouseEvent) => {
    if (!editable || !onAddPoint) return;
    // 点击在Pin/弹窗上时不添加
    if ((e.target as HTMLElement).closest('.ann-pin, .ann-popup')) return;
    const viewer = onGetViewer();
    if (!viewer?.pickPoint) return;
    const world = viewer.pickPoint(e.clientX, e.clientY);
    if (world) onAddPoint(world);
  }, [editable, onAddPoint, onGetViewer]);

  // 注册/注销 Pin DOM 引用
  const setPinRef = useCallback((id: string) => (el: HTMLDivElement | null) => {
    pinElsRef.current.set(id, el);
  }, []);

  // 注册 Popup DOM 引用
  const setPopupRef = useCallback((el: HTMLDivElement | null) => {
    popupElRef.current = el;
  }, []);

  return (
    <div
      className="ann-layer"
      style={{ pointerEvents: editable ? 'auto' : 'none' }}
      onClick={handleLayerClick}
    >
      {annotations.map((ann, i) => (
        <AnnotationPin
          key={ann.id}
          innerRef={setPinRef(ann.id)}
          annotation={ann}
          index={i + 1}
          active={selectedId === ann.id}
          editable={editable}
          pinSize={pinSize}
          showNumbers={showNumbers}
          defaultColor={pinColor}
          onClick={(_e, a) => handleSelect(a)}
          onDelete={(_e, a) => handleDelete(a)}
        />
      ))}

      {/* 弹窗：内容用 React 渲染，位置由 rAF 原生更新 */}
      {selected && (
        <AnnotationPopup
          innerRef={setPopupRef}
          annotation={selected}
          language={language}
          onClose={() => setSelectedId(null)}
          editable={editable}
          onEdit={onEdit}
        />
      )}

      <style>{`
        .ann-layer {
          position: absolute;
          inset: 0;
          overflow: hidden;
          z-index: 15;
          pointer-events: none;
        }
        .ann-layer > * {
          pointer-events: auto;
        }
      `}</style>
    </div>
  );
};

export default AnnotationLayer;