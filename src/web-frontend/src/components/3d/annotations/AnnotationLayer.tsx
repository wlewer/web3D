/**
 * AnnotationLayer - 热点标注投影叠加层（核心）
 *
 * 功能：每帧将标注的模型局部坐标投影为屏幕坐标，并做：
 * - 遮挡检测（GLB三角面精确 + SplatMesh包围盒近似）
 * - 背面隐藏（Pin在模型背面时淡出）
 * - 距离淡出（超过 maxDisplayDistance 时淡出）
 * - ★ 多级 LOD（PH3-A）：标注级 minDist/maxDist 优先于全局 maxDisplayDistance，
 *   配合 level 实现「远看楼栋铭牌、近看设备标注」（老数据零回归）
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
 * @version 1.3.0
 */
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import * as THREE from 'three';
import type { ModelAnnotation, AnnotationViewerHandle, PickResult } from './types/ModelAnnotationTypes';

/**
 * ★ Popup 默认 3D 偏移（模型局部坐标）
 *   pin 在 (px,py,pz) 时，popup 默认住 (px+0.5, py+0.3, pz) → "右上一点"在 3D 空间。
 *   相机绕到背后时 popup 自动移到模型另一侧（parallax 正确）。
 *   也可由各标注覆盖 popupOffset 字段单独设置。
 */
const POPUP_DEFAULT_OFFSET: [number, number, number] = [0.5, 0.3, 0];
import AnnotationPin from './AnnotationPin';
import AnnotationPopup from './AnnotationPopup';
import { getAnnotationRenderer, type AnnotationRenderContext } from './registry';
import { isScreenInViewport, CULL_MARGIN_DEFAULT } from './perfCulling';
import { applyOpacity, applyAnim, animClassOf, setGeoScale } from './annotationVisual';
import { useEditorStore } from './editor/editorStore';
import { NorthGizmo } from './NorthGizmo';
import type { Language } from '@/i18n';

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
  language?: Language;
  /** 选中标注回调 */
  onSelect?: (ann: ModelAnnotation) => void;
  onDelete?: (ann: ModelAnnotation) => void;
  onEdit?: (ann: ModelAnnotation) => void;
  /** 点击模型表面添加标注（编辑模式，返回世界坐标 + 可选表面法线） */
  onAddPoint?: (pick: PickResult) => void;
  /** ★ G：媒体标注 8 角点选择框拖拽缩放（实时更新 mediaWidth/mediaHeight） */
  onResizeMedia?: (annId: string, w: number, h: number) => void;
  onResizeStart?: (annId: string) => void;
  onResizeEnd?: (annId: string) => void;
  /** ★ C：媒体卡整体拖拽移动（Pin 触发，Layer 透传给 EditorCanvas 用 handle 换算） */
  onMoveStart?: (annId: string, startPos: [number, number, number]) => void;
  onMoveDelta?: (annId: string, startPos: [number, number, number], dx: number, dy: number) => void;
  onMoveEnd?: (annId: string) => void;
  /** ★ 世界坐标大屏缩放回调（start 前存 undo 快照，resize 传新设计宽/高，end 提交快照） */
  onResizeStartScreen?: (annId: string) => void;
  onResizeScreen?: (annId: string, width: number, height: number) => void;
  onResizeEndScreen?: (annId: string) => void;
}

/** 遮挡检测降频间隔（帧数）：每5帧做一次raycast */
const OCCLUSION_INTERVAL = 5;
/** 容器尺寸变化检测阈值 */
const SIZE_EPS = 1;
/** 缩放因子上下限：防止极端缩放时 Pin 过大/过小 */
const SCALE_MIN = 0.15;
const SCALE_MAX = 3.0;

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
  onResizeMedia,
  onResizeStart,
  onResizeEnd,
  onMoveStart,
  onMoveDelta,
  onMoveEnd,
  onResizeStartScreen,
  onResizeScreen,
  onResizeEndScreen,
}) => {
  // ★ 语言取自 store（与编辑器一致）；仅读取，不触发渲染订阅层级问题（Layer 不在 schema 加载链，import 不闭环）
  const isZh = useEditorStore((s) => s.isZh);
  // ★ selectedId = 「主选」（弹窗/属性面板跟随的那一项）；selectedIds = 完整选中集合。
  //   多选时两者并存：主选负责 popup/面板，集合负责画布上「谁可交互」。
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const setSelectedIds = useEditorStore((s) => s.setSelectedIds);
  const selectedIds = useEditorStore((s) => s.selectedIds);
  // ★ 地理配准比例（米/模型单位）：本层是渲染链上唯一可合法订阅 store 的一方，
  //   读出来后经 annotationVisual 单向传给渲染器（渲染器拿不到 ctx，也不可 import store）。
  const modelGeoScale = useEditorStore((s) => s.modelGeo?.scale);
  useEffect(() => { setGeoScale(modelGeoScale ?? 1); }, [modelGeoScale]);
  // Pin 原生 DOM 引用（id -> 容器div），rAF 直接更新位置/尺寸/透明度
  const pinElsRef = useRef<Map<string, HTMLDivElement | null>>(new Map());
  // Popup 原生 DOM 引用
  const popupElRef = useRef<HTMLDivElement | null>(null);
  /** ★ SVG 连杆线 DOM 引用（rAF 直接更新 d 属性） */
  const connectorPathRef = useRef<SVGPathElement | null>(null);
  // ★ 矩形热点 DOM 引用（id -> 容器div），rAF 直接更新位置/尺寸/透明度
  const rectElsRef = useRef<Map<string, HTMLDivElement | null>>(new Map());
  // ★ 外部注册渲染器（P2 渲染注册表）的 DOM 引用（id -> 外层定位div），rAF 原生更新 transform/opacity
  const extElsRef = useRef<Map<string, HTMLDivElement | null>>(new Map());
  /**
   * ★ 关键设计（popup 永远可见，CSS 卡片 + 3D 锚点）：
   * - popupX/popupY：popup 3D 锚点（pin 模型局部 + popupOffset）的屏幕投影。
   *   旋转相机时 popup 屏幕位置 parallax 正确（转 90° 后 popup 自然滑到模型另一侧）。
   * - popupBehind：popup 锚点是否在相机背后（背面）。仅用作 CSS className 视觉提示（虚线边框+淡色），**绝不用于隐藏**。
   * - popupOccluded：popup 锚点被模型挡住的判定（独立 raycast）→ 降透到 0.15 给出"卡片在塔背后"感觉。
   * - popupVisible：是否真正在视口显示。由 pin 距离 LOD 决定（pin 都不显示了 popup 就不显示）。
   *   背面/遮挡只改透明度，**不再隐藏**。修掉"旋转后整个 popup 消失"的体验断崖。
   */
  const projCacheRef = useRef<Map<string, {
    x: number; y: number; visible: boolean; occluded: boolean; scale: number;
    popupX: number; popupY: number;
    popupVisible: boolean; popupOccluded: boolean; popupBehind: boolean; popupDist: number;
    // ★ 媒体卡当前屏幕宽高（用于把 popup 推到媒体卡外避免遮挡主体）
    mediaW: number; mediaH: number;
  }>>(new Map());
  // ★ 容器尺寸 ref（rAF 内部读取用）—— 不让容器尺寸变化触发 rAF effect 重启/React 重渲染
  const containerSizeRef = useRef({ width: 0, height: 0 });

  // ★ 参考模型 world scale（加载完成时的初始缩放，作为基准）
  const refModelScaleRef = useRef<number | null>(null);
  // ★ 参考相机距离（首次投影时记录，作为"近大远小"缩放基准）
  const refDistRef = useRef<number>(0);

  // ★ rAF 内部读取用 ref：selectedId / annotations 等"频繁变更但不影响 rAF 本身"的
  //   数据走 ref 通道，避免引发 useEffect 重启 → 避免 rAF 1 帧静默 gap 引起的"看不见的卡顿"
  const selectedIdRef = useRef<string | null>(null);
  /** ★ 选中集合 ref：rAF 内判断「选中卡最小尺寸保底」用（避免选中态变化重启 rAF 循环） */
  const selectedIdsRef = useRef<Set<string>>(new Set());
  /** ★ 已挂到 DOM 上的动画 class（id → class）：rAF 每帧跑，只在变化时改，避免 classList 抖动 */
  const animAppliedRef = useRef<Map<string, string>>(new Map());
  const annotationsRef = useRef<ModelAnnotation[]>([]);
  useEffect(() => { selectedIdRef.current = selectedId; }, [selectedId]);
  /**
   * ★ 主选（selectedId）与选中集合（selectedIds）的收敛器。
   *   集合是唯一真源（Ctrl+A 全选、Esc 清空、外部面板改选中都只动集合），
   *   本层本地的 selectedId 必须跟上，否则会出现「Ctrl+A 后属性面板空白」「Esc 后主选残留」。
   *   - 集合为空 → 清主选（对应 Esc / 取消选中）
   *   - 主选不在集合内 → 取集合第一个（对应 Ctrl+A / 外部改选中）
   *   - 主选在集合内 → 不动（对应正常点选 / Shift 多选，避免来回抖动）
   */
  useEffect(() => {
    if (selectedIds.size === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !selectedIds.has(selectedId)) {
      setSelectedId([...selectedIds][0] ?? null);
    }
  }, [selectedIds, selectedId]);
  useEffect(() => { selectedIdsRef.current = selectedIds; }, [selectedIds]);
  useEffect(() => { annotationsRef.current = annotations; }, [annotations]);

  // ★ 复用对象池，避免每帧 new
  const tmpVec3 = useRef(new THREE.Vector3());
  const tmpSub = useRef(new THREE.Vector3());
  const raycasterRef = useRef<THREE.Raycaster | null>(null);
  if (!raycasterRef.current) {
    raycasterRef.current = new THREE.Raycaster();
  }

  /**
   * 写 projCache（popup 永远不因背面/遮挡消失——只受 pin 距离 LOD 控制可见性）。
   * - 旋转模型时 popup 始终在屏幕上、屏幕坐标由 3D 锚点决定（parallax 正确）。
   * - 背面/遮挡只影响 popup 视觉透明度（0.7 / 0.15），绝不影响可见性。
   */
  const setProjCache = useCallback((
    annId: string,
    full: {
      x: number; y: number; visible: boolean; occluded: boolean; scale: number;
      popupX: number; popupY: number; popupOccluded: boolean; popupBehind: boolean; popupDist: number;
      mediaW: number; mediaH: number;
    },
    popupVisible: boolean,
  ) => {
    projCacheRef.current.set(annId, { ...full, popupVisible });
  }, []);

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

    // ★ 多级 LOD 显隐：标注级 minDist/maxDist 优先，回退全局 maxDisplayDistance
    //   - ann.maxDist > 0 → 用它覆盖全局上限；否则回退全局（0=不限制）
    //   - ann.minDist > 0 → 相机太近时隐藏（大类铭牌消失，配合 level 近看设备）
    //   老数据无 minDist/maxDist → 行为与旧版完全一致（零回归）
    const lodMax = ann.maxDist && ann.maxDist > 0
      ? ann.maxDist
      : (maxDisplayDistance > 0 ? maxDisplayDistance : Infinity);
    const lodMin = ann.minDist && ann.minDist > 0 ? ann.minDist : 0;
    if (distance > lodMax || distance < lodMin) {
      if (el) el.style.opacity = '0';
      setProjCache(ann.id, { x: 0, y: 0, visible: false, occluded: false, scale: 1, popupX: 0, popupY: 0, popupOccluded: false, popupBehind: false, popupDist: distance, mediaW: 0, mediaH: 0 }, false);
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

    // ★ Phase 5：视口裁剪——背面或超出视口(含边距)直接隐藏，跳过遮挡 raycast 与弹窗计算
    if (!inFront || !isScreenInViewport(x, y, cw, ch, CULL_MARGIN_DEFAULT)) {
      setProjCache(ann.id, { x: 0, y: 0, visible: false, occluded: false, scale: 1, popupX: 0, popupY: 0, popupOccluded: false, popupBehind: false, popupDist: distance, mediaW: 0, mediaH: 0 }, false);
      if (el) { el.style.opacity = '0'; el.style.display = 'none'; }
      return true;
    }

    let occluded = false;
    // 遮挡检测（降频）—— 仅测 pin；popup 的遮挡在下面单独测（依赖 popupWorld/popupInFront）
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

    // ★ 自然缩放因子 = 模型缩放因子 × 相机距离因子（近大远小，真实贴附感）
    //   1) 模型缩放：用「模型当前 world scale / 初始 scale」相对值（模型缩小→Pin 缩小）
    //   2) 相机距离：首次投影记录 refDist，用 refDist/distance（相机靠近→Pin 变大，
    //      远离→变小，与模型在屏幕上的视觉大小同步，真实贴附表面）
    let scale = 1;
    const modelScale = viewer.getModelScale?.() ?? 1;
    const refModelScale = refModelScaleRef.current;
    const distFactor = refDistRef.current > 0 && distance > 0.001
      ? Math.sqrt(refDistRef.current / distance)
      : 1;
    if (modelScale > 0.001 && refModelScale && refModelScale > 0.001) {
      // 模型缩放主导因子（基准=1，默认状态 Pin 保持 baseSize）
      scale = Math.sqrt(modelScale / refModelScale) * distFactor;
    } else {
      scale = distFactor;
    }
    // 钳制在合理范围，避免极端缩放
    scale = Math.max(SCALE_MIN, Math.min(SCALE_MAX, scale));

    // ★ Popup 锚定在 3D 世界（popup 是 CSS 卡片，但屏幕坐标由 3D 锚点决定）：
    //   popup 的"模型局部坐标" = pin 模型局部 + ann.popupOffset（默认 [0.5, 0.3, 0]）。
    //   旋转相机时 popup 屏幕位置 parallax 正确（转 90° 后 popup 自然滑到模型另一侧）。
    const off = ann.popupOffset || POPUP_DEFAULT_OFFSET;
    const popupLocalX = ann.position[0] + off[0];
    const popupLocalY = ann.position[1] + off[1];
    const popupLocalZ = ann.position[2] + off[2];
    const popupLocal = tmpVec3.current.set(popupLocalX, popupLocalY, popupLocalZ);
    const popupWorld = model.localToWorld(popupLocal.clone()); // clone 防止污染 tmpVec3
    const popupDist = popupWorld.distanceTo(camPos);
    // ★ 关键修复：popup 永远可见——即使在相机背面也要显示。
    //   Three.js vector.project(camera) 在点位于相机后方时，vec.x/vec.y 仍给出
    //   "如果点在视锥内它会在屏幕的哪里"，所以可以直接用作屏幕坐标。
    //   vec.z > 1 表示在相机背后（仅用作背面视觉提示，绝不用于隐藏）。
    const popupVec = popupWorld.clone().project(camera);
    const popupBehind = popupVec.z > 1;
    const popupX = (popupVec.x * 0.5 + 0.5) * cw;
    const popupY = (-popupVec.y * 0.5 + 0.5) * ch;

    // ★ Popup 中心点独立遮挡检测（关键修复："popup 永远在顶层"）：
    //   即使 pin 在前面可见，popup 也可能飘到模型另一侧被遮挡——必须独立判定。
    //   仅当 popup 在相机前方时做遮挡检测（背面时 popup 不挡模型也没意义测遮挡）。
    let popupOccluded = false;
    if (enableOcclusion && !popupBehind && raycasterRef.current) {
      tmpSub.current.subVectors(camPos, popupWorld);
      const popupDir = tmpSub.current.clone().normalize();
      const popupSelfOffset = Math.max(0.01, popupDist * 0.001);
      tmpVec3.current.copy(popupWorld).addScaledVector(popupDir, popupSelfOffset);
      raycasterRef.current.set(tmpVec3.current, popupDir);
      const popupHits = raycasterRef.current.intersectObject(model, true);
      if (popupHits.length > 0 && popupHits[0].distance < popupDist - popupSelfOffset - 0.02) {
        popupOccluded = true;
      }
    }

    // ★ popupVisible 仅受 pin 距离 LOD 控制（pin 都不显示了 popup 就跟着不显示）。
    //   旋转相机到背面 popup 仍可见——这才是「popup 跟着模型旋转」的体验。
    // ★ 媒体/看板标注不再弹居中大卡（避免盖住图片/视频/看板内容）；只有普通 Pin 才弹。
    const hasDataUrl = !!(ann as any).media?.dataUrl;
    const noPopup = hasDataUrl || (ann as any).type === 'screen' || !!(ann as any).screenType || !!(ann as any).screenLayoutId || !!(ann as any).screenTemplateId;
    const computedVisible = !noPopup && inFront && distance <= lodMax && distance >= lodMin;

    // ★ E2：贴墙倾斜——用表面法线算 rotateX/rotateY（模型局部→世界→相机空间）
    //   法线朝相机时角度≈0（正面），相机转到侧面时随墙面透视倾斜（真实贴墙，参考墙上字体）。
    //   ★ 媒体标注：有 surface normal 时同样贴墙倾斜（贴合真实墙面），无 normal 则回退竖直 billboard。
    let rotateX = 0;
    let rotateY = 0;
    if (ann.normal && ann.normal.length === 3) {
      try {
        tmpVec3.current.set(ann.normal[0], ann.normal[1], ann.normal[2]);
        const worldNormal = tmpVec3.current.clone().transformDirection(model.matrixWorld);
        const camNormal = worldNormal.clone().transformDirection(camera.matrixWorldInverse);
        rotateY = THREE.MathUtils.radToDeg(Math.atan2(camNormal.x, camNormal.z));
        rotateX = THREE.MathUtils.radToDeg(Math.atan2(-camNormal.y, camNormal.z));
        if (camNormal.z < 0) { rotateX += 180; rotateY += 180; }
      } catch { /* 法线异常忽略 */ }
    }
    // ★ 无法线（或 media 无 normal）时 rotateX=rotateY=0 → .ann-pin-media-el 无 transform → 竖直 billboard

    // ★ 计算媒体卡当前屏幕宽高（供 popup 避让使用）
    const isMedia = !!ann.media?.dataUrl;
    const mediaW = isMedia ? (ann.mediaWidth ?? 40) * scale : 0;
    const mediaH = isMedia ? (ann.mediaHeight ?? 40) * scale : 0;

    setProjCache(ann.id, {
      x, y, visible: inFront, occluded, scale,
      popupX, popupY, popupOccluded, popupBehind, popupDist,
      mediaW, mediaH,
    }, computedVisible);
    if (el) {
      // ★ J：始终显示（穿透 / X-Ray）时跳过遮挡降透——无论是否被墙挡都保持 1 透明度
      //   可见性关闭：整隐藏
      //   始终显示：inFront 时永远 1（穿透墙也能看见，参考截图 1）
      //   默认遮挡：被墙挡时 opacity=0.3（视觉提示"在墙后"）
      //   ★ 媒体标注（海报/logo）：不应用遮挡降透——图片不能变暗/发黑
      const alwaysVisible = (ann as any).alwaysVisible === true;
      const isVisible = (ann as any).visible !== false; // 默认 true
      const isMediaOpaque = !!ann.media?.dataUrl; // 媒体标注不做遮挡降透（图片不能变暗/发黑）
      if (!isVisible) {
        el.style.opacity = '0';
        el.style.display = 'none'; // ★ 隐藏标注彻底移出点击命中（不再 opacity:0 仍挡模型表面点击）
      } else if (alwaysVisible || isMediaOpaque) {
        // ★ 外观组「不透明度」生效：基准 1（穿透/媒体不降透）× 用户设定
        applyOpacity(el, inFront ? 1 : 0, ann);
      } else {
        applyOpacity(el, inFront ? (occluded ? 0.3 : 1) : 0, ann);
      }
      // ★ 外观组「动画」生效：仅在 class 变化时改 DOM（rAF 每帧跑，避免无谓的 classList 抖动）
      {
        const cls = animClassOf(ann);
        if (animAppliedRef.current.get(ann.id) !== cls) {
          animAppliedRef.current.set(ann.id, cls);
          applyAnim(el, cls);
        }
      }
      // ★ 媒体标注用独立尺寸（mediaWidth/mediaHeight，G 角点可拖拽调整），普通 Pin 用 pinSize
      //   rAF 是 width/height 的"单一写入者"（拖拽时 AnnotationPin 通过 rAF 节流同步 store，
      //   store 变化后这里自然读到新值并重绘）→ 避免双写入冲突"乱跑"
      const isMedia = !!ann.media?.dataUrl;
      // ★ 立体空间锚定（修复：拉远海报不跟着屏幕）：屏幕尺寸 = 基础尺寸 × 线性透视收缩(refDist/distance)。
      //   拉远 → distance 变大 → 尺寸线性缩小、屏幕位置随世界投影后移 → 真实贴合模型坐标。
      //   不再用启发式 scale + 200px 上限（那会卡住上限、看起来"跟着屏幕"）。
      let w: number;
      let h: number;
      let mediaFactor = scale;
      let baseW = 0;
      let baseH = 0;
      if (isMedia) {
        baseW = Math.max(24, ann.mediaWidth ?? 120);
        baseH = Math.max(24, ann.mediaHeight ?? Math.round(baseW * 0.55));
        // ★ recession：距离缩放因子（拉远缩小、贴近放大，真实透视感）
        const rawRecession = (refDistRef.current > 0 && distance > 0.001)
          ? refDistRef.current / distance
          : 1;
        // ★ 选中态最小尺寸保底（80px）：确保 8 角手柄可点击 + 菜单按钮可见；
        //   非选中态允许缩到更小（仅视觉占位）
        //   ★ 用「选中集合」而非主选：多选时所有选中卡都要保底，否则手柄被压到不可点
        const isActive = selectedIdsRef.current.has(el.id.replace(/^ann-/, ''));
        const minRecessionForActive = isActive ? Math.max(0.35, 80 / baseW) : 0.12;
        const recession = Math.max(minRecessionForActive, Math.min(2.5, rawRecession));
        mediaFactor = recession;
        w = baseW * recession;
        h = baseH * recession;
        const cap = 480;
        if (w > cap || h > cap) { const r = Math.min(cap / w, cap / h); w *= r; h *= r; }
      } else {
        /**
         * ★ P0-4-a 修复：原先 **写死** `pinSize`（来自 props，EditorCanvas 硬编码 28），
         * 标注自身的 `ann.size` **从未被消费** → 属性面板/上下文条的「大小」改了**没有任何效果**
         * （典型"影子字段"，违 L2）。现在以 `ann.size` 优先、props 为兜底 →
         * 「标记大小」成为**真实生效**的可调项。
         */
        const ps = Number((ann as { size?: number }).size) || pinSize;
        w = ps * scale;
        h = ps * scale;
        baseW = w;
        baseH = h;
        el.style.width = `${w}px`;
        el.style.height = `${h}px`;
        el.style.fontSize = `${ps * 0.46 * scale}px`;
      }
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      // ★ G：把缩放因子写入 CSS 变量，AnnotationPin 拖拽角点时换算基础尺寸（媒体用 recession）
      el.style.setProperty('--ann-scale', String(mediaFactor));
      // ★ 反向校准：把当前实际渲染尺寸写回 CSS 变量，AnnotationCardChrome 拖拽起点用它做基准
      //   避免「rAF 已按新 w 投影 → onResize 又按旧 ann.w 算」造成的回弹/飘逸
      el.style.setProperty('--ann-card-rw', String(baseW));
      el.style.setProperty('--ann-card-rh', String(baseH));
      // ★ 拖拽期间锁住位置：AnnotationCardChrome 在容器上写 data-resizing 锁住 rAF 改 transform/scale
      if (el.getAttribute('data-resizing') === '1') {
        // 不动 transform/--ann-scale——保持光标相对卡片的 1:1 体感
        el.style.display = (isVisible && inFront) ? '' : 'none';
        return true;
      }
      el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
      el.style.display = (isVisible && inFront) ? '' : 'none';
      // ★ E2：媒体朝向——wall(默认)按墙面法线倾斜贴墙；billboard/vertical 面向相机(不随墙倾斜)
      const roll = typeof (ann as any).roll === 'number' ? (ann as any).roll : 0;
      const mediaEl = el.querySelector('.ann-pin-media-el') as HTMLElement | null;
      if (mediaEl) {
        const orient = (ann as any).mediaOrientation || 'wall';
        if (isMedia && orient !== 'wall') {
          mediaEl.style.transform = `rotateX(0deg) rotateY(0deg) rotateZ(${roll}deg)`; // billboard/vertical：不随墙倾斜，roll=屏幕滚动
        } else {
          mediaEl.style.transform = `rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg) rotateZ(${roll}deg)`;
        }
      }
    }
    return true;
  }, [enableOcclusion, enableBackfaceCull, maxDisplayDistance, pinSize]);

  /**
   * 矩形热点投影：4 角点（模型局部坐标）→ 世界坐标 → 屏幕坐标 →
   * 取屏幕包围盒画 CSS box。复用遮挡/距离淡出思路；与 pin 共用相机/模型句柄。
   */
  const projectRect = useCallback((
    ann: ModelAnnotation,
    viewer: AnnotationViewerHandle,
    doOcclusion: boolean,
  ): boolean => {
    const model = viewer.getModel();
    const camera = viewer.getCamera();
    const el = rectElsRef.current.get(ann.id);
    if (!model || !camera) { if (el) el.style.display = 'none'; return false; }

    const corners = ann.corners;
    if (!corners || corners.length < 3) { if (el) el.style.display = 'none'; return false; }

    const cw = viewer.getSize().width;
    const ch = viewer.getSize().height;
    if (cw <= 0 || ch <= 0) return false;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let anyInFront = false;
    const centerWorld = new THREE.Vector3();
    for (const c of corners) {
      tmpVec3.current.set(c[0], c[1], c[2]);
      const world = model.localToWorld(tmpVec3.current.clone());
      centerWorld.add(world);
      const vec = world.clone().project(camera);
      if (vec.z < 1) anyInFront = true;
      const sx = (vec.x * 0.5 + 0.5) * cw;
      const sy = (-vec.y * 0.5 + 0.5) * ch;
      minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
      minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
    }
    centerWorld.multiplyScalar(1 / corners.length);
    const distance = centerWorld.distanceTo(camera.position);

    // ★ 多级 LOD 显隐（与 projectAnnotation 同规则：标注级 minDist/maxDist 优先）
    const lodMax = ann.maxDist && ann.maxDist > 0
      ? ann.maxDist
      : (maxDisplayDistance > 0 ? maxDisplayDistance : Infinity);
    const lodMin = ann.minDist && ann.minDist > 0 ? ann.minDist : 0;
    if (distance > lodMax || distance < lodMin) {
      // ★ 超距/过近：彻底隐藏且取消点击命中（避免「看不见的红框仍能拦截点击」幽灵点击）
      if (el) { el.style.opacity = '0'; el.style.display = 'none'; }
      return true;
    }
    if (!anyInFront) {
      if (el) el.style.display = 'none';
      return true;
    }
    // ★ Phase 5：视口裁剪——包围盒与视口(含边距)无交叠则隐藏，跳过遮挡 raycast
    if (maxX < -CULL_MARGIN_DEFAULT || minX > cw + CULL_MARGIN_DEFAULT
      || maxY < -CULL_MARGIN_DEFAULT || minY > ch + CULL_MARGIN_DEFAULT) {
      if (el) { el.style.opacity = '0'; el.style.display = 'none'; }
      return true;
    }

    let occluded = false;
    if (enableOcclusion && doOcclusion && raycasterRef.current) {
      tmpSub.current.subVectors(camera.position, centerWorld).normalize();
      const selfOffset = Math.max(0.01, distance * 0.001);
      tmpVec3.current.copy(centerWorld).addScaledVector(tmpSub.current, selfOffset);
      raycasterRef.current.set(tmpVec3.current, tmpSub.current);
      const hits = raycasterRef.current.intersectObject(model, true);
      if (hits.length > 0 && hits[0].distance < distance - selfOffset - 0.02) occluded = true;
    }

    if (el) {
      if ((ann as any).visible === false) { el.style.display = 'none'; el.style.opacity = '0'; return true; }
      const w = maxX - minX;
      const h = maxY - minY;
      el.style.display = '';
      // ★ 外观组「不透明度」生效（矩形热点同样遵守）
      applyOpacity(el, occluded ? 0.25 : 1, ann);
      el.style.left = `${minX}px`;
      el.style.top = `${minY}px`;
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    }
    return true;
  }, [enableOcclusion, maxDisplayDistance]);

  /**
   * 外部注册渲染器的通用投影（P2 渲染注册表）：
   * 当某 kind 注册了 render 但未提供 project 时，Layer 用此函数对该外层定位 div
   * 做「位置 + 透明度 + 自然缩放」原生更新（不改尺寸，尺寸由渲染器 DOM 决定）。
   * 复用内置 LOD/遮挡/背面/缩放逻辑，保证外部类型与 Pin 行为一致、零回归。
   */
  const projectExternal = useCallback((
    ann: ModelAnnotation,
    viewer: AnnotationViewerHandle,
    doOcclusion: boolean,
    el: HTMLElement | null,
  ): boolean => {
    const model = viewer.getModel();
    const camera = viewer.getCamera();
    if (!model || !camera) { if (el) el.style.opacity = '0'; return false; }

    tmpVec3.current.set(ann.position[0], ann.position[1], ann.position[2]);
    const world = model.localToWorld(tmpVec3.current);
    const camPos = camera.position;
    const distance = world.distanceTo(camPos);

    // ★ 多级 LOD 显隐：标注级 minDist/maxDist 优先，回退全局 maxDisplayDistance（与 Pin 同规则）
    const lodMax = ann.maxDist && ann.maxDist > 0
      ? ann.maxDist
      : (maxDisplayDistance > 0 ? maxDisplayDistance : Infinity);
    const lodMin = ann.minDist && ann.minDist > 0 ? ann.minDist : 0;
    if (distance > lodMax || distance < lodMin) {
      if (el) el.style.opacity = '0';
      setProjCache(ann.id, { x: 0, y: 0, visible: false, occluded: false, scale: 1, popupX: 0, popupY: 0, popupOccluded: false, popupBehind: false, popupDist: distance, mediaW: 0, mediaH: 0 }, false);
      return true;
    }
    const cw = viewer.getSize().width;
    const ch = viewer.getSize().height;
    if (cw <= 0 || ch <= 0) return false;
    const vec = world.clone().project(camera);
    const inFront = vec.z < 1;
    const x = (vec.x * 0.5 + 0.5) * cw;
    const y = (-vec.y * 0.5 + 0.5) * ch;

    // ★ Phase 5：视口裁剪——背面或超出视口(含边距)直接隐藏
    if (!inFront || !isScreenInViewport(x, y, cw, ch, CULL_MARGIN_DEFAULT)) {
      setProjCache(ann.id, { x: 0, y: 0, visible: false, occluded: false, scale: 1, popupX: 0, popupY: 0, popupOccluded: false, popupBehind: false, popupDist: distance, mediaW: 0, mediaH: 0 }, false);
      if (el) { el.style.opacity = '0'; el.style.display = 'none'; }
      return true;
    }

    // ★ 屏幕卡 world 模式 = 信息面板：恒显示，不参与遮挡/背面剔除（不被前景模型挡住，不随背面隐藏）
    const skipOcclusion = ann.type === 'screen' && (ann as any).screenMode !== 'hud';
    let occluded = false;
    if (!skipOcclusion && enableOcclusion && inFront && doOcclusion && raycasterRef.current) {
      tmpSub.current.subVectors(camPos, world);
      const dir = tmpSub.current.normalize();
      const selfOffset = Math.max(0.01, distance * 0.001);
      tmpVec3.current.copy(world).addScaledVector(dir, selfOffset);
      raycasterRef.current.set(tmpVec3.current, dir);
      const hits = raycasterRef.current.intersectObject(model, true);
      if (hits.length > 0 && hits[0].distance < distance - selfOffset - 0.02) occluded = true;
      if (enableBackfaceCull) {
        tmpSub.current.subVectors(world, model.position).normalize();
        const normalDir = tmpSub.current.clone();
        tmpSub.current.subVectors(camPos, world).normalize();
        const dot = normalDir.dot(tmpSub.current);
        if (dot < 0 && occluded) occluded = true;
      }
    }

    let scale = 1;
    const modelScale = viewer.getModelScale?.() ?? 1;
    const refModelScale = refModelScaleRef.current;
    if (modelScale > 0.001 && refModelScale && refModelScale > 0.001) {
      scale = Math.sqrt(modelScale / refModelScale);
      scale = Math.max(SCALE_MIN, Math.min(SCALE_MAX, scale));
    }

    setProjCache(ann.id, { x, y, visible: inFront, occluded, scale, popupX: x, popupY: y, popupOccluded: false, popupBehind: false, popupDist: distance, mediaW: 0, mediaH: 0 }, inFront);
    if (el) {
      // ★ 屏幕卡 world 模式（非 screen 渲染器接管路径的兜底）：纯 2D 平移（billboard）
      const isVisible = (ann as any).visible !== false;
      // ★ 外观组「不透明度」生效
      applyOpacity(el, (isVisible && inFront) ? (occluded ? 0.3 : 1) : 0, ann);
      el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
      el.style.display = (isVisible && inFront) ? '' : 'none';
    }
    return true;
  }, [enableOcclusion, enableBackfaceCull, maxDisplayDistance]);

  /**
   * 计算模型包围盒在屏幕上的投影宽度（像素）。
   * 投影包围盒 8 个角到屏幕，取最大屏幕距离作为「模型屏幕大小」。
   * 这样缩放因子反映「模型在屏幕上的视觉大小」。
   */


  /**
   * 更新 Popup 位置：每帧由 rAF 调用，跟随选中的 Pin
   * ★ 关键修复（旋转时不消失）：
   *   popup 是 CSS 卡片（不是 3D 实体），只要 pin 距离 LOD 内就永远显示。
   *   屏幕坐标完全由 popup 锚点的 3D 投影决定，旋转相机时 popup 屏幕位置 parallax 正确。
   *   背面（popupBehind）→ 仅视觉降透 + 虚线边框 + className 提示，绝不隐藏。
   *   被遮挡（popupOccluded）→ opacity 降到 0.15 给出"卡片在塔背后"感觉。
   */
  const updatePopup = useCallback((selectedIdStr: string | null) => {
    const el = popupElRef.current;
    const line = connectorPathRef.current;
    if (!selectedIdStr) {
      if (el) { el.style.opacity = '0'; el.style.visibility = 'hidden'; }
      if (line) line.setAttribute('d', '');
      return;
    }
    const proj = projCacheRef.current.get(selectedIdStr);
    // popup 可见性：pin 距离 LOD 决定（pin 都不显示了 popup 就不显示）
    // ★ 旋转到背面时 popup 仍可见——这是「popup 跟着模型旋转」的体验。
    if (!el || !proj || !proj.popupVisible) {
      if (el) { el.style.opacity = '0'; el.style.visibility = 'hidden'; }
      if (line) line.setAttribute('d', '');
      return;
    }

    const cw = containerSizeRef.current.width;
    const ch = containerSizeRef.current.height;
    if (cw <= 0 || ch <= 0) return;

    // ★ popup 真的"住在 3D 空间"：屏幕 left/top 完全由 popup 的 3D 世界投影得到。
    //   - 旋转相机时 popup 屏幕位置 parallax 正确（转 90° 后 popup 自动转到模型另一侧）
    //   - 大小由 popupDist 推算：相机拉远 popup 等比缩小（背景卡片化）
    let left = proj.popupX;
    let top = proj.popupY;

    // ★ 避让媒体卡主体：把 popup 推到媒体卡外（gap=18px），按 pin 在视口的位置自动选空旷方向
    //   解决用户反馈"popup 盖住 logo 主体"问题
    if (proj.mediaW > 0 && proj.mediaH > 0) {
      const halfW = proj.mediaW / 2;
      const halfH = proj.mediaH / 2;
      const gap = 18;
      const halfPopupW = 140; // popup 大约半宽（与下面钳制一致）
      const halfPopupH = 60;
      // pin 中心 + 向"空旷方向"偏移 media 半径 + gap
      // 优先右侧 → 左 → 下 → 上
      let dx = 0, dy = 0;
      const tryRight = (proj.x + halfW + gap + halfPopupW) <= cw;
      const tryLeft = (proj.x - halfW - gap - halfPopupW) >= 0;
      if (tryRight) {
        dx = halfW + gap + halfPopupW;
        dy = -halfPopupH; // popup 顶部与 pin 顶部齐平
      } else if (tryLeft) {
        dx = -(halfW + gap + halfPopupW);
        dy = -halfPopupH;
      } else {
        // 上下方向
        const tryDown = (proj.y + halfH + gap + halfPopupH) <= ch;
        if (tryDown) {
          dx = 0;
          dy = halfH + gap + halfPopupH;
        } else {
          dx = 0;
          dy = -(halfH + gap + halfPopupH);
        }
      }
      left = proj.x + dx;
      top = proj.y + dy;
    }

    // ★ 钳制到视口（旋转 180° 时 popup 会"飞过屏幕"，这里让它贴边停下，避免消失到屏幕外）
    //   钳制宽度按"半宽 + 30px 边距"，背面时仍保持半宽以维持视觉存在。
    const halfW = 160;
    const halfH = 110;
    const margin = 8;
    const topHud = 80;   // 避开顶部 HUD 工具栏
    const bottomHud = 60; // 避开底部数据源按钮
    // 软钳制：超出视口时贴边，不允许完全跑到屏幕外（保留 60px 可见）
    if (left - halfW < margin) left = margin + halfW;
    if (left + halfW > cw - margin) left = cw - margin - halfW;
    if (top - halfH < topHud) top = topHud + halfH;
    if (top + halfH > ch - bottomHud) top = ch - bottomHud - halfH;

    // ★ 距离驱动缩放：相机拉远 popup 等比缩小（"住在远处"的卡片感觉自然小）
    const distanceFactor = Math.max(0.55, Math.min(1.0, 3.5 / Math.max(0.5, proj.popupDist)));

    // ★ Popup 视觉透明度（三态）：
    //   1. 背面（popupBehind）→ 0.7 + CSS 虚线边框 + 角标"在背面"，提示用户它现在位于模型另一侧
    //   2. 遮挡（popupOccluded）→ 0.15（让用户感觉"卡片在塔背后"）
    //   3. pin 遮挡（occluded）→ 0.5（pin 被挡但 popup 没挡，中度降透）
    //   4. 正常 → 1
    let opacity = 1;
    let behind = false;
    if (proj.popupBehind) {
      opacity = 0.7;
      behind = true;
    } else if (proj.popupOccluded) {
      opacity = 0.15;
    } else if (proj.occluded) {
      opacity = 0.5;
    }
    el.style.opacity = String(opacity);
    el.style.visibility = 'visible';
    el.style.transformOrigin = '50% 50%';
    el.style.transform = `translate(-50%, -50%) translate(${left.toFixed(1)}px, ${top.toFixed(1)}px) scale(${distanceFactor.toFixed(3)})`;

    // ★ 背面视觉提示 className（CSS 中定义虚线边框+角标）
    if (behind) el.classList.add('ann-popup--behind');
    else el.classList.remove('ann-popup--behind');

    // ★ 连杆线：从 pin (proj.x, proj.y) 到 popup 锚点屏幕投影 (proj.popupX, proj.popupY)
    //   注意：连杆线终点也用钳制后的 left/top，避免 popup 贴边时连线指向视口外的"虚位置"。
    if (line) {
      const pinX = proj.x;
      const pinY = proj.y;
      const midX = (pinX + left) / 2;
      const midY = (pinY + top) / 2;
      line.setAttribute(
        'd',
        `M ${pinX.toFixed(1)} ${pinY.toFixed(1)} Q ${midX.toFixed(1)} ${midY.toFixed(1)}, ${left.toFixed(1)} ${top.toFixed(1)}`,
      );
      const ann = annotationsRef.current.find((a) => a.id === selectedIdStr);
      const c = ann?.color || '#fff';
      line.setAttribute('stroke', c);
      // 背面时连线也淡一些；遮挡时更淡
      let lineOpacity = 0.65;
      if (behind) lineOpacity = 0.4;
      else if (proj.popupOccluded) lineOpacity = 0.2;
      else if (proj.occluded) lineOpacity = 0.25;
      line.setAttribute('opacity', String(lineOpacity));
      // 背面时连线虚线节奏变化，提示"在另一侧"
      if (behind) line.setAttribute('stroke-dasharray', '3 6');
      else line.setAttribute('stroke-dasharray', '5 4');
    }
  }, []);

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
        // ★ 容器尺寸同步进 ref（不触发 setState，rAF 不重启）
        if (Math.abs(size.width - containerSizeRef.current.width) > SIZE_EPS ||
            Math.abs(size.height - containerSizeRef.current.height) > SIZE_EPS) {
          containerSizeRef.current = size;
        }

        // ★ 参考基准：模型初始 world scale（仅初始化记录一次，作为自然缩放基准）
        const model = viewer.getModel();
        if (model && size.width > 0 && size.height > 0 && refModelScaleRef.current === null) {
          const ms = viewer.getModelScale?.() ?? 1;
          if (ms > 0.001) refModelScaleRef.current = ms;
        }
        // ★ 参考相机距离：用首个标注到相机的距离作为"近大远小"基准。
        //   相机拉近 → distance 变小 → refDist/distance > 1 → Pin 放大（贴附感）
        //   相机拉远 → distance 变大 → refDist/distance < 1 → Pin 缩小
        if (refDistRef.current === 0) {
          const first = annotationsRef.current[0];
          const cam = viewer.getCamera();
          if (first?.position && cam) {
            tmpVec3.current.set(first.position[0], first.position[1], first.position[2]);
            const w = (viewer.getModel()?.localToWorld(tmpVec3.current.clone())) ?? tmpVec3.current;
            const d = w.distanceTo(cam.position);
            if (d > 0.001) refDistRef.current = d;
          }
        }

        const doOcclusion = frameCount % OCCLUSION_INTERVAL === 0;
        // ★ 读 ref 而非闭包：annotations 变化不重启 rAF
        for (const ann of annotationsRef.current) {
          // ★ P2 渲染注册表：先查外部渲染器，已注册则分流（零回归：未注册回退内置 pin/rect）
          const renderer = getAnnotationRenderer(ann.type);
          if (renderer) {
            const el = extElsRef.current.get(ann.id) || null;
            const handled = renderer.project ? renderer.project(ann, viewer, doOcclusion, el) : false;
            if (handled) continue;
            if (el) projectExternal(ann, viewer, doOcclusion, el);
            continue;
          }
          if (ann.type === 'rect') projectRect(ann, viewer, doOcclusion);
          else projectAnnotation(ann, viewer, doOcclusion);
        }

        // ★ 弹窗每帧跟随（从 ref 读 selectedId）
        updatePopup(selectedIdRef.current);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => { running = false; cancelAnimationFrame(raf); };
  }, [onGetViewer, projectAnnotation, projectRect, projectExternal, updatePopup, setProjCache]);

  // selected 实际内容（数据层面）：用于把 popup 内容渲染成 React
  const selected = useMemo(
    () => annotations.find(a => a.id === selectedId) || null,
    [annotations, selectedId]
  );

  // ★ 空间标注内核：按 sortOrder 排序决定 DOM 渲染顺序（z 序），层级树同层可用 sortOrder 控制压盖
  const sortedAnnotations = useMemo(
    () => [...annotations].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
    [annotations]
  );

  const handleSelect = useCallback((ann: ModelAnnotation, e?: React.MouseEvent) => {
    if (e?.shiftKey) {
      // ★ 多选：Shift+点击 切换入/出选中集合（批量操作前置）
      const next = new Set(useEditorStore.getState().selectedIds);
      if (next.has(ann.id)) next.delete(ann.id); else next.add(ann.id);
      setSelectedIds(next);
      // ★ 主选 = 最后操作的一项（弹窗/属性面板跟随它）。
      //   注意：此前这里在 size>1 时把主选置 null，导致画布 active 全 false
      //   → 多选后 8 角手柄/三点菜单/拖拽全部消失（第 22 轮修复的 P0）。
      setSelectedId(next.has(ann.id) ? ann.id : ([...next][0] ?? null));
      return;
    }
    const sel = selectedIdRef.current === ann.id ? null : ann.id;
    setSelectedId(sel);
    setSelectedIds(sel ? new Set([sel]) : new Set());
    if (sel) onSelect?.(ann);
  }, [onSelect, setSelectedIds]);

  const handleDelete = useCallback((ann: ModelAnnotation) => {
    setSelectedId(prev => prev === ann.id ? null : prev);
    onDelete?.(ann);
  }, [onDelete]);

  // 编辑模式：点击空白区域添加标注
  const handleLayerClick = useCallback((e: React.MouseEvent) => {
    if (!editable || !onAddPoint) return;
    // 点击在Pin/弹窗上时不添加
    if ((e.target as HTMLElement).closest('.ann-pin, .ann-popup, .ann-rect')) return;
    const viewer = onGetViewer();
    if (!viewer?.pickPoint) return;
    const pick = viewer.pickPoint(e.clientX, e.clientY);
    if (pick) onAddPoint(pick);
  }, [editable, onAddPoint, onGetViewer]);

  // 注册/注销 Pin DOM 引用
  const setPinRef = useCallback((id: string) => (el: HTMLDivElement | null) => {
    pinElsRef.current.set(id, el);
  }, []);

  // 注册 Popup DOM 引用
  const setPopupRef = useCallback((el: HTMLDivElement | null) => {
    popupElRef.current = el;
  }, []);

  // 注册/注销 矩形热点 DOM 引用
  const setRectRef = useCallback((id: string) => (el: HTMLDivElement | null) => {
    rectElsRef.current.set(id, el);
  }, []);

  // 注册/注销 外部注册渲染器（P2 渲染注册表）的外层定位 div 引用
  const setExtRef = useCallback((id: string) => (el: HTMLDivElement | null) => {
    extElsRef.current.set(id, el);
  }, []);

  return (
    <div
      className="ann-layer"
      // ★ 覆盖层永不拦截鼠标：空白点击穿透到引擎 iframe（旋转/拾取），Pin/Rect 由 .ann-layer > * { pointer-events:auto } 自可点。
      //   此前 editable 时设 auto 会整层拦截，导致编辑模式下模型无法拖拽旋转、拾取点击全部失效。
      style={{ pointerEvents: 'none' }}
      onClick={handleLayerClick}
    >
      {sortedAnnotations.map((ann, i) => {
        // ★ P2 渲染注册表：已注册 render 的类型走外部渲染器 DOM（外层定位 div 由 rAF 驱动），零回归内置 Pin
        const renderer = getAnnotationRenderer(ann.type);
        if (renderer?.render) {
          const ctx: AnnotationRenderContext = {
            index: i + 1,
            // ★ 用选中集合判定：多选时每个选中项都可交互（8 角/菜单/拖拽）
            active: selectedIds.has(ann.id),
            editable,
            onSelect: handleSelect,
            onDelete: handleDelete,
            onEdit,
            onMoveStart: onMoveStart ? (id, p) => onMoveStart(id, p) : undefined,
            onMoveDelta: onMoveDelta ? (id, p, dx, dy) => onMoveDelta(id, p, dx, dy) : undefined,
            onMoveEnd: onMoveEnd ? (id) => onMoveEnd(id) : undefined,
            onResizeStart: onResizeStartScreen ? (id) => onResizeStartScreen(id) : undefined,
            onResize: onResizeScreen ? (id, w, h) => onResizeScreen(id, w, h) : undefined,
            onResizeEnd: onResizeEndScreen ? (id) => onResizeEndScreen(id) : undefined,
            // ★ 注入语言与 store 门面（不经 import，切断 schema→renderer→store 循环）
            isZh,
            store: { getState: () => useEditorStore.getState() },
          };
          return (
            <div
              key={ann.id}
              ref={setExtRef(ann.id)}
              className="ann-ext"
              style={{ position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'visible', willChange: 'transform, opacity' }}
            >
              {renderer.render(ann, ctx)}
            </div>
          );
        }
        return (
          <AnnotationPin
            key={ann.id}
            innerRef={setPinRef(ann.id)}
            annotation={ann}
            index={i + 1}
            active={selectedIds.has(ann.id)}
            editable={editable}
            pinSize={pinSize}
            showNumbers={showNumbers}
            defaultColor={pinColor}
            onClick={(_e, a) => handleSelect(a, _e)}
            onDelete={(_e, a) => handleDelete(a)}
            onResizeMedia={(w, h) => onResizeMedia?.(ann.id, w, h)}
            onResizeStart={() => onResizeStart?.(ann.id)}
            onResizeEnd={() => onResizeEnd?.(ann.id)}
            onMoveStart={onMoveStart ? (annId, startPos) => onMoveStart(annId, startPos) : undefined}
            onMoveDelta={onMoveDelta ? (annId, startPos, dx, dy) => onMoveDelta(annId, startPos, dx, dy) : undefined}
            onMoveEnd={onMoveEnd ? () => onMoveEnd(ann.id) : undefined}
          />
        );
      })}

      {/* ★ 矩形热点：原生 DOM，rAF 更新位置/尺寸/透明度（不触发 React 重渲染） */}
      {sortedAnnotations.filter((a) => a.type === 'rect' && !getAnnotationRenderer('rect')).map((ann) => (
        <div
          key={ann.id}
          ref={setRectRef(ann.id)}
          className="ann-rect"
          onClick={(e) => {
            e.stopPropagation();
            handleSelect(ann, e);
          }}
          style={{
            position: 'absolute',
            boxSizing: 'border-box',
            border: `2px solid ${ann.color || pinColor}`,
            borderRadius: 4,
            cursor: 'pointer',
            pointerEvents: 'auto',
            display: 'none',
          }}
        >
          <span
            style={{
              position: 'absolute',
              top: -18,
              left: 0,
              background: ann.color || pinColor,
              color: '#fff',
              fontSize: 11,
              padding: '1px 6px',
              borderRadius: 3,
              whiteSpace: 'nowrap',
            }}
          >
            {ann.title}
          </span>
        </div>
      ))}

      {/* ★ SVG 连杆线：从 pin 到弹窗最近边的贝塞尔曲线。视觉锚定，弹窗不再像"屏幕角浮层"。
          pointer-events: none 不阻塞 pin/popup 点击。zIndex 14 介于 ann-layer(15) 与 popup(50) 之间。 */}
      <svg
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 14,
          overflow: 'visible',
        }}
        aria-hidden
      >
        <path
          ref={connectorPathRef}
          d=""
          stroke="#ffffff"
          strokeWidth={1.5}
          strokeDasharray="5 4"
          fill="none"
          opacity="0.65"
        />
      </svg>

      {/* ★ 弹窗：screen 类型（看板/大屏）在 world 模式下由右侧面板编辑，此弹窗多余，隐藏
          ★ 多选时不弹（弹窗只服务单一标注；批量操作走 ContextBar 批量栏） */}
      {selected && selectedIds.size === 1 && selected.type !== 'screen' && (
        <AnnotationPopup
          innerRef={setPopupRef}
          annotation={selected}
          language={language}
          onClose={() => setSelectedId(null)}
          editable={editable}
          onEdit={onEdit}
        />
      )}

      {/* ★ 指北 / 坐标轴向 gizmo（外景硬需求，方向语义） */}
      <NorthGizmo />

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
        /* ★ 外观组「动画」keyframes（第 22 轮：让 ann.animation 真正生效）
           刻意只动 box-shadow / filter —— transform 与 opacity 由 rAF 每帧改写，
           CSS 动画若去碰这两项会被逐帧覆盖而失效。 */
        @keyframes ann-pulse-ring {
          0%   { box-shadow: 0 0 0 0 rgba(59,130,246,0.55); }
          70%  { box-shadow: 0 0 0 10px rgba(59,130,246,0); }
          100% { box-shadow: 0 0 0 0 rgba(59,130,246,0); }
        }
        @keyframes ann-breathe {
          0%,100% { filter: brightness(1) drop-shadow(0 0 2px rgba(59,130,246,0.35)); }
          50%     { filter: brightness(1.55) drop-shadow(0 0 8px rgba(59,130,246,0.75)); }
        }
        @keyframes ann-flash {
          0%,100% { filter: brightness(1); }
          50%     { filter: brightness(2.1) saturate(1.4); }
        }
        .ann-anim-pulse   { animation: ann-pulse-ring 1.8s cubic-bezier(0.4,0,0.2,1) infinite; }
        .ann-anim-breathe { animation: ann-breathe 2.6s ease-in-out infinite; }
        .ann-anim-flash   { animation: ann-flash 1s steps(1, end) infinite; }
        @media (prefers-reduced-motion: reduce) {
          .ann-anim-pulse, .ann-anim-breathe, .ann-anim-flash { animation: none; }
        }
      `}</style>
    </div>
  );
};

export default AnnotationLayer;