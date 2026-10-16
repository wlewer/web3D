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
import React, { useCallback, useRef, useState, useEffect, useMemo } from 'react';
import { Alert, Empty, Tooltip, message, InputNumber } from 'antd';
import { WarningOutlined } from '@ant-design/icons';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';

/* ══ S3.19/S3.23 落点安全域（防「拖一下飞出世界」）══
 * 实测事故：混乱期拖拽把面板锚点写到 Y=-47.8m、商品 14.9m 外并**持久化入库**。
 * ★ S3.23：安全域**按底模包围盒自适应**（+2m 余量）——场景世界尺度任意：
 *   茶馆≈±0.5m 微缩 ⇒ 域≈±2.5m；人类尺度房间 ⇒ 域≈±7m。底模未就绪/包围盒退化时退回 ±30 兜底。
 * 钳制而非拒绝：拖拽体验连续，数值永远落在安全域内。 */
let s319OutOfRangeWarned = false;
const warnOutOfRangeOnce = () => {
  if (s319OutOfRangeWarned) return;
  s319OutOfRangeWarned = true;
  message.warning('落点超出场景合理范围，已限制在安全域内——请把对象拖回房间附近', 5);
};
const anchorWasClamped = (before: [number, number, number], after: [number, number, number]) =>
  before.some((v, i) => Math.abs(v - after[i]) > 1e-9);
type SceneBounds = { min: [number, number, number]; max: [number, number, number] } | null;
// ★ D10（2026-10-16）：兜底安全域从 ±30m 放大到 ±SAFE_ANCHOR_FALLBACK_M。
//   旧值对巨石阵(828m)等「高斯底模包围盒退化(bounds=null)」场景过紧，商品拖到 ±30m 外
//   即被钳死，表现为"拖到一半拖不动"。兜底域仅当 bounds 退化时生效；微缩/人类尺度 mesh
//   场景仍走真实 bounds（±(bounds+2)），放大不影响它们。
const SAFE_ANCHOR_FALLBACK_M = 2000;
const clampSceneAnchor = (a: [number, number, number], bounds: SceneBounds): [number, number, number] => {
  const lo = (i: number) => (bounds ? bounds.min[i] - 2 : -SAFE_ANCHOR_FALLBACK_M);
  const hi = (i: number) => (bounds ? bounds.max[i] + 2 : SAFE_ANCHOR_FALLBACK_M);
  return [
    Math.max(lo(0), Math.min(hi(0), a[0])),
    Math.max(lo(1), Math.min(hi(1), a[1])),
    Math.max(lo(2), Math.min(hi(2), a[2])),
  ];
};

// ★ D6（2026-10-16）三套 TC 单一真源：摘除哪些 Gizmo 手柄。
//   恢复 XY/XZ 平面手柄（一次拖拽到位摆放商品），保留 YZ（侧面竖平面，最不常用）
//   与万能旋转球 XYZE 摘除。three 内置 raycast 命中顺序「轴优先于平面」，误触成本可控。
//   ★ 实例(:1688)/面板海报(:571)/标注(:1092)三套 TransformControls 必须同口径——
//     此前只改了实例侧，面板/标注侧仍是旧全砍集合，三套 Gizmo 手感割裂（第二批复审修复）。
const GIZMO_PLANE_KILL = new Set(['YZ', 'XYZE']);
/** 从 TransformControls 的 helper 上摘除被砍手柄（游离对象不渲染、拾取随之失效） */
const stripGizmoPlaneHandles = (helper: THREE.Object3D): void => {
  const doomed: THREE.Object3D[] = [];
  helper.traverse((o) => { if (GIZMO_PLANE_KILL.has(o.name)) doomed.push(o); });
  doomed.forEach((o) => o.parent?.remove(o));
};
import { Base3DViewer, type Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { useComposer } from '../store';
import { useSceneInstances, type ModelMetrics } from '../hooks/useSceneInstances';
import { useInstanceMotion } from '../hooks/useInstanceMotion';
import { usePanelSurfaces } from '../hooks/usePanelSurfaces';
import { useNoteSigns } from '../hooks/useNoteSigns';
import { useHotspotProjection } from '../hooks/useHotspotProjection';
import { isStreamInstance } from '../format';
import { pickDropTarget, isUsableBox, type DropCandidate } from '../dropTargeting';
import { readInstanceTransform as readInstanceTransformCore, applyInstanceTransform, compensatePivot } from '../transformMath';
import { TARGET_DISPLAY_HEIGHT_M, MAX_SCENE_PANELS, createPanelId, panelWorldAnchor, panelPlacementFromHit, normalizePanelYaw, panelYawOfNormal, type PanelPlacement, type ScenePanel } from '../types';
import { ROOM_SELECTION_ID } from '../types';
import { groundSnapY } from '../types';
import type { InstanceTransform } from '../types';
import type { Vec3 } from '../types';
import { buildCruiseSampler, buildCruiseTubeGeometry, effectiveCruiseSpeed, validCruiseWaypoints } from '../../../../utils/cruisePath';

/**
 * ★ 工具模型类型单源迁移（2026-09-16 组件化/插件化重构）：
 * CanvasTool / TransformMode / ViewPreset 定义在 `toolbar/toolRegistry`（工具注册表），
 * EditorPrefs 定义在模块根 `editorPrefs` —— 本文件 re-export 保持既有 import 路径兼容。
 * 新增工具 = 在 toolRegistry 的 TOOL_DEFINITIONS 加一条注册项，画布/工具栏零改动。
 */
export type { CanvasTool, TransformMode } from './toolbar/toolRegistry';
export type { EditorPrefs } from '../editorPrefs';
export { DEFAULT_EDITOR_PREFS } from '../editorPrefs';
import type { CanvasTool, TransformMode } from './toolbar/toolRegistry';
import { getPanelSubTool } from './toolbar/toolRegistry';
import type { EditorPrefs } from '../editorPrefs';
import { createRoomOccluder, removeRoomOccluder } from '@/showroom/roomOccluder';

/** ★ 相机手感基准（S3.27 降敏定稿 = 「中」档）；档位倍率见灵敏度 effect（慢 0.5× / 快 1.8×） */
const CAM_SPEED_BASE = { rotate: 0.55, pan: 0.7, zoom: 0.8 } as const;

/** 变换面板的实时数值（位置 XYZ / 欧拉角 XYZ 度 / 统一缩放） */
interface LiveTransform {
  x: number; y: number; z: number;
  rx: number; ry: number; rz: number;
  s: number;
}

/**
 * Object3D 世界姿态 → **实例摆放数值**（位置/欧拉角·度/统一缩放）。
 *
 * ★ 必须用 basis（资产校正矩阵）的逆做还原：挂载对象姿态 = 实例姿态 ∘ 基准，
 *   若直接回写 obj 的旋转，基准会被二次相乘 → 每拖一次模型就翻转/摇摆一次。
 *   实现与测试见 transformMath.ts（往返一致性用例已钉死）。
 */
const readInstanceTransform = (obj: THREE.Object3D, basis: THREE.Matrix4 | null) => {
  const v = readInstanceTransformCore(obj, basis);
  return { x: v.position[0], y: v.position[1], z: v.position[2], rx: v.rotation[0], ry: v.rotation[1], rz: v.rotation[2], s: v.scale };
};

/**
 * ★ 航点纯立体数字标记 —— 大号粗体数字 Sprite（主视觉）+ 底部小球（raycast 命中用）。
 * 设计原则：数字就是标记本身，一眼看清序号，不要多余几何体遮挡视线。
 * 选中态 = 金橙色底 + 深色字；普通态 = 紫色底 + 白字。
 * 世界尺寸每帧按屏幕占比重算（屏幕恒定约 18~22px，在任何尺度场景都清晰可读）。
 */
function createWaypointNumber(text: string, selected = false): { group: THREE.Group; label: THREE.Sprite; hitSphere: THREE.Mesh } {
  const group = new THREE.Group();

  // ── 主视觉：大号数字 Sprite（CanvasTexture 自绘，离线安全）──
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // 圆形底色（选中=金橙 / 普通=紫）
  ctx.clearRect(0, 0, size, size);
  if (selected) {
    // 金橙渐变底
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size * 0.48);
    grad.addColorStop(0, '#ffe58f');
    grad.addColorStop(1, '#faad14');
    ctx.fillStyle = grad;
  } else {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size * 0.48);
    grad.addColorStop(0, '#b37feb');
    grad.addColorStop(1, '#722ed1');
    ctx.fillStyle = grad;
  }
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 3, 0, Math.PI * 2);
  ctx.fill();

  // 描边（增加立体感）
  ctx.strokeStyle = selected ? '#d48806' : '#531dab';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 5, 0, Math.PI * 2);
  ctx.stroke();

  // 大号粗体数字
  ctx.fillStyle = selected ? '#5c2800' : '#ffffff';
  ctx.font = 'bold 62px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // 轻微阴影增强立体感
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetX = 1;
  ctx.shadowOffsetY = 1;
  ctx.fillText(text, size / 2, size / 2 + 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const labelMat = new THREE.SpriteMaterial({
    map: tex,
    depthTest: false,
    transparent: true,
  });
  const label = new THREE.Sprite(labelMat);
  label.renderOrder = 999;
  group.add(label);

  // ── 命中球（不可见，仅用于 raycast；**抓取热区**）──
  // ★ 半径 1（单位）→ 经「屏幕恒定缩放」后约 = 画布高度 4.4%（≈40px），是数字牌（约 20px）的 2 倍。
  //   原先写 0.01 时热区不到 1px，只有数字牌本身可命中——手稍微偏一点就抓空，
  //    PointerDown 落到 OrbitControls 上 → 变成「拖一下镜头飞走」（用户实测痛点）。
  const hitGeo = new THREE.SphereGeometry(1, 12, 12);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });   // 完全不可见
  const hitSphere = new THREE.Mesh(hitGeo, hitMat);
  hitSphere.userData.isWaypointHead = true;
  group.add(hitSphere);

  return { group, label, hitSphere };
}

/**
 * ★ 航点轨迹 → 立体管道几何：实现已收敛到 utils/cruisePath（单一真源），
 *   航点可视化与拖拽实时预览共用同一个 `buildCruiseTubeGeometry`。
 */

/** 视角预设（顶/前/左/右）：只切方位并框住内容，不改变「俯瞰锁定」状态 */
type ViewPreset = 'top' | 'front' | 'left' | 'right';

/**
 * 「好读」的网格单元尺寸：取 0.1/0.2/0.5/1/2/5/10… 中最接近 span/12 的值，
 * 使跨度上大约 8~16 格，便于俯视时目测间距（写进 UI「网格 N m」）。
 */
function niceGridCell(span: number): number {
  const raw = Math.max(span, 1e-3) / 12;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

export function SceneCanvas({
  tool,
  onToolChange,
  viewerRef: externalRef,
  transformMode,
  onTransformModeChange,
  captureRef,
  /** ★ 俯瞰（顶视）锁定态：提升到页面层，供工具栏「选项栏」同步控制（单一真源） */
  topView,
  onTopViewChange,
  previewPathRef,
  motionPreviewRef,
  pendingDropPoint,
  onPickPlacement,
  onClearPlacement,
  /** ★ 编辑器偏好（坐标系/吸附/显示开关/灵敏度…）；由页面层持有，画布据此驱动引擎 */
  editor,
  /** ★ 选中航点 id：提升到页面层（工具栏「删除选中航点」需要它），画布内部点选/拖拽仍回写 */
  selectedWaypointId,
  onSelectedWaypointIdChange,
  /** ★ 选中数据面板 id（S3.4）：非空时挂 XYZ 平移 Gizmo（面板迁移），与实例 Gizmo 互斥 */
  selectedPanelId,
  /** ★ 数据面板点选回写（S2）：命中面板置 id、命中实例/空白清空——页面层持有，右栏检查器消费 */
  onSelectedPanelIdChange,
  /** ★ 视角预设（顶/前/左/右）：SceneCanvas 注册 frameContentView 实现，工具栏「视角」段控件调用 */
  viewPresetRef,
}: {
  tool: CanvasTool;
  onToolChange: (t: CanvasTool) => void;
  viewerRef?: React.RefObject<Base3DViewerRef>;
  /** 当前变换模式（平移 / 旋转），仅 select 模式下生效 */
  transformMode?: TransformMode;
  /** 变换模式切换回调 */
  onTransformModeChange?: (mode: TransformMode) => void;
  /** ★ 干净截图（隐藏 Gizmo 后再截，海报不带坐标箭头）——由页面层创建并传给拍照按钮消费 */
  captureRef?: React.MutableRefObject<(() => string) | null>;
  /** ★ 俯瞰（顶视）锁定态：提升到页面层，供工具栏「选项栏」同步控制（单一真源） */
  topView: boolean;
  onTopViewChange: (v: boolean) => void;
  /** ★ 轨道巡航预览：由 SceneCanvas 注册，RoomPanel「预览巡航」调用（沿航点轨迹走一遍） */
  previewPathRef?: React.MutableRefObject<(() => void) | null>;
  /**
   * ★ 动效试播（2026-09-24）：由 SceneCanvas 注册，右栏「动效 → 试播」调用。
   *   对 `trigger:'click'` 的实例递增播放令牌 = 在编辑器里预览"点一下开始转"的效果。
   */
  motionPreviewRef?: React.MutableRefObject<((instanceId: string) => void) | null>;
  /** ★ 落点预览标记（用户已点选的「新商品落点」世界坐标）；null=未设定 */
  pendingDropPoint?: Vec3 | null;
  /** ★ 落点模式点击画布 → 回传世界坐标（SceneComposerPage 暂存为草稿落点） */
  onPickPlacement?: (p: Vec3) => void;
  /** ★ 清除草稿落点（Esc / 清除按钮） */
  onClearPlacement?: () => void;
  /** ★ 编辑器偏好（工具栏选项栏 + ⚙️ 设置单一真源） */
  editor: EditorPrefs;
  /** ★ 选中航点 id（受控，页面层持有） */
  selectedWaypointId: string | null;
  /** ★ 选中航点变化回调（画布内点选/拖拽回写） */
  onSelectedWaypointIdChange: (id: string | null) => void;
  /** ★ 数据面板点选回写（S2；可选：不接面板能力的宿主可不传） */
  onSelectedPanelIdChange?: (id: string | null) => void;
  /** ★ 选中数据面板 id（S3.4，可选）：非空即挂平移 Gizmo */
  selectedPanelId?: string | null;
  /** ★ 视角预设注册点：SceneCanvas 写入 frameContentView，工具栏「视角」段调用 */
  viewPresetRef?: React.MutableRefObject<((p: ViewPreset) => boolean) | null>;
}) {
  const { doc, selectedId, selectSource, selectSeq, select, silent, commit, undo, redo, updateNote } = useComposer();
  const internalRef = useRef<Base3DViewerRef>(null);
  const viewerRef = externalRef ?? internalRef;
  const stageRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // ── TransformControls 状态 ──
  const tcRef = useRef<TransformControls | null>(null);
  /** Gizmo 可视化 helper（干净截图时需要临时隐藏） */
  const tcHelperRef = useRef<THREE.Object3D | null>(null);
  const tcAttachedRef = useRef<string | null>(null);
  const draggingRef = useRef(false);
  /** 最近一次命中 Gizmo 手柄的时间戳（画布 click 的点选豁免；时间戳天然自愈不会卡死） */
  const gizmoHitAtRef = useRef(0);
  /** 本次按下后 Gizmo 是否真实移动过（objectChange 触发过）——区分「点击」与「拖拽」，防 commit 污染 undo 栈 */
  const movedRef = useRef(false);
  /** 变换模式镜像（TC 事件注册在空依赖 effect 中，直接读 prop 会拿到过期值） */
  const transformModeRef = useRef<TransformMode>('translate');
  transformModeRef.current = transformMode ?? 'translate';
  /** 文档镜像（拖拽回调里读最新实例变换，用于"未拖字段保持原值"） */
  const docRef = useRef(doc);
  docRef.current = doc;
  /** ★ 面板旋转拖拽草稿（rotate 模式）：拖拽中只记 yaw 不提交——rotationY 属结构签名，
   *  逐帧提交 = 每帧 removePanel+addPanel 重建贴片，Gizmo 正挂着的网格被销毁；松手一次性 commit。 */
  const panelYawDraftRef = useRef<number | null>(null);
  /** ★ 面板缩放拖拽基准（scale 模式）：按下瞬间的 size 与对象 scale——松手折算成新尺寸一次性提交 */
  const panelScaleBaseRef = useRef<{ w: number; h: number; sx: number; sy: number } | null>(null);

  // ── 轨道巡航（path 模式）状态 ──
  /** 当前选中的航点 id（受控：页面层持有，画布内点选/拖拽回写） */
  const setSelectedWaypointId = onSelectedWaypointIdChange;
  /** 航点标记对象（供画布点选 raycast），userData.wpId 存 id */
  const waypointObjsRef = useRef<THREE.Object3D[]>([]);
  /** 当前航点管道 Mesh（拖拽时只重建它的几何，避免整组重建 → 拖拽才顺滑） */
  const waypointTubeRef = useRef<THREE.Mesh | null>(null);
  /**
   * ★ 航点拖拽会话（2026-09-16 用户诉求：把航点/轨道拖到合适位置，修正过于曲折的线路）。
   * 拖拽期间**不改文档**（避免每帧触发整组重建：航点数字牌是 CanvasTexture，重建代价高），
   * 只直接移动标记对象 + 重建管道几何；松手时一次性 commit（undo 友好）。
   */
  const wpDragRef = useRef<{
    id: string;
    /**
     * ★ 拖拽平面 = **过航点、法线朝相机**的平面（three.js DragControls 同款）。
     * 为什么不用「过航点高度的水平面」：视线接近水平时，射线与水平面几乎平行 →
     * 交点飞到天边，航点一拖就"飘走"（用户实测）。相机朝向的平面与视线近乎垂直，
     * 命中点始终在航点附近、位移与鼠标严格成比例，任意视角都稳定。
     */
    plane: THREE.Plane;
    /** 按下瞬间「射线 ∩ 拖拽平面」的命中点（位移基准） */
    startHit: THREE.Vector3;
    /** 拖拽起点（航点位置 + 注视点），用于计算纯平移增量 */
    startPos: Vec3;
    startTarget: Vec3;
    pointerId: number;
    /**
     * ★ 垂直模式（按下时按住 Shift）：拖动改**航点高度 y**（上下幅度），X/Z 不变。
     *   在按下瞬间定死模式（拖到一半按 Shift 不切，避免基准切换导致跳变）。
     */
    vertical: boolean;
    /** 垂直模式的基准：按下时的屏幕 y + 该航点深度处「每像素多少米」 */
    startClientY: number;
    worldPerPixel: number;
    /** 是否真实移动过（区分「拖拽」与「点选飞行」） */
    moved: boolean;
    /** 最近一次计算出的新位置/注视点（松手时落库） */
    lastPos: Vec3;
    lastTarget: Vec3;
  } | null>(null);
  /**
   * 刚结束拖拽的时间戳 → 吞掉随之而来的 click（否则会误触发「飞到该航点」）。
   * ★ 用**时间戳**而非布尔：万一个别浏览器拖拽后不补发 click，布尔会永久卡死吞掉后续点击；
   *   时间戳窗口（350ms）自动过期，与 gizmoHitAtRef 同一自愈套路。
   */
  const wpDragEndAtRef = useRef(0);
  /**
   * ★ 俯瞰（顶视）调整模式：把相机切到「从上方俯视整条轨道」并**锁定旋转**（底模视角固定），
   *   便于在平面上拖拽航点调线（用户诉求 2026-09-16）。退出时还原进入前的机位与旋转开关。
   *   ★ topView 已提升到页面层（单一真源）：`topView` 读页面值，`setTopView` 即 onTopViewChange。
   */
  const setTopView = onTopViewChange;
  const topViewSavedRef = useRef<{
    position: Vec3;
    target: Vec3;
    zoom: number;
    fov: number;
    enableRotate: boolean;
  } | null>(null);
  /** 预览令牌：用户交互/切换即 ++，让正在跑的预览 self-exit */
  const previewTokenRef = useRef(0);
  const previewRafRef = useRef(0);
  /** ★ 预览巡航期间被接管的 OrbitControls 开关原值（autoRotate/damping）；null=未接管 */
  const previewOcRestoreRef = useRef<{ autoRotate: boolean; damping: boolean } | null>(null);
  /** ★ 预览 seize 监听器的清理函数（2026-09-23 质量审）：此前每次预览 addEventListener(once)
   *   只在用户交互时才自动移除 —— 连续预览不交互会累积监听器；改为显式登记、释放时移除 */
  const previewSeizeCleanupRef = useRef<(() => void) | null>(null);
  /** ★ S3.20 面板拖拽修饰键（原型同款）：Alt=锁 Z 贴墙、Shift=0.1m 吸附；拖拽起步 Z 供 Alt 回锚 */
  const panelDragAltRef = useRef(false);
  const panelDragShiftRef = useRef(false);
  const panelDragStartZRef = useRef<number | null>(null);
  /** ★ S3.23 场景安全域：底模包围盒（min/max），拖拽/手输写入按它 +2m 余量钳制 */
  const sceneBoundsRef = useRef<SceneBounds>(null);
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
          // ★ 落到「点击处表面高度」而非世界地面（公式唯一定义在 types.groundSnapY）
          const posY = groundSnapY(metrics.bottomM, scale, it.fit.groundY);
          return {
            ...it,
            transform: {
              ...it.transform,
              scale,
              position: [it.transform.position[0], posY, it.transform.position[2]],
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

  // ★ P2 闪烁修复：稳定 Base3DViewer 回调引用（否则每次渲染新函数，React.memo 浅比较失效）
  const handleRoomLoadComplete = useCallback(() => {
    setReady(true);
    setLoadError(null);
  }, []);
  const handleRoomLoadError = useCallback((err: Error | null) => {
    const url = doc.room?.model.url ?? '（未知）';
    const fmt = doc.room?.model.format ?? '（未知）';
    const name = doc.room?.model.name ?? '（未知）';
    console.error(`[SceneCanvas] 空间底模加载失败`, { url, format: fmt, name, rawError: err });
    setLoadError(err?.message || `模型「${name}」(${fmt}) 加载失败，请检查文件 URL 是否有效：${url}`);
  }, [doc.room?.model.url, doc.room?.model.format, doc.room?.model.name]);

  /**
   * ★ 枢轴归一存量迁移（修「XYZ 世界坐标与实际模型不在一个点位」）：
   * 模型几何自带烘焙偏移时，挂载会把内容平移 −pivot（摆放位置=视觉底面中心）。
   * 对旧数据（pivotDone 未标记）需同步把 doc 位置补偿 R·s·pivot —— **视觉保持原地不动**，
   * 之后 Gizmo/落点/坐标读数与视觉完全一致。silent 更新（不进撤销栈），fit 记账防重复迁移。
   * ★ 补偿公式单源：transformMath.compensatePivot（与前台旧快照补偿共用，勿手写第二份）。
   */
  const handlePivotFix = useCallback(
    (instanceId: string, pivot: [number, number, number]) => {
      silent((d) => ({
        ...d,
        instances: d.instances.map((it) => {
          if (it.instanceId !== instanceId || it.fit?.pivotDone) return it;
          return {
            ...it,
            transform: {
              ...it.transform,
              ...compensatePivot(
                { position: it.transform.position, rotation: it.transform.rotation, scale: it.transform.scale },
                pivot,
              ),
            },
            fit: { ...it.fit, pivot, pivotDone: true },
          };
        }),
      }));
    },
    [silent],
  );

  // ★ P1 闪烁修复：稳定 instances 引用——仅当实例结构性变化（增/减/模型URL/变换值）时
  //   才生成新引用。编辑 info/alias/notes 等不影响 3D 挂载的字段不再触发
  //   useSceneInstances 的 effect 重跑，切断「编辑运营信息 → 画布重渲染」链路。
  const prevInstancesKeyRef = useRef<string>('');
  // ★ 2026-10-02 修复「稳定化空转」：此前两个分支都 `return doc.instances` —— 结构性 key 未变
  //   时返回的仍是**本次**的新引用，引用从不保持，注释宣称的「切断编辑运营信息 → 画布重渲染」
  //   实际从未生效。现在缓存上一次的引用：key 不变则原样返回它（引用稳定），
  //   只有真的结构变化（增/减/换模型/改变换）才换新引用。
  const stableInstancesRef = useRef(doc.instances);
  const stableInstances = useMemo(() => {
    // 只提取 3D 挂载关心的字段做比较（id/url/transform/format），忽略 info/notes/alias 等
    const key = JSON.stringify(doc.instances.map((it) => ({
      id: it.instanceId, url: it.model.url, t: it.transform, f: it.model.format,
    })));
    if (key === prevInstancesKeyRef.current) return stableInstancesRef.current;
    prevInstancesKeyRef.current = key;
    stableInstancesRef.current = doc.instances;
    return doc.instances;
  }, [doc.instances]);

  const { status, worldToLocal, getObject3D, getMatrix, getBasis } = useSceneInstances({
    viewerRef,
    ready,
    instances: stableInstances,
    onModelMetrics: handleModelMetrics,
    onError: (id, msg) => setErrors((e) => ({ ...e, [id]: msg })),
    onPivotFix: handlePivotFix,
  });

  // ★ 实例动效（2026-09-24 P1 自转）：编辑器即所见即所得——与展厅同一 hook 驱动。
  //   30fps 上限（编辑期省电，3DGS 持续渲染代价真实）；离屏自动暂停；Gizmo 拖拽期间让位
  //   （draggingRef 由实例 TC 逐帧写入，动效必须停手否则两边打架）。
  // ★ 动效试播令牌（2026-09-24）：递增 = 从头播放一次（trigger:'click' 的实例用它预览）
  const [playTokens, setPlayTokens] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!motionPreviewRef) return;
    motionPreviewRef.current = (instanceId: string) => {
      setPlayTokens((prev) => ({ ...prev, [instanceId]: (prev[instanceId] ?? 0) + 1 }));
    };
    return () => { motionPreviewRef.current = null; };
  }, [motionPreviewRef]);

  //   ★ 注意 instances 传 `doc.instances`（而非 stableInstances）：后者稳定性 key 只比
  //     id/url/transform/format —— 改速度/转轴/触发方式不会换引用，动效参数会"改了不生效"。
  useInstanceMotion({
    viewerRef,
    ready,
    instances: doc.instances,
    getObject3D,
    maxFps: 30,
    containerRef: stageRef,
    pausedRef: draggingRef,
    playTokens,
  });

  // ★ 投影用完整世界矩阵（含资产基准校正）——与锚点采集 worldToLocal 同源，标注才不偏位
  const pins = useHotspotProjection({ viewerRef, containerRef: stageRef, instances: stableInstances, getMatrix });
  // ★ 真 3D 数据面板（S1.5）：编辑器画布与展厅共用 panelSurfaceRenderer —— 所见即所得，
  //   顺带解决「编辑器画布看不到面板」的遗留；编辑态只渲染示意视图（字段占位，不取数）。
  //   引用稳定化同 stableInstances 范式：`?? []` 每次渲染都是新数组，会让同步 effect 空转。
  const stablePanels = useMemo(() => doc.panels ?? [], [doc.panels]);
  const { pickPanel, getPanelObject } = usePanelSurfaces({ viewerRef, ready, panels: stablePanels, instances: stableInstances, cullM: doc.panelCullM, containerRef: stageRef, enableVideoScrub: true });

  // ★ 标注展签（2026-09-21 A+B 混合）：编辑器画布与展厅共用 noteSignRenderer ——
  //   徽章常显、点击展开立柱/引线卡片；开关沿用「设置 → 显示说明标注」（原先是死开关）。
  //   同一时刻只展开一张（key = `${instanceId}:${noteId}`，noteId 只在实例内唯一）。
  const { pickNote, toggleNote, expandNote, getObject3D: getNoteObject3D } = useNoteSigns({
    viewerRef, ready, instances: stableInstances, enabled: editor.showNotes,
    activeProductKey: selectedId, getMatrix, getObject3D,
  });

  // ── 数据面板平移 Gizmo（S3.4）：选中面板 → 挂 XYZ 手柄，拖拽即改锚点（面板迁移/精调）──
  //   ★ 独立一个 TransformControls（不复用实例那把）：实例 Gizmo 的事件闭包强绑实例语义
  //     （instances / getBasis / transformMode），复用会让两套语义互相污染；
  //     两个 TC 各自只在被 attach 时渲染手柄，互不干扰。
  const panelTcRef = useRef<TransformControls | null>(null);
  const panelTcHelperRef = useRef<THREE.Object3D | null>(null);
  const panelProxyRef = useRef<THREE.Object3D | null>(null);
  // ★ 标注拖拽定位（2026-10-02）：选中展签 → 挂 Gizmo 拖拽改锚点
  const [selectedNoteKey, setSelectedNoteKey] = useState<string | null>(null);
  const noteTcRef = useRef<TransformControls | null>(null);
  const noteTcHelperRef = useRef<THREE.Object3D | null>(null);
  const noteDraggingRef = useRef(false);
  const noteKeyRef = useRef<{ instanceId: string; noteId: string } | null>(null);
  /**
   * ★ 当前 Gizmo 实际挂载的对象（S3.9）：优先**面板真实网格**，未挂载时回退代理。
   * 拖拽回读以此为准 —— 与商品实例「挂真实对象」完全同构。
   */
  const panelDragObjRef = useRef<THREE.Object3D | null>(null);
  const panelIdRef = useRef<string | null>(null);
  const panelDraggingRef = useRef(false);
  const panelMovedRef = useRef(false);
  panelIdRef.current = selectedPanelId ?? null;   // 事件闭包读最新值（本 effect 空依赖）

  useEffect(() => {
    if (!ready || !stageRef.current || !viewerRef.current) return;
    const viewer = viewerRef.current;
    const scene = viewer.getScene();
    const camera = viewer.getCamera();
    const canvas = stageRef.current.querySelector('canvas') as HTMLCanvasElement | undefined;
    if (!scene || !camera || !canvas) return;

    const proxy = new THREE.Object3D();   // 坐标载体：不参与渲染，只给 TC 挂
    proxy.visible = false;
    scene.add(proxy);
    panelProxyRef.current = proxy;

    const tc = new TransformControls(camera as THREE.Camera, canvas);
    tc.setSize(0.9);
    // 初值 world；真正的坐标系/吸附由下方「编辑器偏好 → Gizmo」effect 统一驱动（与实例手柄同一真源）
    tc.setSpace('world');
    // ★ Gizmo 模式跟随工具栏（2026-10-01 用户定稿「切了旋转，模型/图片/视频都得是这个工具，别搞混」）：
    //   此前面板固定 translate（旋转只能走检查器「朝向」）——现在旋转/缩放手柄也直接给：
    //   旋转 → rotationY（竖直贴片只允许绕 Y，倾斜当场归零）；缩放 → size.w/h（松手折算提交）。
    tc.setMode(transformModeRef.current);
    const helper = typeof (tc as any).getHelper === 'function'
      ? ((tc as any).getHelper() as THREE.Object3D)
      : (tc as unknown as THREE.Object3D);
    // ★ 与实例 Gizmo 同款精简（单一真源 GIZMO_PLANE_KILL，D6 后保留 XY/XZ 平面手柄）
    stripGizmoPlaneHandles(helper);
    scene.add(helper);
    panelTcRef.current = tc;
    panelTcHelperRef.current = helper;

    // ★ 与实例 Gizmo 同款控制互斥（S3.6 补齐）：**轨道 + 飞行都要禁**——
    //   此前面板只禁轨道：飞行控制器在拖拽中仍响应鼠标 → 相机被同时转动，
    //   整个空间（底模）看起来跟着面板一起移动/摆动（用户实测反馈「拖面板底模也跟着动」）。
    const setControls = (enabled: boolean) => {
      try {
        const oc = viewer.getOrbitControls?.();
        if (oc) oc.enabled = enabled;
      } catch { /* ignore */ }
      try { ((viewer as any).getFlyControls?.() ?? { enabled: false }).enabled = enabled; } catch { /* ignore */ }
    };

    tc.addEventListener('mouseDown', () => { gizmoHitAtRef.current = Date.now(); });

    /**
     * ★ S3.8 拖拽不变量守卫（用户实测：拖面板时"底模跟着动"）。
     *
     * 契约（与商品 Gizmo 对齐）：**面板拖拽只允许改 `panels[].anchor`** ——
     * 底模对象与相机位姿在整个拖拽期间必须保持不变（商品拖拽即如此）。
     * 代码审计已排除所有「改底模数据」的路径，故此处按**硬不变量**兜底：
     *   拖拽开始快照 → 拖拽中/松手每次检查，任何漂移**当场还原**并告警一次（把真凶写进控制台）。
     */
    const guardRoom = { p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() };
    const guardParent = { obj: null as THREE.Object3D | null, p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() };
    /** ★ S3.27：高斯宿主（SparkRenderer）单独看守——流式 SOG 房间的可见内容在这里，
     *  若 getModel() 返回的不是它（占位壳），守卫盯错对象 =「塔在动而守卫无感」的盲区 */
    const guardSplat = { obj: null as THREE.Object3D | null, p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() };
    const guardCam = { p: new THREE.Vector3(), q: new THREE.Quaternion(), t: new THREE.Vector3() };
    let guardWarned = false;
    /** ★ S3.11：拖拽期间被接管的「阻尼开关」原值（松手还原）——见 guardSnapshot 的「结清」说明 */
    let guardDampingPrev: boolean | null = null;
    /** ★ S3.21：拖拽期间被置换的 oc.update 本体（松手还原）——保证级隔离的钥匙 */
    let ocUpdateOrig: (() => void) | null = null;
    /** ★ S3.15：拖拽期间被接管的「自转开关」原值（松手还原）——双重保险 + 判别实验 */
    let guardAutoRotatePrev: boolean | null = null;
    /**
     * ★ 是否已武装（S3.8 自审修复 P0）：只有**拖拽开始时快照过**才允许还原。
     * 否则快照还是零向量，「未武装就还原」会把相机/底模拉回世界原点（守卫自己制造新 bug）。
     */
    let guardArmed = false;
    /**
     * ★ S3.12 写入方取证（write-barrier）：「相机位姿漂移〔有人直写相机位置〕位移 229.7mm」连续两轮
     *   指向"直写相机"，但静态审计已穷尽已知调用方仍无法确证 → 改为**运行时抓现行**：
     *   拖拽期间拦截 `cam.position` 的写入方法，首个**真实改变**的写入记录「方法 + 调用栈前两帧」，
     *   随告警一起进提示条 —— 谁在写、写在哪个文件哪一行，一次抓住。
     *   三道过滤防误抓：① mute（守卫自身还原）；② 栈含 OrbitControls（three 内部 update 的恒等回写）；
     *   ③ 仅记首个（不刷屏）。松手即卸载，不留长期开销。
     */
    const guardTap = {
      installed: false,
      last: '',
      mute: false,
      restores: [] as Array<() => void>,
    };
    const installGuardTap = (cam: THREE.Camera | null) => {
      if (!cam || guardTap.installed) return;
      guardTap.installed = true;
      guardTap.last = '';
      const p = cam.position;
      const capture = (api: string) => {
        if (!guardArmed || guardTap.mute || guardTap.last) return;
        // ★ S3.13 校准：不再按「栈里有没有 OrbitControls」做过滤——那会**屏蔽掉真凶**
        //   （若另一个 OrbitControls 实例/autoRotate 在推相机，写入栈正是 OrbitControls）；
        //   改为**精准豁免**：只豁免 `position.copy(本实例的 oc.target)` 这一种恒等前奏（见下）。
        const frames = (new Error().stack || '').split('\n')
          .map((s) => s.trim())
          .filter((s) => s.startsWith('at ') && !s.includes('guardTap'))
          .slice(0, 2)
          .map((s) => s.replace(/https?:\/\/[^\s)]+\//g, '').replace(/^at\s+/, ''))
          .join(' ← ');
        guardTap.last = `${api} @ ${frames || '未知调用栈'}`;
      };
      const ocRef = viewer.getOrbitControls?.() ?? null;
      const changed = (x: number, y: number, z: number) =>
        Math.abs(x - p.x) + Math.abs(y - p.y) + Math.abs(z - p.z) > 1e-5;   // 值未变不算"写入"
      const posAny = p as unknown as Record<string, unknown>;
      const origCopy = p.copy.bind(p);
      const origSet = p.set.bind(p);
      const origLerp = p.lerpVectors.bind(p);
      posAny.copy = function guardTapProxyCopy(v: THREE.Vector3) {
        // 豁免：OrbitControls.update() 的恒等前奏 `position.copy(oc.target)`（紧接 .add() 还原成原值）。
        // 仅豁免"参数恰为本轨道目标对象"的那一次；其它 copy（含**另一个** OrbitControls 实例的 update）照抓。
        if (v !== ocRef?.target && changed(v.x, v.y, v.z)) capture('copy');
        return origCopy(v);
      };
      // ★ S3.21 补盲区：oc.update() 真正位移相机的是紧随其后的 `position.add(偏移)`——
      //   它绕过 copy/set/lerpVectors 三个拦截点（1724mm/帧 未捕获的原因）。判定基准 =
      //   **守卫快照位**（结果偏离快照才算真移动，恒等往返不误报）。
      const origAdd = p.add.bind(p);
      posAny.add = function guardTapProxyAdd(v: THREE.Vector3) {
        const nx = p.x + v.x, ny = p.y + v.y, nz = p.z + v.z;
        if (Math.abs(nx - guardCam.p.x) + Math.abs(ny - guardCam.p.y) + Math.abs(nz - guardCam.p.z) > 1e-5) {
          capture('add');
        }
        return origAdd(v);
      };
      posAny.set = function guardTapProxySet(x: number, y: number, z: number) { if (changed(x, y, z)) capture('set'); return origSet(x, y, z); };
      posAny.lerpVectors = function guardTapProxyLerp(a: THREE.Vector3, b: THREE.Vector3, t: number) {
        if (changed(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t)) capture('lerpVectors');
        return origLerp(a, b, t);
      };
      guardTap.restores.push(() => { posAny.copy = origCopy; posAny.set = origSet; posAny.lerpVectors = origLerp; posAny.add = origAdd; });
    };
    const uninstallGuardTap = () => {
      if (!guardTap.installed) return;
      guardTap.restores.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
      guardTap.restores = [];
      guardTap.installed = false;
    };
    const drifted = (o: THREE.Object3D, p: THREE.Vector3, q: THREE.Quaternion, s: THREE.Vector3) =>
      !o.position.equals(p) || !o.quaternion.equals(q) || !o.scale.equals(s);
    const guardSnapshot = () => {
      const m = viewer.getModel?.() as THREE.Object3D | null;
      if (m) {
        guardRoom.p.copy(m.position); guardRoom.q.copy(m.quaternion); guardRoom.s.copy(m.scale);
        // ★ 父节点也要快照（如 SparkRenderer 层）：只守本地变换会漏掉「父层漂移」这类移动
        guardParent.obj = m.parent ?? null;
        if (guardParent.obj) {
          guardParent.p.copy(guardParent.obj.position);
          guardParent.q.copy(guardParent.obj.quaternion);
          guardParent.s.copy(guardParent.obj.scale);
        }
      }
      // ★ S3.27：高斯宿主入册（与底模/父层同权看守）——流式 SOG 房间的可见内容在 SparkRenderer，
      //   getModel() 若返回的是占位壳，可见塔在动而守卫无感 = 最后一类盲区
      const sp = (viewer as { getSplatHost?: () => THREE.Object3D | null }).getSplatHost?.() ?? null;
      guardSplat.obj = sp && sp !== m ? sp : null;   // 与底模同一对象时不重复看守
      if (guardSplat.obj) {
        guardSplat.p.copy(guardSplat.obj.position);
        guardSplat.q.copy(guardSplat.obj.quaternion);
        guardSplat.s.copy(guardSplat.obj.scale);
      }
      const cam = viewer.getCamera();
      const oc = viewer.getOrbitControls?.();
      // ★ S3.11 阻尼残量「结清」（假警报根治）：Base3DViewer 常开 enableDamping，而
      //   OrbitControls.update() **不受 enabled=false 约束**——起步前若残留旋转/平移阻尼
      //   （刚拨过滚轮、刚转过视角），拖拽期间它仍会逐帧推相机，与守卫的逐帧还原互相拉扯
      //   （弹「相机位姿漂移」= 两者在打架，不代表真有外力）。
      //   结清法：临时关阻尼 → 同步 update() 一次性吃掉残量（此后 _sphericalDelta/_panOffset 归零）
      //   → 再快照位姿。此后若仍告警，就是**真有外力**在移动相机；告警自带位移量 + 漂移指纹（见 guardRestore）。
      guardDampingPrev = oc ? !!oc.enableDamping : null;
      if (oc) {
        try { oc.enableDamping = false; oc.update(); } catch { /* ignore */ }
      }
      // ★ S3.15 自转钉死（双重保险 + 判别实验）：Viewer 内建 autoRotate 曾因快照初值 bug 被误置 true
      //   （S3.14 已修根因：快照初值改取 prop）。此处拖拽期间再钉一次 false：
      //   ① 兜底——即使还有别的路径写 true，拖拽期间也不会被自转污染；
      //   ② 判别——若钉死后**仍**出现「相机位姿漂移」，即可彻底排除 autoRotate，
      //      按提示条里的「写入方/未捕获」信息进入下一层定位。
      guardAutoRotatePrev = oc ? !!oc.autoRotate : null;
      if (oc) {
        try { oc.autoRotate = false; } catch { /* ignore */ }
      }
      // ★ S3.21 保证级隔离（一次性解决的核心）：OrbitControls 影响相机的**唯一通道**就是
      //   update()（enabled 只拦输入，不拦 update 的内部结算——残量/自转都从这走）。
      //   拖拽期间把 update 本体临时置空：无论内部什么状态，轨道**物理无法**改写相机
      //   ⇒「拖面板只动面板」从守卫兜底升级为结构性保证。松手 guardRelease 还原本体。
      ocUpdateOrig = oc ? oc.update.bind(oc) : null;
      if (oc) {
        try { (oc as unknown as { update: () => void }).update = () => {}; } catch { /* ignore */ }
      }
      if (cam) { guardCam.p.copy(cam.position); guardCam.q.copy(cam.quaternion); }
      if (oc) {
        guardCam.t.copy(oc.target);
        // ★ S3.13：同步给 OrbitControls 打一份「权威存档」——还原时用 reset() 全量回锚
        //   （位置/目标/zoom + 内部球坐标重算），比手工 copy 更抗版本内部状态差异。
        try { (oc as unknown as { saveState?: () => void }).saveState?.(); } catch { /* ignore */ }
      }
      guardWarned = false;
      guardArmed = true;
      installGuardTap(cam);   // ★ S3.12：武装取证——拖拽期间任何"真实改变相机位置"的写入都会被记录来源
      // ★ S3.24 层级自检（用户反复报「面板跟着底模动/不是世界坐标」——若面板网格被挂进了
      //   底模子树、或其本地位≠世界位（存在父变换），这里一次拖拽就能定案）：
      //   ① 父节点链（应=Scene 直挂）；② 本地位 vs 世界位（场景直挂时两者必须相等）。
      const pm = (panelDragObjRef.current ?? proxy) as THREE.Object3D | null;
      if (pm) {
        const pw = pm.getWorldPosition(new THREE.Vector3());
        const chain: string[] = [];
        let n: THREE.Object3D | null = pm.parent;
        for (let i = 0; n && i < 4; i += 1) {
          chain.push(`${n.type}${n.name ? `:${n.name}` : ''}`);
          n = n.parent;
        }
        const parentDesc = chain.join(' ← ') || '（无父节点）';
        const offAxis = pm.position.distanceTo(pw);
        console.warn(
          `[SceneCanvas/S3.24] 面板网格层级自检 → 父链: ${parentDesc}；本地位(${pm.position.toArray().map((v) => v.toFixed(3)).join(',')}) ` +
            `世界位(${pw.toArray().map((v) => v.toFixed(3)).join(',')})${offAxis > 1e-6 ? ` ⚠ 本地≠世界(偏差${offAxis.toFixed(3)}m)=存在父变换` : ' =本地即世界 ✓'}`,
        );
        if (offAxis > 0.01 || !/Scene/.test(parentDesc)) {
          message.warning(
            `面板网格挂在「${parentDesc}」下${offAxis > 0.01 ? `且本地≠世界（偏差 ${offAxis.toFixed(2)}m）` : ''}——这就是「跟着底模」的机制`,
            8,
          );
        }
      }
      // ★ S3.27 底模身份对照：一次拖拽定案「守卫盯的是不是可见塔」——
      //   getModel 与 splatHost 是否同一棵树；若不同且 splat 不在底模子树 → 上一版守卫是盲的
      const inSubtree = (root: THREE.Object3D | null, node: THREE.Object3D | null): boolean => {
        if (!root || !node) return false;
        let n: THREE.Object3D | null = node;
        while (n) { if (n === root) return true; n = n.parent; }
        return false;
      };
      const mm = viewer.getModel?.() as THREE.Object3D | null;
      const desc = (o: THREE.Object3D | null) => (o ? `${o.type}:${o.name || '(匿名)'}` : 'null');
      console.warn(
        `[SceneCanvas/S3.27] 底模身份 → getModel=${desc(mm)}${mm ? ` children=${mm.children.length}` : ''}；` +
        `splatHost=${desc(sp)}；同一对象=${sp && mm ? sp === mm : 'n/a'}；` +
        `splat在底模子树=${sp && mm ? inSubtree(mm, sp) : 'n/a'}`,
      );
    };
    const guardRestore = () => {
      if (!guardArmed) return;   // ★ 未武装绝不动作（P0）
      const hits: string[] = [];
      // ① 父节点（先还原，随后本地比较才有效）
      if (guardParent.obj && drifted(guardParent.obj, guardParent.p, guardParent.q, guardParent.s)) {
        hits.push('底模父节点漂移');
        guardParent.obj.position.copy(guardParent.p);
        guardParent.obj.quaternion.copy(guardParent.q);
        guardParent.obj.scale.copy(guardParent.s);
      }
      // ② 底模对象本身
      const m = viewer.getModel?.() as THREE.Object3D | null;
      if (m && drifted(m, guardRoom.p, guardRoom.q, guardRoom.s)) {
        hits.push(`底模变换漂移 ${m.position.toArray().map((v) => Number(v.toFixed(3))).join(',')}`);
        m.position.copy(guardRoom.p); m.quaternion.copy(guardRoom.q); m.scale.copy(guardRoom.s);
      }
      // ②b ★ S3.27：高斯宿主漂移（可见塔的真正载体；与底模/父层同权还原）
      if (guardSplat.obj && drifted(guardSplat.obj, guardSplat.p, guardSplat.q, guardSplat.s)) {
        hits.push(`高斯宿主漂移 ${guardSplat.obj.position.toArray().map((v) => Number(v.toFixed(3))).join(',')}`);
        guardSplat.obj.position.copy(guardSplat.p);
        guardSplat.obj.quaternion.copy(guardSplat.q);
        guardSplat.obj.scale.copy(guardSplat.s);
      }
      // ③ 相机位姿（含轨道目标）——★ S3.11：带**阈值**（亚可见抖动不算）+ **漂移指纹**（指名机制）
      const cam = viewer.getCamera();
      const oc = viewer.getOrbitControls?.();
      if (cam) {
        const dPos = cam.position.distanceTo(guardCam.p);                              // 米
        const dAng = THREE.MathUtils.radToDeg(cam.quaternion.angleTo(guardCam.q));     // 度
        const dTgt = oc ? oc.target.distanceTo(guardCam.t) : 0;                        // 米
        if (dPos > 1e-4 || dAng > 0.05) {   // 0.1mm / 0.05° 以内视为噪声（阻尼结清后的自然抖动）
          // 指纹三种：轨道被驱动（相机+目标同步移动）/ 有人改目标 / 有人直写相机位置（如飞行动画）
          const sig = dTgt > 1e-4
            ? (dPos > 1e-4 ? '轨道被驱动(相机+目标同步)' : '有人改轨道目标')
            : (dPos > 1e-4 ? '有人直写相机位置' : '仅姿态变化');
          hits.push(`相机位姿漂移〔${sig}〕位移${(dPos * 1000).toFixed(1)}mm/转${dAng.toFixed(2)}°/目标${(dTgt * 1000).toFixed(1)}mm`);
          guardTap.mute = true;   // ★ S3.12：守卫自身的还原写入不进取证（否则自己抓自己）
          // ★ S3.13：优先走 OrbitControls 权威还原（saveState→reset，位置/目标/zoom 与内部球坐标一并回锚），兜底才手工 copy
          try {
            const ocAny = oc as unknown as { reset?: () => void } | null;
            if (ocAny?.reset) ocAny.reset();
            else {
              cam.position.copy(guardCam.p); cam.quaternion.copy(guardCam.q);
              if (oc) oc.target.copy(guardCam.t);
            }
          } catch {
            cam.position.copy(guardCam.p); cam.quaternion.copy(guardCam.q);
            if (oc) oc.target.copy(guardCam.t);
          }
          guardTap.mute = false;
        }
      }
      if (hits.length && !guardWarned) {
        guardWarned = true;
        console.warn('[SceneCanvas/S3.8] 面板拖拽期间检测到非预期漂移（已自动还原）→', hits.join('；'), new Error().stack);
        // ★ S3.10：**可见化**告警——用户不需要开 DevTools：拖动时异常一旦发生，屏幕上直接弹提示条，
        //   把「底模漂移 / 父节点漂移 / 相机漂移」指名道姓报出来（真凶定位不再依赖控制台）。
        // ★ S3.12：把**写入方**（方法 + 文件:行号）一并报出来——"谁在动相机"不再靠猜。
        // ★ S3.13：抓不到写入方时**显式声明**（=非 position 直写，疑为轨道内部状态），两种分支都能一次定案。
        // ★ S3.16 提示收敛（用户反馈"没必要显示这么多，可以用图标"）：屏幕只留**图标 + 一行短讯**，
        //   完整的漂移指纹 / 写入方证据进 console.warn（排查用，不打扰现场操作）。
        // ★ S3.18 保留一个**每帧位移量**（mm）——守卫已是每帧检查，这个数就是"驱动源的真实速率"：
        //   ~5mm 级 = 自转类（0.1°/帧）；~0 级 = 噪声；大值 = 外部直写。用户念一个数就能定案。
        const shortName = hits[0].replace(/[〔 ].*$/, '');
        const mm = /位移([\d.]+)mm/.exec(hits[0] ?? '')?.[1];
        message.warning({
          icon: <WarningOutlined style={{ color: '#faad14' }} />,
          content: `已阻止一次异常移动 · ${shortName}${mm ? ` · ${mm}mm/帧` : ''}`,
          duration: 4,
        });
        if (guardTap.last) console.warn('[SceneCanvas/S3.16] 写入方 →', guardTap.last);
        console.warn('[SceneCanvas/S3.16] 完整证据 →', hits);
      }
    };

    /**
     * 松手收尾：还原拖拽期间接管的开关（阻尼）+ 解除武装。
     * ★ S3.11：与 guardSnapshot 严格成对——任何退出路径（dragging-changed(false) / window mouseup /
     *   异常中断自愈 / 组件卸载）都必须走到这里，否则「阻尼被永久关闭」会传染给整个编辑器。
     */
    // ★ S3.16 每帧守卫：不再等 gizmo 移动（objectChange）才检查——缓慢的持续漂移会在两次移动之间
    //   悄悄累积（实测一次报出 31°/1775mm，正是这个盲区）。改为拖拽期间**每帧**检查：
    //   ① 任何漂移当帧即被还原（用户完全无感）；② 上报量=真实每帧速率（~0.1°/帧即自转类驱动，一眼可判）。
    let guardRaf = 0;
    const guardTick = () => {
      if (!panelDraggingRef.current) { guardRaf = 0; return; }
      guardRestore();
      guardRaf = requestAnimationFrame(guardTick);
    };

    const guardRelease = () => {
      if (guardRaf) { cancelAnimationFrame(guardRaf); guardRaf = 0; }
      const oc = viewer.getOrbitControls?.();
      // ★ S3.21：还原本体 update（必须最先做——后续还原动作依赖真实的 update 语义）
      if (oc && ocUpdateOrig) {
        try { (oc as unknown as { update: () => void }).update = ocUpdateOrig; } catch { /* ignore */ }
      }
      ocUpdateOrig = null;
      if (oc && guardDampingPrev !== null) {
        try { oc.enableDamping = guardDampingPrev; } catch { /* ignore */ }
      }
      if (oc && guardAutoRotatePrev !== null) {
        try { oc.autoRotate = guardAutoRotatePrev; } catch { /* ignore */ }
      }
      guardDampingPrev = null;
      guardAutoRotatePrev = null;
      guardArmed = false;
      uninstallGuardTap();   // ★ S3.12：卸载取证拦截（还原原方法，不留长期开销）
    };

    tc.addEventListener('dragging-changed', (event: any) => {
      panelDraggingRef.current = event.value;
      if (event.value) {
        guardSnapshot();
        panelDragStartZRef.current = (panelDragObjRef.current ?? proxy).position.z;   // ★ S3.20：Alt 锁 Z 回锚点
        // ★ 缩放模式基准（松手 commitPanelScale 折算尺寸用）
        if (transformModeRef.current === 'scale') {
          const bp = (docRef.current.panels ?? []).find((x) => x.id === panelIdRef.current);
          const bo = panelDragObjRef.current ?? proxy;
          panelScaleBaseRef.current = bp ? { w: bp.size.w, h: bp.size.h, sx: bo.scale.x || 1, sy: bo.scale.y || 1 } : null;
        }
        if (!guardRaf) guardRaf = requestAnimationFrame(guardTick);   // ★ S3.16：拖拽期间每帧守卫
      } else { guardRestore(); guardRelease(); }   // 松手：还原后解除武装
      setControls(!event.value);
      try { (viewer as any).wakeAnimationLoop?.(); } catch { /* ignore */ }
    });
    // ★ 自愈兜底（与实例 TC 同款）：任何新指针交互开始时若非面板拖拽，强制恢复控制器——
    //   无论哪条异常路径把控制器禁用/漏禁，都不会把「画布卡死」或「拖面板带着相机跑」留给用户。
    const onCanvasPointerDown = () => {
      if (!panelDraggingRef.current) {
        setControls(true);
        guardRelease();   // ★ S3.11：上次拖拽若异常中断（没收到 mouseup），在此补还原阻尼开关
        // ★ 清掉上次「异常中断」的残留标记：否则下一次纯点击会被当成"拖过"→ 误 commit 空变更污染撤销栈
        panelMovedRef.current = false;
      }
    };
    canvas.addEventListener('pointerdown', onCanvasPointerDown);

    // ★ S3.20 拖拽修饰键（原型同款）：Alt=锁 Z（贴墙深度不动）、Shift=0.1m 网格吸附
    const syncDragMods = (e: KeyboardEvent) => {
      panelDragAltRef.current = e.altKey;
      panelDragShiftRef.current = e.shiftKey;
    };
    window.addEventListener('keydown', syncDragMods);
    window.addEventListener('keyup', syncDragMods);

    /** 手柄位置 → 写回面板锚点：场景级=世界坐标；挂实例=经 worldToLocal 折回**实例局部** */
    let localWarned = false;   // 挂实例但实例未挂载：只提醒一次（否则"拖拽不跟手"无任何线索）
    const writeAnchor = (final: boolean) => {
      const id = panelIdRef.current;
      const panel = id ? (docRef.current.panels ?? []).find((p) => p.id === id) : undefined;
      if (!panel) return;
      // ★ 回读「实际被拖的对象」（S3.9）：真实网格优先、代理兜底 —— 与商品同构
      const wp = (panelDragObjRef.current ?? proxy).position;
      let anchor: [number, number, number] = [
        Number(wp.x.toFixed(4)), Number(wp.y.toFixed(4)), Number(wp.z.toFixed(4)),
      ];
      // ★ S3.20 拖拽修饰键（原型同款，仅场景级=贴墙语义）：Alt=锁 Z（贴墙深度不动）、Shift=0.1m 吸附
      if (!panel.instanceId) {
        if (panelDragAltRef.current && panelDragStartZRef.current != null) {
          anchor[2] = panelDragStartZRef.current;
        }
        if (panelDragShiftRef.current) {
          anchor = anchor.map((v) => Math.round(v * 10) / 10) as [number, number, number];
        }
      }
      // ★ S3.19 安全域：场景级面板直接钳世界坐标；挂实例的局部坐标钳在**世界域的 2 倍**（实例可能带位移）
      if (panel.instanceId) {
        anchor = anchor.map((v) => Math.max(-30, Math.min(30, v))) as [number, number, number];
      } else {
        const c = clampSceneAnchor(anchor, sceneBoundsRef.current);
        if (anchorWasClamped(anchor, c)) warnOutOfRangeOnce();
        anchor = c;
      }
      if (panel.instanceId) {
        const local = worldToLocal(panel.instanceId, new THREE.Vector3(wp.x, wp.y, wp.z));
        if (!local) {
          if (!localWarned) {
            localWarned = true;
            console.warn(`[SceneCanvas] 面板挂载的实例「${panel.instanceId}」尚未挂载，锚点暂不写入（拖拽不会跟手）`);
          }
          return;
        }
        anchor = [Number(local.x.toFixed(4)), Number(local.y.toFixed(4)), Number(local.z.toFixed(4))];
      }
      // 拖拽中 silent（不进撤销栈，免得每帧一步）；松手 commit（整段拖拽 = 一步撤销）
      if (final) {
        commit((d) => ({ ...d, panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, anchor } : p)) }));
      } else {
        silent((d) => ({ ...d, panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, anchor } : p)) }));
      }
    };

    // ── ★ 旋转/缩放手柄（2026-10-01 用户定稿「切了旋转，图片/视频面板也得是这个工具」）──
    const yawTmpQ = new THREE.Quaternion();
    const yawTmpF = new THREE.Vector3();
    /** 旋转拖拽中：从被拖对象世界朝向取水平 yaw 草稿 + 倾斜当场归零。
     *  面板数据模型只有绕 Y 朝向（rotationY，竖直贴片）——俯仰/滚转不存在的语义，
     *  拖 X/Z 环视觉上不动（归零），拖 Y 环即转朝向。**不提交**：rotationY 在结构签名里，
     *  逐帧提交 = 每帧重建贴片（removePanel+addPanel），Gizmo 正挂着的网格被销毁。 */
    const draftPanelYaw = () => {
      const obj = panelDragObjRef.current ?? proxy;
      obj.getWorldQuaternion(yawTmpQ);
      yawTmpF.set(0, 0, 1).applyQuaternion(yawTmpQ);   // 面板网格正面 = 局部 +Z（lookAt 法向同口径）
      const yaw = normalizePanelYaw(panelYawOfNormal([yawTmpF.x, 0, yawTmpF.z]));
      obj.rotation.set(0, (yaw * Math.PI) / 180, 0);
      panelYawDraftRef.current = yaw;
    };
    /** 旋转松手：yaw 草稿一次性入库（贴片只重建一次，undo 一步）；朝向没变不进撤销栈 */
    const commitPanelYaw = () => {
      const id = panelIdRef.current;
      const yaw = panelYawDraftRef.current;
      panelYawDraftRef.current = null;
      if (!id || yaw === null) return;
      const cur = (docRef.current.panels ?? []).find((p) => p.id === id);
      if (!cur || Math.abs(normalizePanelYaw(cur.rotationY ?? 0) - yaw) < 0.05) return;
      commit((d) => ({ ...d, panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, rotationY: Number(yaw.toFixed(1)) } : p)) }));
    };
    /** 缩放松手：scale.x/y 折算成 size.w/h 一次性入库（限幅与 types 归一同域），scale 归一。
     *  拖拽中视觉由 mesh.scale 承载（渲染层尺寸走几何，scale 不打架），零提交零重建。 */
    const commitPanelScale = () => {
      const id = panelIdRef.current;
      const base = panelScaleBaseRef.current;
      panelScaleBaseRef.current = null;
      if (!id || !base) return;
      const obj = panelDragObjRef.current ?? proxy;
      const kx = Math.min(50, Math.max(0.02, obj.scale.x / base.sx || 1));
      const ky = Math.min(50, Math.max(0.02, obj.scale.y / base.sy || 1));
      obj.scale.set(1, 1, 1);
      const w = Math.max(0.05, Math.min(1000, Number((base.w * kx).toFixed(3))));
      const h = Math.max(0.02, Math.min(600, Number((base.h * ky).toFixed(3))));
      commit((d) => ({ ...d, panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, size: { w, h } } : p)) }));
    };

    let dragRaf = 0;
    tc.addEventListener('objectChange', () => {
      if (!panelDraggingRef.current) return;
      panelMovedRef.current = true;
      if (dragRaf) return;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        const mode = transformModeRef.current;
        if (mode === 'rotate') { draftPanelYaw(); return; }   // 旋转：只记草稿不提交（防每帧重建贴片）
        if (mode === 'scale') return;                          // 缩放：视觉由 mesh.scale 承载，松手一次提交
        writeAnchor(false);
        // 漂移兜底已由 S3.16 的 guardTick（拖拽期间每帧）接管，此处不再重复
      });
    });
    const onUp = () => {
      panelDraggingRef.current = false;
      setControls(true);
      guardRestore();   // ★ S3.8：松手兜底（dragging-changed(false) 可能因异常路径丢失）
      guardRelease();   // ★ S3.11：还原阻尼开关 + 解除武装
      if (!panelMovedRef.current) {   // 纯点击不 commit（不污染撤销栈）；草稿一并作废
        panelYawDraftRef.current = null;
        panelScaleBaseRef.current = null;
        return;
      }
      panelMovedRef.current = false;
      const mode = transformModeRef.current;
      if (mode === 'rotate') { commitPanelYaw(); return; }
      if (mode === 'scale') { commitPanelScale(); return; }
      writeAnchor(true);
    };
    // ★ 与实例 Gizmo 对齐（S3.8 自审修复 P1）：绑 window 而非 canvas ——
    //   「松手在画布外/右栏上」时 canvas.mouseup 不触发，会导致：拖拽标记卡真（轨道控制器不恢复＝画布卡死不能转）
    //   + 最后一段拖拽不入撤销栈 + 守卫未解除。
    window.addEventListener('mouseup', onUp);

    return () => {
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('keydown', syncDragMods);
      window.removeEventListener('keyup', syncDragMods);
      canvas.removeEventListener('pointerdown', onCanvasPointerDown);
      guardRelease();   // ★ S3.11：卸载时兜底还原阻尼开关（拖拽中被卸载的极端路径）
      tc.detach();
      scene.remove(helper);
      scene.remove(proxy);
      try { (tc as any).dispose?.(); } catch { /* 旧版无 dispose */ }
      panelTcRef.current = null;
      panelTcHelperRef.current = null;
      panelProxyRef.current = null;
      panelDragObjRef.current = null;
    };
  }, [ready, viewerRef, commit, silent, worldToLocal]);

  // ★ 标注 Gizmo 创建（2026-10-02 标注画布拖拽定位）：选中展签挂手柄直接拖拽改锚点；
  //   标注只平移（billboard 面向相机、不站三维）→ 固定 translate，摘掉旋转/缩放/平面手柄。
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!ready || !viewer) return;
    const scene = viewer.getScene();
    const camera = viewer.getCamera();
    const canvas = stageRef.current?.querySelector('canvas') as HTMLCanvasElement | undefined;
    if (!scene || !camera || !canvas) return;
    const tc = new TransformControls(camera as THREE.Camera, canvas);
    tc.setSize(0.9);
    tc.setSpace('world');
    tc.setMode('translate');
    const helper = typeof (tc as any).getHelper === 'function'
      ? ((tc as any).getHelper() as THREE.Object3D)
      : (tc as unknown as THREE.Object3D);
    // ★ 与实例 Gizmo 同款精简（单一真源 GIZMO_PLANE_KILL，D6 后保留 XY/XZ 平面手柄）
    stripGizmoPlaneHandles(helper);
    scene.add(helper);
    noteTcRef.current = tc;
    noteTcHelperRef.current = helper;
    const setControls = (enabled: boolean) => {
      try { const oc = viewer.getOrbitControls?.(); if (oc) oc.enabled = enabled; } catch { /* ignore */ }
      try { ((viewer as any).getFlyControls?.() ?? { enabled: false }).enabled = enabled; } catch { /* ignore */ }
    };
    tc.addEventListener('mouseDown', () => { gizmoHitAtRef.current = Date.now(); });
    tc.addEventListener('dragging-changed', (ev: any) => {
      noteDraggingRef.current = ev.value;
      setControls(!ev.value);
      try { (viewer as any).wakeAnimationLoop?.(); } catch { /* ignore */ }
    });
    tc.addEventListener('objectChange', () => {
      if (!noteDraggingRef.current || !noteKeyRef.current) return;
      const obj = tc.object as THREE.Object3D;
      if (!obj) return;
      // group.position = 锚点世界坐标 → 转实例局部 anchor（worldToLocal 已含 basis/pivot）
      const local = worldToLocal(noteKeyRef.current.instanceId, obj.position.clone());
      if (!local) return;
      updateNote(noteKeyRef.current.instanceId, noteKeyRef.current.noteId, {
        anchor: [local.x, local.y, local.z],
      });
    });
    return () => {
      scene.remove(helper);
      try { (tc as any).dispose?.(); } catch { /* ignore */ }
      noteTcRef.current = null;
      noteTcHelperRef.current = null;
    };
  }, [ready, viewerRef, worldToLocal, updateNote]);

  // 选中面板 → 挂手柄（与实例 Gizmo 互斥）；无选中 / 非 select 工具即收起
  useEffect(() => {
    const tc = panelTcRef.current;
    const proxy = panelProxyRef.current;
    if (!tc || !proxy) return;
    // ★ 标注互斥（2026-10-02）：选中展签拖拽期间面板 Gizmo 让位
    if (selectedNoteKey) {
      tc.detach();
      if (tcRef.current) tcRef.current.enabled = true;
      return;
    }
    const panel = selectedPanelId ? (doc.panels ?? []).find((p) => p.id === selectedPanelId) : undefined;
    if (!panel || tool !== 'select') {
      tc.detach();
      // ★ 2026-09-21 双向互斥：面板放手时把实例 Gizmo 的指针监听解禁（与 attach 分支成对）
      if (tcRef.current) tcRef.current.enabled = true;
      return;
    }
    // ★ S3.8 自审修复（P1）：拖拽进行中**不重挂**——本 effect 依赖 doc.panels，而拖拽每帧 silent 写文档，
    //   逐帧 attach 会反复干扰拖拽会话（部分 three 版本会重置拖拽内部基准 → 抖动/跳变）。
    //   拖拽期间代理由手柄驱动、文档由 writeAnchor 反向同步，本 effect 无需插手。
    if (panelDraggingRef.current) return;
    // ★ 2026-09-21 双向互斥（用户实测「拖海报底模也动」·第二刀）： detach 只摘 gizmo 网格，
    //   实例 TC 的指针监听仍活着 —— 拖拽光标若同时命中两套 picker 会双双起拖。
    //   enabled=false 让 TransformControls 全部指针 handler 早退，是唯一的硬闸。
    if (tcRef.current) { tcRef.current.detach(); tcRef.current.enabled = false; }
    // ★ 2026-09-22 v4 修复（用户实测「海报没法拖拽 + 拖拽底模跟着动」）：面板接管时必须**把自己解禁**——
    //   实例侧 attach 时会把面板 TC enabled=false（硬闸是双向的）；只关对方不重新武装自己，
    //   面板 Gizmo 就永久失能：拖不动海报，手势漏给轨道控制器 = 相机转动 = 「底模跟着动」。
    tc.enabled = true;
    // ★ 版本标记（排查「拖海报底模也动」三轮拉锯）：控制台看到这行 = 互斥硬闸已生效。
    //   看不到 = 页面在跑旧代码，先 Ctrl+F5 再谈复现。
    console.debug('[SceneCanvas/面板Gizmo] v4 接管即解禁（双向硬闸完整版）', panel.id);
    // ★ 2026-09-21 防串扰（用户实测「拖海报 xyz 底模跟着动」）：面板接管 Gizmo 时必须清掉
    //   实例侧的 attached 标记 —— 实例 TC 的 objectChange/mouseup 兜底都拿它当写入 id，
    //   残留旧实例 id 时任何误触发都会把面板位移写进商品/底模变换。
    tcAttachedRef.current = null;
    const w = panelWorldAnchor(panel, doc.instances);
    // ★ S3.9：优先挂**面板真实网格**（与商品实例「挂真实对象」完全同构 ——
    //   手柄与面板零延迟同步、无「代理 + React 回灌」间接层）；网格未挂载才回退代理（零回归）。
    const target = getPanelObject(panel.id) ?? proxy;
    panelDragObjRef.current = target;
    target.position.set(w[0], w[1], w[2]);
    if (tc.object !== target) {
      tc.detach();
      tc.attach(target);
    }
  }, [selectedPanelId, tool, ready, doc.panels, doc.instances, getPanelObject, selectedNoteKey]);

  // ★ 标注 Gizmo 挂载（2026-10-02 与实例/面板 TC 三角互斥）：选中展签且 select 工具 → 挂手柄拖拽；
  //   挂上时实例/面板 TC 全撤 + 禁用（硬闸），避免「拖标注底模/海报也动」的串扰。
  useEffect(() => {
    const tc = noteTcRef.current;
    if (!tc) return;
    if (!selectedNoteKey || tool !== 'select') {
      tc.detach();
      if (tcRef.current) tcRef.current.enabled = true;
      if (panelTcRef.current) panelTcRef.current.enabled = true;
      return;
    }
    if (tcRef.current) { tcRef.current.detach(); tcRef.current.enabled = false; }
    if (panelTcRef.current) { panelTcRef.current.detach(); panelTcRef.current.enabled = false; }
    tcAttachedRef.current = null;
    const key = selectedNoteKey;
    const ci = key.indexOf(':');
    const instanceId = key.slice(0, ci);
    const noteId = key.slice(ci + 1);
    noteKeyRef.current = { instanceId, noteId };
    const obj = getNoteObject3D(key);
    if (!obj) { tc.detach(); return; }
    if (tc.object !== obj) { tc.detach(); tc.attach(obj); }
    tc.enabled = true;
  }, [selectedNoteKey, tool, ready, getNoteObject3D]);

  const room = doc.room;
  const effectiveRoomTransform = room?.overrideTransform ?? room?.model.modelTransform;

  // ── ★ 底模可操作（2026-09-30「底模没法操作 / 旋转不行」根修）──────────────────
  // 此前底模只是"被渲染的背景"：getObject3D('__room__') 恒 null → TransformControls
  // 永远挂不上，移动/旋转/缩放无从谈起，纠正姿态只剩「一键 π 翻转」一条路。
  // 现在与商品实例**同构**：
  //   wrapper（Group，纯摆放 = doc.room.transform）
  //     └─ 模型本体（仍归 Base3DViewer 管；资产级校正 modelTransform/override 在模型上）
  // Gizmo 挂 wrapper → 拖拽/旋转/缩放回写 doc.room.transform，三层职责互不污染
  //（避免了「Gizmo 直接挂模型、与 applyModelTransform 抢同一个 rotation」的串写陷阱）。
  const roomWrapperRef = useRef<THREE.Group | null>(null);
  /** 底模挂载对象（Gizmo 挂点）；未就绪/未包裹时返回 null */
  const getRoomObject = useCallback(() => roomWrapperRef.current, []);
  const isRoomSelected = selectedId === ROOM_SELECTION_ID;

  // 创建/重挂 wrapper：模型加载完成后把 model 包进 wrapper（宿主 = 模型原父节点，
  // 高斯族即 SparkRenderer —— Spark 遍历整个 scene 收集 SplatGenerator，中间多一层 Group 无影响）
  useEffect(() => {
    if (!ready || !room) return;
    const viewer = viewerRef.current;
    const scene = viewer?.getScene();
    const model = viewer?.getModel();
    if (!viewer || !scene || !model) return;
    let wrapper = roomWrapperRef.current;
    if (!wrapper || !wrapper.parent || model.parent !== wrapper) {
      const host = model.parent && model.parent !== wrapper ? model.parent : scene;
      if (wrapper?.parent) wrapper.parent.remove(wrapper);   // 换底模重挂后旧 wrapper 已随旧场景销毁
      if (!wrapper) {
        wrapper = new THREE.Group();
        wrapper.name = 'scene-room';
        roomWrapperRef.current = wrapper;
      }
      host.add(wrapper);
      wrapper.add(model);   // Object3D.add 自动从旧父摘除
    }
    applyInstanceTransform(wrapper, room.transform, null);
    // room.transform 的响应式同步在下方独立 effect（避免本 effect 随 transform 高频重跑）
  }, [ready, room?.model.url]);   // eslint-disable-line react-hooks/exhaustive-deps

  // doc.room.transform 变化（撤销/重做/数值输入/历史文档载入）→ 写回 wrapper
  useEffect(() => {
    const wrapper = roomWrapperRef.current;
    if (!wrapper || !room) return;
    applyInstanceTransform(wrapper, room.transform, null);
  }, [room?.transform, ready]);   // eslint-disable-line react-hooks/exhaustive-deps

  // ★ 加载完成后应用**已记录的默认机位**：机位一旦记录就该停在这个位置，
  //   而不是让引擎自动取景（用户实测："机位已经确定了，就应该在这个位置"）。
  const camAppliedRef = useRef<string | null>(null);
  useEffect(() => {
    const cam = room?.defaultCamera;
    const key = `${room?.model.url ?? ''}|${cam ? cam.position.join(',') : 'none'}`;
    if (!ready || !cam || camAppliedRef.current === key) return;
    camAppliedRef.current = key;
    const apply = () => {
      try {
        viewerRef.current?.loadCameraConfig({ position: cam.position, target: cam.target, zoom: cam.zoom ?? 1 });
        console.info('[SceneCanvas] 已应用默认机位', { position: cam.position, target: cam.target });
      } catch { /* 机位应用失败不阻断编辑 */ }
    };
    apply();
    // 引擎可能在 onLoadComplete 之后自行取景，稍后压一次确保生效
    const t = setTimeout(apply, 400);
    return () => clearTimeout(t);
  }, [ready, room?.defaultCamera, room?.model.url, viewerRef]);

  // ── 轨道巡航航点可视化（path 模式）：纯立体数字标记 + TubeGeometry 立体管道 ──
  //   ★ 显示条件：tool === 'track' 显式开启，或当前就是 path 模式（让用户随时看到已配路线）。
  //     仅当存在 ≥1 个航点时绘制；≥2 个才连管道。
  const cruiseMode = doc.cruise.mode === 'path' ? 'path' : 'orbit';
  useEffect(() => {
    const viewer = viewerRef.current;
    const scene = viewer?.getScene();
    const wps = (doc.cruise.waypoints ?? []).filter((w) => Array.isArray(w.position) && w.position.length === 3);
    const showPath = tool === 'track' || editor.showTrack || cruiseMode === 'path';
    if (!ready || !scene || !room || !showPath || wps.length === 0) {
      waypointObjsRef.current = [];
      waypointTubeRef.current = null;
      return;
    }

    const group = new THREE.Group();
    group.name = 'cruise-waypoints';
    const markerObjs: THREE.Object3D[] = [];
    /** ★ 屏幕恒定尺寸：{ 数字标记组, 屏幕高度占比, label Sprite }（距离实时取 obj.position，兼容拖拽位移） */
    const sizers: { obj: THREE.Group; fraction: number; label: THREE.Sprite }[] = [];
    const NUM_FRACTION = 0.022;                       // 数字牌 ≈ 画布高度 2.2%（约 18~20px），清晰可读

    wps.forEach((wp, i) => {
      const pos = new THREE.Vector3(wp.position[0], wp.position[1], wp.position[2]);
      const isSel = wp.id === selectedWaypointId;
      const { group: numGroup, label } = createWaypointNumber(String(i + 1).padStart(2, '0'), isSel);
      numGroup.position.copy(pos);
      numGroup.userData.wpId = wp.id;
      group.add(numGroup);
      markerObjs.push(numGroup);
      sizers.push({ obj: numGroup, fraction: isSel ? NUM_FRACTION * 1.25 : NUM_FRACTION, label });
    });

    // ★ 航点间立体管道（TubeGeometry 沿 CatmullRom 曲线生成圆柱管道）。
    //   比 LineDashedMaterial 有真实厚度和 3D 感，不会被场景几何穿帮。
    //   闭环与否跟随 loop 配置；<2 个航点不连线。几何算法见 buildCruiseTubeGeometry（单一真源）。
    const tubeGeo = buildCruiseTubeGeometry(
      wps.map((w) => new THREE.Vector3(w.position[0], w.position[1], w.position[2])),
      doc.cruise.loop ?? true,
    );
    if (tubeGeo) {
      const tubeMat = new THREE.MeshStandardMaterial({
        color: 0x9b59ff,
        transparent: true,
        opacity: 0.4,
        metalness: 0.2,
        roughness: 0.5,
        emissive: 0x5a2dca,
        emissiveIntensity: 0.1,
        depthWrite: false,          // 不写入深度缓冲，管道始终可见不被场景遮挡
      });
      const tube = new THREE.Mesh(tubeGeo, tubeMat);
      tube.renderOrder = 997;
      group.add(tube);
      waypointTubeRef.current = tube;   // 供拖拽时原地更新几何
    } else {
      waypointTubeRef.current = null;
    }

    scene.add(group);
    waypointObjsRef.current = markerObjs;

    // ★ 每帧重算标记屏幕尺寸（数字牌 = 主视觉，直接用 fraction 控制大小）
    let sizeRaf = 0;
    const updateMarkerSizes = () => {
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (cam) {
        const tanHalf = Math.tan(THREE.MathUtils.degToRad(cam.fov ?? 50) / 2);
        for (const s of sizers) {
          // ★ 距离实时取 obj.position（而非建时快照）：拖拽移动航点后尺寸依旧正确
          const d = Math.max(1e-3, cam.position.distanceTo(s.obj.position));
          const world = 2 * d * tanHalf * s.fraction;
          // ★ 只缩放组：label 是组的子节点，二次缩放会变成 world²（约 1cm）导致数字看不见。
          //   s.label 不额外缩放，数字牌即随组变为 world 尺寸（约 18~20px，清晰可读）。
          s.obj.scale.setScalar(world);
        }
      }
      sizeRaf = requestAnimationFrame(updateMarkerSizes);
    };
    sizeRaf = requestAnimationFrame(updateMarkerSizes);

    return () => {
      cancelAnimationFrame(sizeRaf);
      scene.remove(group);
      group.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          const m = o.material as THREE.Material | THREE.Material[];
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else m.dispose();
        } else if (o instanceof THREE.Sprite) {
          const sm = o.material as THREE.SpriteMaterial;
          sm.map?.dispose();
          sm.dispose();
        }
      });
      waypointObjsRef.current = [];
      waypointTubeRef.current = null;
    };
  }, [ready, room?.model.url, cruiseMode, doc.cruise.waypoints, doc.cruise.loop, tool, selectedWaypointId, editor.showTrack, viewerRef]);

  // ★ 相机灵敏度**全局生效**（2026-09-21 用户：默认机位加「视角速度」，普通拖拽也漂移很远）——
  //   不再只限轨道工具：统一盖「S3.27 基准 × 档位倍率」（慢=0.5 / 中=1 / 快=1.8），
  //   入口在右栏「默认机位 · 视角速度」（与 ⚙️ 设置同一 editorPrefs.sensLevel）。
  //   依赖 tool：Base3DViewer 会在 enableControls 变化时把速度重置回默认，
  //   父组件 effect 晚于子组件执行 → 带上 tool 才能在切工具后重新盖回，不被覆盖。
  useEffect(() => {
    const oc = viewerRef.current?.getOrbitControls?.();
    if (!oc) return;
    const f = editor.sensLevel === 'low' ? 0.5 : editor.sensLevel === 'mid' ? 1 : 1.8;
    oc.rotateSpeed = CAM_SPEED_BASE.rotate * f;
    oc.panSpeed = CAM_SPEED_BASE.pan * f;
    oc.zoomSpeed = CAM_SPEED_BASE.zoom * f;
  }, [tool, ready, room?.model.url, viewerRef, editor.sensLevel]);

  // ★ 空间遮挡壳（2026-09-21）：3DGS 点云不写深度 → 墙外看面板/海报/视频/展签会"穿帮"。
  //   按底模包围盒生成隐形深度壳（colorWrite:false 只写深度）：墙外视角屋内内容被墙挡住，
  //   屋内视角零影响。开关 ⚙️ 设置「空间遮挡壳」；底模包围盒退化（高斯族）自动跳过。
  useEffect(() => {
    if (!ready || !room || !editor.roomOccluder) return;
    const scene = viewerRef.current?.getScene();
    const model = viewerRef.current?.getModel?.();
    if (!scene || !model) return;
    let shell: THREE.Mesh | null = null;
    try {
      shell = createRoomOccluder(new THREE.Box3().setFromObject(model));
      if (shell) scene.add(shell);
    } catch {
      shell = null;   // 包围盒不可用：无壳（维持现状）
    }
    return () => {
      removeRoomOccluder(scene, shell);
    };
  }, [ready, room?.model.url, editor.roomOccluder, viewerRef]);

  /** 取景范围：优先**全部航点**（被调整对象就是轨道）；没有航点才退而框住底模包围盒 */
  const computeContentBox = useCallback((): THREE.Box3 | null => {
    const box = new THREE.Box3();
    const wps = (docRef.current.cruise.waypoints ?? []).filter(
      (w) => Array.isArray(w.position) && w.position.length === 3,
    );
    if (wps.length > 0) {
      for (const w of wps) box.expandByPoint(new THREE.Vector3(w.position[0], w.position[1], w.position[2]));
    } else {
      const m = viewerRef.current?.getModel();
      if (m) box.setFromObject(m);
    }
    return box.isEmpty() ? null : box;
  }, [viewerRef]);

  /**
   * 把相机框到内容上（preset 决定方位：顶/前/左/右）。俯视带 6° 微倾（正上方会万向节退化）。
   * @returns 是否成功（无内容/视图未就绪 → false）
   */
  const frameContentView = useCallback(
    (preset: ViewPreset): boolean => {
      const viewer = viewerRef.current;
      const cam = viewer?.getCamera() as THREE.PerspectiveCamera | null;
      if (!viewer || !cam) return false;
      const box = computeContentBox();
      if (!box) return false;

      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const spanAll = Math.max(size.x, size.z, size.y, 0.5);
      const fovRad = THREE.MathUtils.degToRad(cam.fov && Number.isFinite(cam.fov) ? cam.fov : 50);
      const tanHalf = Math.tan(fovRad / 2);
      const aspect = cam.aspect && Number.isFinite(cam.aspect) ? cam.aspect : 1.6;
      const half = spanAll / 2;
      // 同时满足纵向与横向容纳，再留 1.3 倍边（轨道不贴边被裁）
      const dist = Math.max(half / tanHalf, half / (tanHalf * aspect), 0.5) * 1.3;

      let dir: THREE.Vector3;
      switch (preset) {
        case 'top': {
          const tilt = THREE.MathUtils.degToRad(6);
          dir = new THREE.Vector3(0, Math.cos(tilt), Math.sin(tilt));
          break;
        }
        case 'front': dir = new THREE.Vector3(0, 0, 1); break;
        case 'left': dir = new THREE.Vector3(-1, 0, 0); break;
        default: dir = new THREE.Vector3(1, 0, 0); break;      // right
      }
      const pos = center.clone().add(dir.multiplyScalar(dist));
    viewer.loadCameraConfig({
      position: [pos.x, pos.y, pos.z],
      target: [center.x, center.y, center.z],
      zoom: 1,
    });
    return true;
  },
  [viewerRef, computeContentBox],
  );

  // ★ 视角预设（顶/前/左/右）注册点：工具栏「选项栏 · 视角」段控件调用 frameContentView
  useEffect(() => {
    if (!viewPresetRef) return;
    viewPresetRef.current = frameContentView;
    return () => {
      if (viewPresetRef) viewPresetRef.current = null;
    };
  }, [viewPresetRef, frameContentView]);

  /**
   * ★ 俯瞰（顶视）锁定：取景整条轨道 + 近乎垂直的俯视 + **锁定旋转**（底模视角固定）
   *   + 显示地面网格/坐标轴 → 像看平面图纸一样拖拽航点理顺线路。
   */
  const enterTopView = useCallback(() => {
    const oc = viewerRef.current?.getOrbitControls?.();
    const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
    if (!oc || !cam) {
      message.warning('3D 视图尚未就绪');
      return;
    }
    // 备份当前机位与旋转开关（必须在移动相机**之前**）
    const saved = {
      position: [cam.position.x, cam.position.y, cam.position.z] as Vec3,
      target: [oc.target.x, oc.target.y, oc.target.z] as Vec3,
      zoom: cam.zoom,
      fov: cam.fov,
      enableRotate: oc.enableRotate,
    };
    if (!frameContentView('top')) {
      message.info('当前没有可俯瞰的内容（先添加航点或选择底模）');
      setTopView(false); // ★ 框架取景失败 → 回退页面 topView，避免开关卡在「开」
      return;
    }
    topViewSavedRef.current = saved;
    oc.enableRotate = false;                                // ★ 锁定旋转 = 固定底模视角
    setTopView(true);
  }, [viewerRef, frameContentView]);

  // ★ 地面网格 + 坐标轴：**俯瞰时必显**，或在 ⚙️「显示与网格」里手动开启时显示。
  //   网格单元取「好读数字」（0.1/0.2/0.5/1/2/5…）并把尺寸标注在画布控件上。
  //   depthTest=false：高斯底模深度不可靠，网格作为**编辑参照**始终可见（不参与遮挡）。
  useEffect(() => {
    const viewer = viewerRef.current;
    const scene = viewer?.getScene();
    const showGrid = editor.showGrid || topView;
    const showAxes = editor.showAxes || topView;
    if (!ready || !scene || (!showGrid && !showAxes) || !room) {
      return;
    }
    const box = computeContentBox();
    if (!box) {
      return;
    }

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const spanH = Math.max(size.x, size.z, 0.5);

    // 地面高度：优先取底模包围盒底（真正的地板），取不到才退用内容最低点
    let floorY = box.min.y;
    const roomObj = viewer?.getModel();
    if (roomObj) {
      try {
        const rb = new THREE.Box3().setFromObject(roomObj);
        if (!rb.isEmpty() && Number.isFinite(rb.min.y)) floorY = rb.min.y;
      } catch { /* 高斯包围盒不可用 → 用内容最低点 */ }
    }

    const cell = niceGridCell(spanH);
    const divisions = Math.min(80, Math.max(4, Math.round((spanH * 1.8) / cell)));
    const gridSize = cell * divisions;

    const group = new THREE.Group();
    group.name = 'topview-grid';

    let grid: THREE.GridHelper | null = null;
    if (showGrid) {
      grid = new THREE.GridHelper(gridSize, divisions, 0x667eea, 0x8a93b8);
      const gm = grid.material as THREE.Material;
      gm.transparent = true;
      gm.opacity = 0.22;
      gm.depthWrite = false;
      gm.depthTest = false;
      grid.renderOrder = 1;
      grid.position.set(center.x, floorY, center.z);
      group.add(grid);
    }

    let axes: THREE.AxesHelper | null = null;
    if (showAxes) {
      axes = new THREE.AxesHelper(cell * 3);   // X 红 / Y 绿 / Z 蓝，判方位
      const am = axes.material as THREE.Material;
      am.transparent = true;
      am.opacity = 0.9;
      am.depthTest = false;
      axes.renderOrder = 2;
      axes.position.set(center.x, floorY, center.z);
      group.add(axes);
    }

    scene.add(group);
    return () => {
      scene.remove(group);
      grid?.geometry.dispose();
      (grid?.material as THREE.Material | undefined)?.dispose();
      axes?.geometry.dispose();
      (axes?.material as THREE.Material | undefined)?.dispose();
    };
  }, [ready, topView, editor.showGrid, editor.showAxes, doc.cruise.waypoints, room?.model.url, viewerRef, computeContentBox]);

  /** 退出俯瞰：还原进入前的机位、fov 与旋转开关 */
  const exitTopView = useCallback(() => {
    const saved = topViewSavedRef.current;
    topViewSavedRef.current = null;
    setTopView(false);
    if (!saved) return;
    const oc = viewerRef.current?.getOrbitControls?.();
    if (oc) oc.enableRotate = saved.enableRotate;
    viewerRef.current?.loadCameraConfig({ position: saved.position, target: saved.target, zoom: saved.zoom });
    const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
    if (cam && Number.isFinite(saved.fov)) {
      cam.fov = saved.fov;
      cam.updateProjectionMatrix();
    }
  }, [viewerRef]);

  // 退出「轨道」工具时自动退出俯瞰，避免留下一个被锁了旋转的视角
  useEffect(() => {
    if (tool !== 'track' && topView) exitTopView();
  }, [tool, topView, exitTopView]);

  // ★ topView 提升到页面层（单一真源）后：prop 变化即驱动相机「俯瞰/还原」副作用。
  //   工具栏「选项栏」的俯瞰开关只改页面 topView，真正的飞行/旋转锁定在 enter/exit 内完成。
  useEffect(() => {
    if (topView) enterTopView();
    else exitTopView();
  }, [topView, enterTopView, exitTopView]);

  // ★ T-07：换底模必须复位 `ready`。
  //   为什么不能靠 Base3DViewer 的 `key={url}` 重挂解决：那个 key 只重挂 Viewer，
  //   而 `ready` 是 SceneCanvas 自己的 state —— 不复位时它仍为**上一个底模的 true**，
  //   于是 TC / 热点投影 / 机位这些「ready && …」的 effect 会在新模型还没加载完时
  //   就以「已就绪」执行，表现为换底模后 Gizmo 错位、热点飘、机位不生效。
  const lastRoomUrlRef = useRef<string | null>(null);
  useEffect(() => {
    const url = room?.model.url ?? null;
    if (lastRoomUrlRef.current === url) return;
    lastRoomUrlRef.current = url;
    if (!url) return; // 无底模：不进入 ready 流程，交给空态分支
    setReady(false);
    setLoadError(null);
    setErrors({});
    // 这三者都是「跟着某个底模走的」一次性别闩：换底模要允许重新生效
    camAppliedRef.current = null; // 新底模要重新应用它的默认机位
    // ★ S3.27 相机手感降敏（"稍微移动下底模就飞快跑动"）：OrbitControls 默认 rotateSpeed=1
    //   对室内 3DGS 房间偏快——降敏后小鼠标位移=小视角变化，空间不再"飘"。
    //   基准收敛到 CAM_SPEED_BASE（=「中」档），档位倍率由灵敏度 effect 统一盖回。
    try {
      const oc = viewerRef.current?.getOrbitControls?.();
      if (oc) { oc.rotateSpeed = CAM_SPEED_BASE.rotate; oc.panSpeed = CAM_SPEED_BASE.pan; oc.zoomSpeed = CAM_SPEED_BASE.zoom; }
    } catch { /* ignore */ }
    // ★ S3.23：按底模包围盒标定「场景安全域」——微缩/人类尺度自适应（面板/商品拖拽钳制用）
    try {
      const m = viewerRef.current?.getModel?.();
      if (m) {
        const box = new THREE.Box3().setFromObject(m);
        if (Number.isFinite(box.min.x) && box.max.x - box.min.x > 0.1) {
          sceneBoundsRef.current = {
            min: [box.min.x, box.min.y, box.min.z],
            max: [box.max.x, box.max.y, box.max.z],
          };
        }
      }
    } catch { /* 高斯族包围盒可能不可用：保持 ±30 兜底 */ }
    tcAttachedRef.current = null; // 允许在新的模型对象上重挂 Gizmo
    setLiveCoords(null);
  }, [room?.model.url]);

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
    tcHelperRef.current = tcHelper;

    // ★ 干净截图：隐藏 Gizmo 后再截（海报里不该有坐标箭头），截完立即恢复
    if (captureRef) {
      captureRef.current = () => {
        // ★ 干净截图：实例手柄 + 面板手柄都要藏（海报里不该有坐标箭头），截完立即恢复
        const helpers = [tcHelperRef.current, panelTcHelperRef.current].filter(Boolean) as THREE.Object3D[];
        const wasVisible = helpers.map((h) => h.visible);
        helpers.forEach((h) => { h.visible = false; });
        try {
          return viewerRef.current?.screenshot() ?? '';
        } finally {
          helpers.forEach((h, i) => { h.visible = wasVisible[i]; });
        }
      };
    }

    // ★ D6（2026-10-16）：恢复 XY / XZ 平面手柄——此前为防「点击目标重叠误触」把三块平面全砍，
    //   导致摆一个商品要分三次拖轴+反复转相机。three 内置 raycast 命中顺序是「轴优先于平面」，
    //   所以轴箭头天然盖在平面的命中之上，误触成本可控；保留 YZ（侧面竖平面，最不常用）与
    //   万能旋转球 XYZE 继续摘除，平衡「一次拖拽到位」与「视觉噪音」。
    //   ★ 第二批复审：单一真源 GIZMO_PLANE_KILL（面板/标注侧同口径）。
    stripGizmoPlaneHandles(tcHelper);

    // ★ 吸附（平移/旋转/缩放按步进与角度对齐）由工具栏「选项栏 · 吸附」持久开关驱动，
    //   不再依赖 Ctrl 临时按住（单一真源，避免与编辑器偏好漂移）。具体数值在下方
    //   `editor` 偏好 effect 里随 tc 同步设置。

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
      // ★ 2026-09-21 防串扰：面板 Gizmo 拖拽期间实例处理器必须闭嘴（双 TC 共享画布指针事件，
      //   任何异常时序下把面板位移写进实例变换 = 用户实测的「拖海报底模跟着动」）
      if (!id || !draggingRef.current || panelDraggingRef.current) return;
      const obj = tc.object as unknown as THREE.Object3D;
      if (!obj) return;

      movedRef.current = true;
      if (dragRaf) return;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        // ★ 底模拖拽：wrapper = 纯摆放（无资产基准），全量回写 doc.room.transform。
        //   位置不做安全域钳制——底模是场景参照系本身，钳制会让它"拖不动"。
        if (id === ROOM_SELECTION_ID) {
          const t = readInstanceTransformCore(obj, null);
          const next: InstanceTransform = {
            position: [t.position[0], t.position[1], t.position[2]],
            rotation: [t.rotation[0], t.rotation[1], t.rotation[2]],
            scale: t.scale,
          };
          setLiveCoords({
            x: next.position[0], y: next.position[1], z: next.position[2],
            rx: next.rotation[0], ry: next.rotation[1], rz: next.rotation[2],
            s: next.scale,
          });
          silent((d) => (d.room ? { ...d, room: { ...d.room, transform: next } } : d));
          return;
        }
        const cur = docRef.current.instances.find((it) => it.instanceId === id)?.transform;
        if (!cur) return;
        // ★ 回读必须先除资产基准，再按模式隔离字段：
        //   移动模式绝不碰旋转/缩放 → "拖箭头时旋转数值纹丝不动"（消除摇摆与数值漂移）
        const t = readInstanceTransform(obj, getBasis(id));
        const mode = transformModeRef.current;
        const next: InstanceTransform = {
          position: mode === 'translate'
            ? (() => {
                const c = clampSceneAnchor([t.x, t.y, t.z], sceneBoundsRef.current);
                if (anchorWasClamped([t.x, t.y, t.z], c)) warnOutOfRangeOnce();
                return c;
              })()
            : cur.position,
          rotation: mode === 'rotate' ? [t.rx, t.ry, t.rz] : cur.rotation,
          scale: mode === 'scale' ? t.s : cur.scale,
        };
        setLiveCoords({
          x: next.position[0], y: next.position[1], z: next.position[2],
          rx: next.rotation[0], ry: next.rotation[1], rz: next.rotation[2],
          s: next.scale,
        });
        silent((d) => ({
          ...d,
          instances: d.instances.map((it) => (it.instanceId === id ? { ...it, transform: next } : it)),
        }));
      });
    });

    // ★ 松手兜底：无论 dragging-changed(false) 是否送达（指针窗外释放等异常路径），
    //   mouseup 时拖拽必然已结束 → 复位拖拽标记 + 恢复轨道控制器，杜绝「画布卡死不能转」。
    const handleMouseUp = () => {
      draggingRef.current = false;
      setViewerControlsEnabled(true);
      // 只有真实发生过拖拽（objectChange 触发过）才 commit——普通点击不能污染 undo 栈
      // ★ 2026-09-21 防串扰：面板拖拽期间绝不写实例变换（与 objectChange 守卫成对）
      if (!movedRef.current || !tcAttachedRef.current || panelDraggingRef.current) return;
      movedRef.current = false;
      const id = tcAttachedRef.current;
      const obj = tc.object as unknown as THREE.Object3D;
      if (!obj) return;

      // ★ 底模松手：一次性 commit（进撤销栈），与商品拖拽同款「silent 预览 + commit 落库」节奏
      if (id === ROOM_SELECTION_ID) {
        const t = readInstanceTransformCore(obj, null);
        commit((d) => (d.room
          ? {
              ...d,
              room: {
                ...d.room,
                transform: {
                  position: [
                    Number(t.position[0].toFixed(4)),
                    Number(t.position[1].toFixed(4)),
                    Number(t.position[2].toFixed(4)),
                  ],
                  rotation: [
                    Number(t.rotation[0].toFixed(2)),
                    Number(t.rotation[1].toFixed(2)),
                    Number(t.rotation[2].toFixed(2)),
                  ],
                  scale: Number(t.scale.toFixed(4)),
                },
              },
            }
          : d));
        return;
      }

      const t = readInstanceTransform(obj, getBasis(id));
      const mode = transformModeRef.current;
      const cur = docRef.current.instances.find((it) => it.instanceId === id)?.transform;
      commit((d) => ({
        ...d,
        instances: d.instances.map((it) => {
          if (it.instanceId !== id) return it;
          const base = cur ?? it.transform;
          // 与拖拽中同构：除基准 + 模式隔离（未拖字段保持原值）
          return {
            ...it,
            transform: {
              position: mode === 'translate'
                ? clampSceneAnchor([Number(t.x.toFixed(4)), Number(t.y.toFixed(4)), Number(t.z.toFixed(4))], sceneBoundsRef.current)
                : base.position,
              rotation: mode === 'rotate' ? [Number(t.rx.toFixed(2)), Number(t.ry.toFixed(2)), Number(t.rz.toFixed(2))] : base.rotation,
              scale: mode === 'scale' ? Number(t.s.toFixed(4)) : base.scale,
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

    console.debug('[SceneCanvas] ✅ TransformControls 已创建', { mode: transformMode ?? 'translate' });

    return () => {
      window.removeEventListener('mouseup', handleMouseUp);
      canvas.removeEventListener('pointerdown', onCanvasPointerDown);
      if (dragRaf) cancelAnimationFrame(dragRaf);
      try { tc.detach(); } catch { /* ignore */ }
      try { scene.remove(tcHelper); } catch { /* ignore */ }
      try { tc.dispose(); } catch { /* ignore */ }
      tcRef.current = null;
      tcHelperRef.current = null;
      tcAttachedRef.current = null;
      if (captureRef) captureRef.current = null;
    };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 选中实例变化 → 挂载/卸载 TC ──
  //   ★ 画布点选（'canvas'）与左栏点选（'list'）都挂 Gizmo——左栏选中本就会把镜头飞到
  //     商品前，直接可拖，编辑入口翻倍；空白点击（'idle'）与未选中（null）保持不挂，
  //     避免 D7 那种「点空白却弹出悬浮底模箭头」的误触。
  useEffect(() => {
    const tc = tcRef.current;
    if (!tc || !ready) return;

    if (tool !== 'select' || !selectedId || (selectSource !== 'canvas' && selectSource !== 'list')) {
      tc.detach();
      tcAttachedRef.current = null;
      setLiveCoords(null);
      // ★ 2026-09-21 双向互斥：实例放手时恢复面板 Gizmo 的指针监听（与面板 effect 成对）
      if (panelTcRef.current) panelTcRef.current.enabled = true;
      return;
    }

    // ★ 2026-09-21 面板互斥（用户实测「拖海报底模也动」·根因）：选中数据面板期间 Gizmo 归面板所有。
    //   此前本 effect 不知道面板存在 —— selectedId（底模/商品）残留 + transformMode/tool 任一变化，
    //   实例 Gizmo 就会**在面板 Gizmo 还挂着时**重新挂回底模 → 两套 Gizmo 同屏且都开着指针监听，
    //   拖一下各动各的（海报和底模一起跑）。面板选中期间实例侧一律不挂。
    if (selectedPanelId) {
      tc.detach();
      tcAttachedRef.current = null;
      setLiveCoords(null);
      return;
    }

    // ★ 标注互斥（2026-10-02）：选中展签拖拽期间 Gizmo 归标注所有，实例侧一律不挂
    if (selectedNoteKey) {
      tc.detach();
      tcAttachedRef.current = null;
      setLiveCoords(null);
      return;
    }

    if (tcAttachedRef.current === selectedId) return;

    // ★ 底模（__room__）也纳入 Gizmo 可操作范围：挂到 wrapper（纯摆放），不再只服务商品实例
    const obj = selectedId === ROOM_SELECTION_ID ? getRoomObject() : getObject3D(selectedId);
    if (!obj) {
      // ★ __room__ 底模 wrapper 尚未就绪（模型仍在加载）时返回 null 也属正常，不输出 warn
      if (selectedId !== '__room__') {
        console.warn(`[SceneCanvas] ⚠️ getObject3D("${selectedId}") 返回 null`);
      }
      tc.detach();
      tcAttachedRef.current = null;
      setLiveCoords(null);
      return;
    }

    // 设置变换模式（移动 / 旋转 / 缩放）
    tc.setMode(transformMode ?? 'translate');
    tc.attach(obj);
    tcAttachedRef.current = selectedId;
    // ★ 2026-09-21 双向互斥：实例持有 Gizmo 期间，面板 TC 整体禁用（指针 handler 早退，硬闸）
    if (panelTcRef.current) { panelTcRef.current.detach(); panelTcRef.current.enabled = false; }

    // 显示当前变换（底模读 doc.room.transform，商品读实例 transform）
    if (selectedId === ROOM_SELECTION_ID && room) {
      setLiveCoords({
        x: room.transform.position[0],
        y: room.transform.position[1],
        z: room.transform.position[2],
        rx: room.transform.rotation[0],
        ry: room.transform.rotation[1],
        rz: room.transform.rotation[2],
        s: room.transform.scale,
      });
    } else {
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
    }

    try { (viewerRef.current as any)?.wakeAnimationLoop?.(); } catch { /* ignore */ }
    console.debug(`[SceneCanvas] 🎯 TC 已挂载到 "${selectedId}"`, { mode: transformMode });
  // ★ P1 闪烁修复：去掉 doc.instances 依赖——编辑运营信息等不涉及变换的字段不应触发
  //   TC 重挂载。选中实例的变换值已通过 selectedId 切换 + 内部 liveCoords 逻辑覆盖。
  //   ★ 2026-09-21 补 selectedPanelId 依赖：面板选中/取消必须即时夺回/交还 Gizmo（互斥根因修复）
  }, [selectedId, tool, ready, selectSource, getObject3D, getRoomObject, transformMode, selectedPanelId, room, selectedNoteKey]);

  // ── 变换模式切换 ──
  useEffect(() => {
    const tc = tcRef.current;
    if (!tc || !transformMode) return;
    tc.setMode(transformMode);
  }, [transformMode]);

  // ★ 面板 Gizmo 模式跟随工具栏（2026-10-01 用户定稿「切了旋转，模型/图片/视频都得是这个工具，别搞混」）：
  //   面板 TC 此前固定 translate——现在移动/旋转/缩放手柄一一对应；旋转/缩放的回写语义
  //   见面板 TC objectChange/onUp 分支（rotationY / size.w-h，松手一次性提交防每帧重建贴片）。
  useEffect(() => {
    const ptc = panelTcRef.current;
    if (!ptc) return;
    ptc.setMode(transformMode ?? 'translate');
  }, [transformMode, ready]);

  // ── 编辑器偏好 → Gizmo（坐标系 / 吸附 / 步进 / 角度）──
  //   ★ 吸附由工具栏「选项栏 · 吸附」持久开关驱动（单一真源），不再依赖 Ctrl 临时按住。
  //   ★ 2026-09-23 审计修复：两套 TC 偏好收敛为**同一个 helper**——此前面板 effect 少写
  //     旋转/缩放吸附（一放开面板旋转即静默失效）；缩放步长原硬编码 0.05，现读「步进」。
  const applyEditorPrefsToTc = useCallback((tc: TransformControls | null) => {
    if (!tc) return;
    try {
      tc.space = editor.coordSpace;
      const step = parseFloat(editor.step);
      const angle = editor.snapAngle !== 'off' ? THREE.MathUtils.degToRad(parseFloat(editor.snapAngle)) : null;
      tc.setTranslationSnap(editor.snapEnabled ? step : null);
      tc.setRotationSnap(editor.snapEnabled && angle !== null ? angle : null);
      (tc as unknown as { setScaleSnap?: (v: number | null) => void }).setScaleSnap?.(editor.snapEnabled ? step : null);
    } catch { /* ignore */ }
  }, [editor.coordSpace, editor.snapEnabled, editor.snapAngle, editor.step]);

  useEffect(() => {
    applyEditorPrefsToTc(tcRef.current);
  }, [applyEditorPrefsToTc, ready]);

  // ── ★ S3.10：面板手柄 = **同一套编辑器偏好**（坐标系 / 吸附 / 步进）──
  //   此前面板手柄写死 `space='world'` 且无吸附：用户在工具栏切「局部」只影响商品，
  //   拖面板"方向不一样、还飘"，手感与商品割裂（用户实测："逻辑怎么这么乱"）。
  //   切「局部」后面板箭头即对齐面板自身（X=沿面板横向，Z=法向），沿墙滑动直观。
  //   ★ 声明顺序保证：本 effect 在面板 TC 创建 effect 之后执行 → 挂载即校正初值。
  useEffect(() => {
    applyEditorPrefsToTc(panelTcRef.current);
  }, [applyEditorPrefsToTc, ready]);

  // ── 快捷键（对标 SuperSplat）：1/2/3 切移动/旋转/缩放，Esc 取消选中，Ctrl/Cmd+Z 撤销 ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // 输入框/文本域里打字时不劫持按键
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;

      // ★ T-19：撤销 / 重做 —— 此前工具栏 tooltip 已承诺 Ctrl+Z 但从未绑定（承诺≠实现）。
      //   必须放在 `tool !== 'select'` 之前：任何工具下都应能撤销；
      //   输入框场景已由上面的 early-return 放行给浏览器原生撤销，不会误伤。
      //   Ctrl/Cmd+Shift+Z 与 Ctrl+Y 都接受（macOS / Windows 两种习惯）。
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z') {
          e.preventDefault();
          if (e.shiftKey) redo();
          else undo();
          return;
        }
        if (k === 'y') {
          e.preventDefault();
          redo();
          return;
        }
      }

      if (e.key === 'Escape') {
        // ★ 落点模式：先清草稿落点（而非取消选中），Esc 即"重设落点"的捷径
        if (pendingDropPoint) {
          onClearPlacement?.();
          return;
        }
        select(null);
        onSelectedPanelIdChange?.(null);   // ★ S2：Esc 同时清空面板选中（一次取消干净）
        return;
      }
      // ★ 工具快捷键（2026-09-23 审计修复）：V/I/H/N/P/T —— 工具栏 tooltip 与设置抽屉
      //   长期公示，实际从未绑定（承诺≠实现）。放在 tool!=='select' 之前：任意工具下可切换。
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const TOOL_KEYS: Record<string, CanvasTool> = {
          v: 'select', i: 'drop-instance', h: 'drop-hotspot',
          n: 'drop-note', p: 'drop-panel', t: 'track',
        };
        const nextTool = TOOL_KEYS[e.key.toLowerCase()];
        if (nextTool && nextTool !== tool) {
          e.preventDefault();
          onToolChange?.(nextTool);
          return;
        }
      }
      if (tool !== 'select') return;
      if (e.key === '1') onTransformModeChange?.('translate');
      else if (e.key === '2') onTransformModeChange?.('rotate');
      else if (e.key === '3') onTransformModeChange?.('scale');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tool, select, onTransformModeChange, onToolChange, undo, redo, pendingDropPoint, onClearPlacement, onSelectedPanelIdChange]);

  // ── 属性面板：手动编辑变换后应用到实例（blur / Enter 提交，静默无 toast）──
  const applyEditedCoords = useCallback(() => {
    if (!editingCoords || !selectedId) return;
    // ★ 底模数值输入：直接写 doc.room.transform（wrapper 同步 effect 会跟上）
    if (selectedId === ROOM_SELECTION_ID) {
      const c = editingCoords;
      commit((d) => (d.room
        ? {
            ...d,
            room: {
              ...d.room,
              transform: {
                position: [c.x, c.y, c.z],
                rotation: [c.rx, c.ry, c.rz],
                scale: c.s,
              },
            },
          }
        : d));
      setLiveCoords(c);
      setEditingCoords(null);
      return;
    }
    commit((d) => ({
      ...d,
      instances: d.instances.map((it) => {
        if (it.instanceId !== selectedId) return it;
        return {
          ...it,
          transform: {
            ...it.transform,
            position: clampSceneAnchor([editingCoords.x, editingCoords.y, editingCoords.z], sceneBoundsRef.current),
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
    // ★ 贴回「记录的接触面」（groundY，点桌面即桌面、点地面即地面），缺省 0 = 世界地面
    //   公式唯一定义在 types.groundSnapY，禁止此处手写（防与 InspectorPanel 双实现漂移）
    const y = bottom != null
      ? groundSnapY(bottom, inst.transform.scale, inst.fit.groundY)
      : (inst.fit.groundY ?? 0);
    commit((d) => ({
      ...d,
      instances: d.instances.map((it) =>
        it.instanceId === selectedId
          ? { ...it, transform: { ...it.transform, position: [it.transform.position[0], y, it.transform.position[2]] } }
          : it,
      ),
    }));
    if (bottom != null) {
      message.success(`已贴到接触面：y = ${y}`);
    } else {
      message.info('暂无包围盒数据（模型可能仍在加载），已按落点高度粗略落地');
    }
  }, [selectedId, doc.instances, commit]);

  /**
   * 构造「选择 / 落点」候选集：世界包围盒 + 判定中心 + 判定半径。
   * 包围盒退化（高斯 SplatMesh 常见）时退化为实例原点 + 按实高估计的半径。
   */
  const buildCandidates = useCallback((): DropCandidate[] => {
    const cands: DropCandidate[] = [];
    for (const inst of doc.instances) {
      const obj = getObject3D(inst.instanceId);
      if (!obj) continue;
      let box: THREE.Box3 | null = null;
      try {
        const b = new THREE.Box3().setFromObject(obj);
        box = isUsableBox(b) ? b : null;
      } catch { box = null; }
      const center = box ? box.getCenter(new THREE.Vector3()) : new THREE.Vector3(...inst.transform.position);
      const radius = box
        ? Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.05)
        : Math.max(0.8, (inst.fit.modelHeightM ?? TARGET_DISPLAY_HEIGHT_M) * inst.transform.scale * 1.2);
      cands.push({ id: inst.instanceId, box, center, radius });
    }
    return cands;
  }, [doc.instances, getObject3D]);

  /** 屏幕坐标 → 相机射线（统一构造，选择与落点复用） */
  const rayFromScreen = useCallback((clientX: number, clientY: number) => {
    const camera = viewerRef.current?.getCamera();
    const canvasEl = stageRef.current?.querySelector('canvas') as HTMLCanvasElement | null;
    if (!camera || !canvasEl) return null;
    const rect = canvasEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      ),
      camera as THREE.Camera,
    );
    return { raycaster, camera: camera as THREE.Camera, rect };
  }, [viewerRef]);

  // ── 选择拾取：与落点共用双路径判定，但用**严格参数**避免「点旁边就选中」──
  //   高斯商品包围盒退化时，"点选中" 靠屏幕距离判定，不再依赖 pickPoint（对 Spark 失效）
  //   ★ 选中比落点严格：minAllowPx=40（vs 落点 70）、radiusScale=1.2（vs 落点 1.4）——D11 放宽后
  const pickInstanceAt = useCallback(
    (clientX: number, clientY: number): string | null => {
      const ray = rayFromScreen(clientX, clientY);
      if (ray) {
        const picked = pickDropTarget({
          raycaster: ray.raycaster,
          camera: ray.camera,
          width: ray.rect.width,
          height: ray.rect.height,
          px: clientX - ray.rect.left,
          py: clientY - ray.rect.top,
          candidates: buildCandidates(),
          // ★ D11（2026-10-16）：命中圈放宽——旧 ±25px/1.0× 对小商品/远距离商品过紧
          //   （高斯商品点中本来就难，「切换操作困难」的一部分）。放宽到 40px 下限 + 1.2×：
          //   落点模式（70px/1.4×）依然更宽，选中仍比落点严格，只是不再「点着了却选不中」。
          minAllowPx: 40,
          radiusScale: 1.2,
        });
        if (picked.id) return picked.id;
      }
      // 不再做「唯一实例兜底」——点底模空白处不应自动选中商品
      return null;
    },
    [rayFromScreen, buildCandidates, doc.instances, getObject3D],
  );

  /** 飞行动画令牌：用户滚轮/按下即抢占相机，动画立即失效（输入永远赢过动画） */
  const flyTokenRef = useRef(0);

  /** 平滑飞到指定位姿：轨道目标 + 相机位置同步 lerp（easeOutCubic；时长按距离自适应 clamp 250~1200ms；OrbitControls 自带 min/max 钳制） */
  const animateCameraTo = useCallback(
    (endTarget: THREE.Vector3, endPos: THREE.Vector3) => {
      const oc = viewerRef.current?.getOrbitControls?.();
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      const canvasEl = stageRef.current?.querySelector('canvas') as HTMLCanvasElement | null;
      if (!oc || !cam) return;

      flyTokenRef.current += 1;
      const token = flyTokenRef.current;
      // ★ 滚轮/按下 = 用户接管：立刻终止动画并移除监听（这就是「飞过去后缩放被锁死」的解药）
      const seize = () => { flyTokenRef.current += 1; };
      canvasEl?.addEventListener('wheel', seize, { capture: true, once: true });
      canvasEl?.addEventListener('pointerdown', seize, { capture: true, once: true });
      const detach = () => {
        canvasEl?.removeEventListener('wheel', seize, { capture: true });
        canvasEl?.removeEventListener('pointerdown', seize, { capture: true });
      };

      const startTarget = oc.target.clone();
      const startPos = cam.position.clone();
      const t0 = performance.now();
      // ★ D4（2026-10-16）：飞行时长按距离自适应——旧值硬编码 350ms，在 800m 场景
      //   双击远处冲刺极其突兀，近距离又显拖沓。距离取「target 位移」与「相机位移」
      //   的较大者（哪个动得多按哪个算），clamp 到 250~1200ms。
      const flyDist = Math.max(
        startTarget.distanceTo(endTarget),
        startPos.distanceTo(endPos),
      );
      const dur = Math.min(1200, Math.max(250, flyDist * 2));
      const step = () => {
        if (token !== flyTokenRef.current) { detach(); return; } // 被新动画或用户输入抢占
        const k = Math.min(1, (performance.now() - t0) / dur);
        const e = 1 - Math.pow(1 - k, 3);
        oc.target.lerpVectors(startTarget, endTarget, e);
        cam.position.lerpVectors(startPos, endPos, e);
        oc.update();
        if (k < 1) { requestAnimationFrame(step); return; }
        detach();
      };
      requestAnimationFrame(step);
    },
    [viewerRef],
  );

  /** 双击聚焦：把轨道目标平滑移到世界点、相机推到指定距离（沿原视线方向推进） */
  const focusCameraOn = useCallback(
    (worldPoint: THREE.Vector3, endDist: number) => {
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (!cam || endDist <= 0) return;
      const dir = cam.position.clone().sub(worldPoint);
      if (dir.lengthSq() < 1e-6) return;
      const endPos = worldPoint.clone().add(dir.normalize().multiplyScalar(endDist));
      animateCameraTo(worldPoint, endPos);
    },
    [viewerRef, animateCameraTo],
  );

  /** 当前相机到轨道目标的距离（聚焦距离计算的基准） */
  const currentCamDist = useCallback(() => {
    const oc = viewerRef.current?.getOrbitControls?.();
    const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
    return oc && cam ? cam.position.distanceTo(oc.target) : 6;
  }, [viewerRef]);

  /**
   * ★ 落点模式：把屏幕点击换算为新商品的世界落点。
   * 优先 `pickPoint`（GPU 深度拾取，3DGS 底模表面命中，返回世界坐标）——
   * 点桌面/地面即取该表面高度（groundY 的单一真源）；
   * 点中空白（底模之外）兜底：沿视线取「当前相机距离」处的点，让模型落在空间里而非无穷远。
   */
  const computeDropWorld = useCallback(
    (clientX: number, clientY: number): Vec3 | null => {
      const picked = viewerRef.current?.pickPoint(clientX, clientY);
      if (picked) return [picked.position.x, picked.position.y, picked.position.z];
      const ray = rayFromScreen(clientX, clientY);
      if (!ray) return null;
      const d = currentCamDist();
      const p = ray.raycaster.ray.at(d, new THREE.Vector3());
      return [p.x, p.y, p.z];
    },
    [viewerRef, rayFromScreen, currentCamDist],
  );

  /**
   * ★ 面板放置（S3.6 贴墙融入）：拾取命中点 + 表面法线 → 贴面 anchor 与朝向。
   * 与 computeDropWorld 同源（pickPoint 深度拾取），但**保留法线**——面板要「贴」在表面上而非悬浮；
   * 点中空白时沿视线取相机距离处的点（与商品落点同款兜底），朝向相机。
   * 贴面判定/外移/抬升等纯逻辑在 types.panelPlacementFromHit（可单测）。
   */
  const computePanelPlacement = useCallback(
    (clientX: number, clientY: number): PanelPlacement | null => {
      const cam = viewerRef.current?.getCamera();
      const camPos: Vec3 = cam ? [cam.position.x, cam.position.y, cam.position.z] : [0, 1.6, 5];
      const picked = viewerRef.current?.pickPoint(clientX, clientY);
      if (picked) {
        return panelPlacementFromHit(
          {
            position: [picked.position.x, picked.position.y, picked.position.z],
            normal: picked.normal ? [picked.normal.x, picked.normal.y, picked.normal.z] : null,
          },
          camPos,
        );
      }
      const ray = rayFromScreen(clientX, clientY);
      if (!ray) return null;
      const d = currentCamDist();
      const p = ray.raycaster.ray.at(d, new THREE.Vector3());
      return panelPlacementFromHit({ position: [p.x, p.y, p.z], normal: null }, camPos);
    },
    [viewerRef, rayFromScreen, currentCamDist],
  );

  // ── 落点预览标记（pendingDropPoint）：用户已点选的「新商品落点」可视化 ──
  //   ★ 视觉（2026-09-16 用户定稿）：立体悬浮「对称陀螺」线框（纬线环叠成双锥菱形体）
  //     + 上下顶端辉光球 + 地面光波涟漪（外扩渐隐循环）——替代旧"青色小球+光环"。
  //   ★ 尺寸必须屏幕恒定（每帧按相机距离重算，同巡航航点规则）：固定米数在大尺度
  //     3DGS 场景会小到看不见、小场景又会过大——项目铁律，勿用固定世界尺寸。
  useEffect(() => {
    const viewer = viewerRef.current;
    const scene = viewer?.getScene();
    if (!ready || !scene || !pendingDropPoint) return;

    const group = new THREE.Group();
    group.name = 'drop-marker';
    group.position.set(pendingDropPoint[0], pendingDropPoint[1], pendingDropPoint[2]);

    /** 纬线圆环（XZ 平面，半径 r、高度 y）——陀螺线框的基本单元 */
    const ringMat = new THREE.LineBasicMaterial({ color: 0x53c8ff, transparent: true, opacity: 0.85, depthTest: false });
    const latRing = (r: number, y: number): THREE.LineLoop => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 40; i++) {
        const a = (i / 40) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const line = new THREE.LineLoop(geo, ringMat);
      line.renderOrder = 998;
      return line;
    };

    // ── 对称陀螺：纬线环从上尖到下尖，半径按 (1-|t|)^0.8 收口 → 菱形双锥线框 ──
    const gyro = new THREE.Group();
    const GYRO_R = 0.34;
    const GYRO_H = 0.42; // 半高（上下尖各 0.42）
    const LAT = 9;
    for (let i = 0; i < LAT; i++) {
      const t = (i / (LAT - 1)) * 2 - 1; // -1..1
      const r = GYRO_R * Math.pow(1 - Math.abs(t), 0.8);
      if (r < 0.015) continue;
      gyro.add(latRing(r, t * GYRO_H));
    }
    // 中腰加一道略亮的环（参考图中部最宽处的重点线）
    const waist = latRing(GYRO_R, 0);
    (waist.material as THREE.LineBasicMaterial).opacity = 1;
    gyro.add(waist);

    // ── 顶端辉光球（径向渐变 Sprite，加色混合）——上下尖各一颗，呼吸脉动 ──
    const glowTexture = (() => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d')!;
      const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.25, 'rgba(160,225,255,0.95)');
      grad.addColorStop(0.6, 'rgba(70,180,255,0.35)');
      grad.addColorStop(1, 'rgba(70,180,255,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
      const tex = new THREE.CanvasTexture(c);
      return tex;
    })();
    const glowMat = new THREE.SpriteMaterial({
      map: glowTexture,
      transparent: true,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    const glowTop = new THREE.Sprite(glowMat);
    glowTop.position.set(0, GYRO_H, 0);
    glowTop.scale.setScalar(0.34);
    glowTop.renderOrder = 999;
    const glowBottom = new THREE.Sprite(glowMat.clone());
    glowBottom.position.set(0, -GYRO_H, 0);
    glowBottom.scale.setScalar(0.26);
    glowBottom.renderOrder = 999;
    gyro.add(glowTop, glowBottom);

    // ── 地面光波涟漪：两道薄环外扩渐隐循环（相位差半周期）──
    const rippleMat = new THREE.MeshBasicMaterial({
      color: 0x36cfc9, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.7,
    });
    const ripples = [0, 1].map((i) => {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.96, 1.0, 48), rippleMat.clone());
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = 998;
      m.userData.phase = i * 0.5;
      return m;
    });

    group.add(gyro, ...ripples);
    scene.add(group);

    // ★ 每帧：屏幕恒定尺寸 + 陀螺自转 + 上下悬浮呼吸 + 辉光脉动 + 涟漪外扩
    const FRACTION = 0.03;
    let raf = 0;
    const sizeMarker = () => {
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (cam) {
        const d = Math.max(1e-3, cam.position.distanceTo(group.position));
        const world = 2 * d * Math.tan(THREE.MathUtils.degToRad(cam.fov ?? 50) / 2) * FRACTION;
        group.scale.setScalar(world);
      }
      const t = performance.now() / 1000;
      gyro.rotation.y = t * 0.9;                       // 陀螺慢速自转
      gyro.position.y = Math.sin(t * 2.2) * 0.06;      // 悬浮呼吸
      const pulse = 1 + Math.sin(t * 3.2) * 0.18;
      glowTop.scale.setScalar(0.34 * pulse);
      glowBottom.scale.setScalar(0.26 * (2 - pulse));
      for (const m of ripples) {
        const k = ((t * 0.55 + (m.userData.phase as number)) % 1 + 1) % 1; // 0..1 循环
        m.scale.setScalar(0.55 + k * 1.9);             // 外扩
        (m.material as THREE.MeshBasicMaterial).opacity = 0.75 * (1 - k); // 渐隐
      }
      raf = requestAnimationFrame(sizeMarker);
    };
    raf = requestAnimationFrame(sizeMarker);

    return () => {
      cancelAnimationFrame(raf);
      scene.remove(group);
      group.traverse((o) => {
        const anyObj = o as unknown as {
          geometry?: { dispose(): void };
          material?: (THREE.Material & { map?: { dispose(): void } }) | Array<THREE.Material & { map?: { dispose(): void } }>;
        };
        anyObj.geometry?.dispose?.();
        const mat = anyObj.material;
        if (Array.isArray(mat)) mat.forEach((m) => { m.map?.dispose?.(); m.dispose(); });
        else mat?.dispose?.();
      });
      glowTexture.dispose();
    };
  }, [ready, pendingDropPoint, viewerRef]);

  /** 双击聚焦到某个商品实例：目标 = 包围盒中心（高斯退化盒则用实例原点），距离按半径取 */
  const focusInstance = useCallback(
    (instanceId: string) => {
      const obj = getObject3D(instanceId);
      const m = getMatrix(instanceId);
      let center: THREE.Vector3 | null = null;
      let radius = 1;
      if (obj) {
        try {
          const box = new THREE.Box3().setFromObject(obj);
          if (!box.isEmpty()) {
            const size = box.getSize(new THREE.Vector3());
            center = box.getCenter(new THREE.Vector3());
            radius = Math.max(0.15, size.length() / 2);
          }
        } catch { /* 高斯族包围盒可能不可用 */ }
      }
      if (!center && m) center = new THREE.Vector3().setFromMatrixPosition(m);
      if (!center) return;
      focusCameraOn(center, Math.max(1.0, radius * 2.4));
    },
    [getObject3D, getMatrix, focusCameraOn],
  );

  /** ★ 飞到航点：恢复位置 + 注视点 + fov（与 RoomPanel 同源） */
  const flyToWaypoint = useCallback(
    (wp: { position: Vec3; target: Vec3; fov?: number }) => {
      const vr = viewerRef.current;
      if (!vr) return;
      try {
        vr.loadCameraConfig({ position: wp.position, target: wp.target, zoom: 1 });
        if (wp.fov) {
          const cam = vr.getCamera() as THREE.PerspectiveCamera | null;
          if (cam && typeof cam.fov === 'number') {
            cam.fov = wp.fov;
            cam.updateProjectionMatrix();
          }
        }
      } catch { /* ignore */ }
    },
    [viewerRef],
  );

  /** ★ 画布点选航点球：raycast 标记对象，返回 wpId */
  const pickWaypointAt = useCallback(
    (clientX: number, clientY: number): string | null => {
      const objs = waypointObjsRef.current;
      if (objs.length === 0) return null;
      const ray = rayFromScreen(clientX, clientY);
      if (!ray) return null;
      // 递归 intersectObjects：图钉是 Group，可命中球头/锥身等子网格
      const hits = ray.raycaster.intersectObjects(objs, true);
      if (hits.length > 0) {
        // 从命中对象向上查找到 Pin Group（携带 userData.wpId）
        let o: THREE.Object3D | null = hits[0].object;
        while (o && !o.userData.wpId) o = o.parent;
        return (o?.userData.wpId as string) ?? null;
      }
      return null;
    },
    [rayFromScreen],
  );

  // ── ★ 航点拖拽（2026-09-16 用户诉求：把过于曲折的轨道线路拖到合适位置）──
  //   设计：拖拽期间**不改文档**（避免每帧触发整组重建——数字牌是 CanvasTexture，重建昂贵），
  //   只①直接移动标记对象 ②原地更新管道几何；松手时 commit 一次（撤销友好、自动保存跟进）。
  //   平移语义：位置与注视点**同步位移** → 该航点记录的画面朝向保持不变，只挪位置。

  /** 拖拽中：只重建管道几何（保留材质），让线路跟着光标走 */
  const updateWaypointTubePreview = useCallback((dragId: string, dragPos: Vec3) => {
    const tube = waypointTubeRef.current;
    if (!tube) return;
    const d = docRef.current;
    const wps = (d.cruise.waypoints ?? []).filter((w) => Array.isArray(w.position) && w.position.length === 3);
    const pts = wps.map((w) =>
      w.id === dragId
        ? new THREE.Vector3(dragPos[0], dragPos[1], dragPos[2])
        : new THREE.Vector3(w.position[0], w.position[1], w.position[2]),
    );
    const geo = buildCruiseTubeGeometry(pts, d.cruise.loop ?? true);
    if (!geo) return;
    tube.geometry.dispose();
    tube.geometry = geo;
  }, []);

  /** 航点拖拽：按下（仅「轨道编辑」态 + 命中航点球才生效） */
  const handleStagePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (tool !== 'track') return;
      const hitId = pickWaypointAt(e.clientX, e.clientY);
      if (!hitId) return;
      const wp = (docRef.current.cruise.waypoints ?? []).find((w) => w.id === hitId);
      if (!wp) return;

      e.stopPropagation();                     // 避免同时触发实例选择
      setSelectedWaypointId(hitId);            // 高亮选中（金橙色）
      stageRef.current?.classList.remove('is-wp-hover');
      stageRef.current?.classList.add('is-wp-drag');   // 抓取中光标

      const startPos: Vec3 = [wp.position[0], wp.position[1], wp.position[2]];
      const startTarget: Vec3 = [wp.target[0], wp.target[1], wp.target[2]];
      // 拖拽平面：过航点、法线朝相机（DragControls 同款）→ 任意视角下命中点都稳定
      const plane = new THREE.Plane();
      const wpVec = new THREE.Vector3(startPos[0], startPos[1], startPos[2]);
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      const camDir = new THREE.Vector3();
      if (cam) cam.getWorldDirection(camDir);
      else camDir.set(0, 0, -1);
      plane.setFromNormalAndCoplanarPoint(camDir, wpVec);

      const startHit = new THREE.Vector3();
      const ray0 = rayFromScreen(e.clientX, e.clientY);
      const hitOk = !!ray0 && !!ray0.raycaster.ray.intersectPlane(plane, startHit) && Number.isFinite(startHit.x);
      if (!hitOk) startHit.copy(wpVec);        // 兜底：以航点本身作零点（位移从 0 起算）

      // ★ Shift 起拖 = 垂直模式（调航点高度/上下幅度）：每像素多少米按该航点深度换算
      const stageH = stageRef.current?.clientHeight ?? 600;
      const camDist = cam ? cam.position.distanceTo(wpVec) : 1;
      const fovRad = THREE.MathUtils.degToRad(cam?.fov && Number.isFinite(cam.fov) ? cam.fov : 50);
      const worldPerPixel = (2 * Math.max(camDist, 1e-3) * Math.tan(fovRad / 2)) / Math.max(stageH, 1);

      wpDragRef.current = {
        id: hitId,
        plane,
        startHit,
        startPos,
        startTarget,
        pointerId: e.pointerId,
        vertical: e.shiftKey,
        startClientY: e.clientY,
        worldPerPixel,
        moved: false,
        lastPos: startPos,
        lastTarget: startTarget,
      };
      // ★ 拖拽期间禁用轨道控制器：否则拖动航点的同时镜头也在转（互相打架）
      const oc = viewerRef.current?.getOrbitControls?.();
      if (oc) oc.enabled = false;
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch { /* 个别浏览器不支持指针捕获 → 退化为普通拖拽 */ }
    },
    [tool, pickWaypointAt, rayFromScreen, viewerRef],
  );

  /** 航点拖拽：移动（实时移动标记 + 更新管道预览；不改文档） */
  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent) => {
      const drag = wpDragRef.current;
      if (!drag) {
        // 未拖拽：悬停在航点上给「可拖拽」光标，让功能可被发现
        if (tool === 'track' && stageRef.current) {
          stageRef.current.classList.toggle('is-wp-hover', !!pickWaypointAt(e.clientX, e.clientY));
        }
        return;
      }
      if (e.pointerId !== drag.pointerId) return;

      let newPos: Vec3;
      let newTarget: Vec3;
      if (drag.vertical) {
        // ★ Shift 垂直模式：按屏幕纵向位移改高度 y（X/Z 不变）；屏幕往下拖 = 降低
        const dy = -(e.clientY - drag.startClientY) * drag.worldPerPixel;
        newPos = [drag.startPos[0], drag.startPos[1] + dy, drag.startPos[2]];
        newTarget = [drag.startTarget[0], drag.startTarget[1] + dy, drag.startTarget[2]];
      } else {
        const ray = rayFromScreen(e.clientX, e.clientY);
        if (!ray) return;
        const hit = new THREE.Vector3();
        if (!ray.raycaster.ray.intersectPlane(drag.plane, hit) || !Number.isFinite(hit.x)) return;
        // ★ 位移 = 本次命中点相对「按下时命中点」的增量。相机朝向平面与视线近乎垂直 →
        //   任意视角（含近平视）都稳定、且与鼠标位移严格成比例，不会像水平面那样"飘到天边"。
        const dx = hit.x - drag.startHit.x;
        const dz = hit.z - drag.startHit.z;
        // 只取水平增量：航点高度（y）保持不变
        newPos = [drag.startPos[0] + dx, drag.startPos[1], drag.startPos[2] + dz];
        newTarget = [drag.startTarget[0] + dx, drag.startTarget[1], drag.startTarget[2] + dz];
      }
      drag.moved = true;
      drag.lastPos = newPos;
      drag.lastTarget = newTarget;

      const marker = waypointObjsRef.current.find((o) => o.userData.wpId === drag.id);
      if (marker) marker.position.set(newPos[0], newPos[1], newPos[2]);
      updateWaypointTubePreview(drag.id, newPos);
      e.stopPropagation();
    },
    [tool, pickWaypointAt, rayFromScreen, updateWaypointTubePreview],
  );

  /** 航点拖拽：松手（提交一次 commit → 撤销/自动保存跟进） */
  const handleStagePointerUp = useCallback(
    (e: React.PointerEvent) => {
      const drag = wpDragRef.current;
      if (!drag) return;
      wpDragRef.current = null;
      stageRef.current?.classList.remove('is-wp-drag');
      const oc = viewerRef.current?.getOrbitControls?.();
      if (oc) oc.enabled = true;      // 恢复轨道控制器（track 态拖完航点后）
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch { /* ignore */ }

      if (!drag.moved) return;                             // 没移动 → 交给 click 去「飞到该航点」
      wpDragEndAtRef.current = Date.now();                 // 350ms 内吞掉随后的 click，避免拖完又飞镜头
      const { id, lastPos, lastTarget } = drag;
      commit((d) => ({
        ...d,
        cruise: {
          ...d.cruise,
          waypoints: (d.cruise.waypoints ?? []).map((w) =>
            w.id === id ? { ...w, position: lastPos, target: lastTarget } : w,
          ),
        },
      }));
    },
    [tool, viewerRef, commit],
  );

  /** ★ 轨道预览：沿航点轨迹走一遍（编辑器「预览巡航」调用 RoomPanel.previewPathRef） */
  const previewPath = useCallback(() => {
    const vr = viewerRef.current;
    const oc = vr?.getOrbitControls?.();
    const cam = vr?.getCamera() as THREE.PerspectiveCamera | null;
    const sampler = buildCruiseSampler(doc.cruise);
    if (!vr || !oc || !cam || !sampler) return; // 航点不足 → 不巡航

    const token = ++previewTokenRef.current;
    if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current);

    // ★ 2026-09-23「预览巡航一走一停」修复：预览是「相机由路径独占」模式，
    //   任何自转 / 阻尼残量都在与路径争夺控制权（历史 S3.14 曾因快照 bug 把 autoRotate
    //   误置 true；面板拖拽为此专门加了守卫，**预览巡航此前漏了**）。
    //   进入时：钉死 autoRotate + 临时关阻尼并同步 update 吃掉残量；释放时恢复原值。
    //   恢复值用 ref 保存**首次进入前**的状态：重复点击重入时不覆盖真值。
    if (!previewOcRestoreRef.current) {
      previewOcRestoreRef.current = { autoRotate: !!oc.autoRotate, damping: !!oc.enableDamping };
    }
    try {
      oc.autoRotate = false;
      oc.enableDamping = false;   // 关阻尼吃残量（预览期不需要缓动，路径本身就是运动源）
      oc.update();                // 一次性结清历史 sphericalDelta / panOffset
    } catch { /* ignore */ }
    const releaseControls = () => {
      // ★ 先摘 seize 监听器（无论是否触发过），再归还控制器——两者必须成对，防监听器累积
      previewSeizeCleanupRef.current?.();
      previewSeizeCleanupRef.current = null;
      const prev = previewOcRestoreRef.current;
      if (!prev) return;
      previewOcRestoreRef.current = null;
      try {
        oc.autoRotate = prev.autoRotate;
        oc.enableDamping = prev.damping;
      } catch { /* ignore */ }
    };

    const speed = effectiveCruiseSpeed(doc.cruise, sampler.length);
    const totalMs = (sampler.length / speed) * 1000;

    // ★ 到站停留（2026-10-01 用户需求「航点停留时间，最多 90 秒」）：预览与前台 runTrack
    //   同语义——配了 dwellMs 的航点镜头钉住停满（真实时间，不乘倍速），所见即发布所见。
    const dwellList = validCruiseWaypoints(doc.cruise)
      .map((w, i) => ({
        u: sampler.waypointU[i] ?? 0,
        ms: typeof w.dwellMs === 'number' && w.dwellMs > 0 ? Math.min(90_000, w.dwellMs) : 0,
      }))
      .filter((d) => d.ms > 0)
      .sort((a, b) => a.u - b.u);
    let walkElapsed = 0;   // 行走钟（决定 u；停留期间不增长）
    let dwellIdx = 0;
    let dwellElapsed = 0;
    let lastTs = performance.now();

    const applyPose = (u: number) => {
      const pose = sampler.sampleAt(u);
      cam.position.copy(pose.position);
      oc.target.copy(pose.target);
      if (typeof pose.fov === 'number' && Number.isFinite(pose.fov)) {
        cam.fov = pose.fov;
        cam.updateProjectionMatrix();
      }
      oc.update();
    };

    const step = () => {
      if (previewTokenRef.current !== token) return; // 被取消（再次点击/交互/卸载）
      const now = performance.now();
      const dt = Math.min(100, now - lastTs);        // 切窗回来 dt 钳制（防预览跳变）
      lastTs = now;
      // ★ 到站停留：命中停留点期间【不推进行走钟】= 轨道真正停下（2026-10-01 修复
      //    「停满即瞬移」：此前 walkElapsed 停留帧仍累加、只钉 u 显示，停满后 u 跳到
      //    N 秒后的位置）。停留只走 dwellElapsed（真实秒数），walkElapsed 冻结。
      const dw = dwellList[dwellIdx];
      const dwellNow = !!dw && walkElapsed / totalMs >= dw.u;
      if (dwellNow) {
        dwellElapsed += dt;
        if (dwellElapsed >= dw!.ms) { dwellIdx += 1; dwellElapsed = 0; }
      } else {
        walkElapsed += dt;
      }
      let u = dwellNow ? dw!.u : walkElapsed / totalMs;   // 闭环回绕需重赋值 → let
      if (sampler.closed) {
        if (!dwellNow && u >= 1) dwellIdx = 0;   // 闭环回绕：停留游标复位，每圈停留都重放
        if (!dwellNow) u = u % 1;
      } else if (!dwellNow && u >= 1) {
        applyPose(1); // 非闭环：走到终点停住即结束预览
        previewTokenRef.current = 0;
        previewRafRef.current = 0;
        releaseControls();
        return;
      }
      applyPose(u);
      previewRafRef.current = requestAnimationFrame(step);
    };

    // ★ 用户交互（滚轮/拖拽/点击）即接管相机 → 取消预览（同时恢复控制器开关 + 摘监听器）
    const seize = () => {
      previewTokenRef.current = 0;
      if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = 0;
      releaseControls();
    };
    const canvasEl = stageRef.current?.querySelector('canvas');
    if (canvasEl) {
      // 重入前先摘下上一次的（若有）——幂等，不依赖 once 的自动移除
      previewSeizeCleanupRef.current?.();
      canvasEl.addEventListener('wheel', seize, { capture: true });
      canvasEl.addEventListener('pointerdown', seize, { capture: true });
      previewSeizeCleanupRef.current = () => {
        canvasEl.removeEventListener('wheel', seize, true);
        canvasEl.removeEventListener('pointerdown', seize, true);
      };
    }

    previewRafRef.current = requestAnimationFrame(step);
  }, [viewerRef, doc.cruise]);

  // ★ 把预览函数挂到页面层 ref（RoomPanel「预览巡航」调用）；卸载时清空
  useEffect(() => {
    if (previewPathRef) previewPathRef.current = previewPath;
    return () => {
      if (previewPathRef) previewPathRef.current = null;
    };
  }, [previewPath, previewPathRef]);

  // 卸载时确保预览 RAF 被清理 + 控制器守卫释放（2026-09-23 质量审：此前漏释放，
  // 中途卸载会把 pin 过的 autoRotate/damping 状态残留在 viewer 上）
  useEffect(
    () => () => {
      if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current);
      previewSeizeCleanupRef.current?.();
      previewSeizeCleanupRef.current = null;
      const prev = previewOcRestoreRef.current;
      if (prev) {
        previewOcRestoreRef.current = null;
        const oc = viewerRef.current?.getOrbitControls?.();
        try {
          if (oc) { oc.autoRotate = prev.autoRotate; oc.enableDamping = prev.damping; }
        } catch { /* ignore */ }
      }
    },
    [],
  );

  // ── 左栏/新增商品选择（selectSource==='list'）→ 镜头自动定位 ──
  //   优先飞到「拍照机位」（posterImage 对应的 shotCamera，海报与实际画面一致）；
  //   没拍过照则以模型包围盒为中心凑近。底模卡片则回到默认机位。
  //   依赖 selectSeq（每次选择自增）：重复点击同一项也能再次定位。
  useEffect(() => {
    if (!ready || selectSource !== 'list' || !selectedId) return;
    if (selectedId === ROOM_SELECTION_ID) {
      const cam = doc.room?.defaultCamera;
      if (cam) animateCameraTo(new THREE.Vector3(...cam.target), new THREE.Vector3(...cam.position));
      return;
    }
    const inst = doc.instances.find((it) => it.instanceId === selectedId);
    if (!inst) return;
    if (inst.shotCamera) {
      animateCameraTo(new THREE.Vector3(...inst.shotCamera.target), new THREE.Vector3(...inst.shotCamera.position));
    } else {
      focusInstance(selectedId);
    }
    // ★ 刻意只依赖 [ready, selectSeq]：选择发生时定位一次。selectSource/selectedId/doc 从当次渲染闭包读取
    //   （select() 原子性地同时更新它们，闭包必然新鲜）。若把不稳定的回调/文档放进依赖，
    //   任何重渲染都会重放飞行 → 相机被反复拉回拍照机位，用户缩放完全失效（实测踩坑）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, selectSeq]);

  /**
   * 双击画布：
   * ① 双击商品 → 选中 + 镜头凑近该商品；
   * ② 双击底模/空白 → 镜头对准点击点并拉近（高斯底模射线失效时，沿视线方向取等距点兜底）。
   *    解决「模型在场景另一头，找不到/看不清」——双击哪里就飞到哪里。
   */
  const handleStageDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      if (tool !== 'select') return;
      const target = e.target as HTMLElement;
      if (target?.closest('.sc-pin, .sc-transform-panel')) return;

      const pickedId = pickInstanceAt(e.clientX, e.clientY);
      if (pickedId) {
        // ★ 即使是同一实例也要重选：把来源升级为 canvas → 挂上 Gizmo 进入编辑态
        select(pickedId, 'canvas');
        focusInstance(pickedId);
        return;
      }

      const ray = rayFromScreen(e.clientX, e.clientY);
      if (!ray) return;
      const curDist = currentCamDist();
      let hit: THREE.Vector3 | null = null;
      const roomObj = viewerRef.current?.getModel();
      if (roomObj) {
        try {
          const hits = ray.raycaster.intersectObject(roomObj, true);
          if (hits.length > 0) hit = hits[0].point.clone();
        } catch { /* 高斯族射线求交不支持 */ }
      }
      if (hit) {
        // 命中底模表面：对准命中点，拉近到 55%（下限 0.8m，避免贴脸）
        focusCameraOn(hit, Math.max(0.8, curDist * 0.55));
      } else {
        // 兜底（高斯底模射线失效）：把轨道目标移到视线上「与当前目标等距」的点，再温和拉近（避免钻进墙面）
        focusCameraOn(ray.raycaster.ray.at(curDist, new THREE.Vector3()), Math.max(1.0, curDist * 0.7));
      }
    },
    [tool, pickInstanceAt, selectedId, select, focusInstance, rayFromScreen, viewerRef, focusCameraOn, currentCamDist],
  );

  const handleStageClick = useCallback(
    (e: React.MouseEvent) => {
      // ★ 刚结束航点拖拽 → 吞掉这次 click（浏览器在 pointerup 后仍会补发 click，
      //   不吞会先「拖到新位置」又「飞回旧位置」，看起来像拖拽失效）
      if (Date.now() - wpDragEndAtRef.current < 350) return;

      // ★ 轨道工具：只与航点交互（点中航点即飞过去并选中；点空白不触发实例选择/落点）
      if (tool === 'track') {
        const hitId = pickWaypointAt(e.clientX, e.clientY);
        if (hitId) {
          const wp = (doc.cruise.waypoints ?? []).find((w) => w.id === hitId);
          if (wp) {
            flyToWaypoint(wp);
            setSelectedWaypointId(hitId);
          }
        }
        return;
      }

      if (tool === 'select') {
        // 本次点击来自 Gizmo 手柄（300ms 内命中过）→ 不是点选，直接豁免（时间戳自愈不卡死）
        if (Date.now() - gizmoHitAtRef.current < 300) {
          gizmoHitAtRef.current = 0;
          return;
        }
        const target = e.target as HTMLElement;
        // 热点按钮自带 stopPropagation；面板已 stopPropagation，这里只兜底
        if (target?.closest('.sc-pin, .sc-transform-panel')) return;

        // ★ 先拾取数据面板（S2）：真 3D 贴片可能挡在商品前；命中即选中面板并结束本次点选
        const rayStage = rayFromScreen(e.clientX, e.clientY);
        const panelHit = rayStage ? pickPanel(rayStage.raycaster) : null;
        if (panelHit) {
          onSelectedPanelIdChange?.(panelHit.id);
          return;
        }
        onSelectedPanelIdChange?.(null);   // 未命中面板（点实例/空白）→ 清空面板选中

        // ★ 标注展签拾取（2026-09-21）：徽章/展开卡片也可能挡在商品前 ——
        //   命中即选中其所属商品，并展开/收起该展签（同一条再点 = 收起）
        const noteHit = rayStage ? pickNote(rayStage.raycaster) : null;
        if (noteHit) {
          // ★ 标注画布拖拽定位（2026-10-02）：select/move 工具下点击展签 → 挂 Gizmo 直接拖拽改锚点
          if (tool === 'select' || tool === 'move') setSelectedNoteKey(noteHit.id);
          if (noteHit.productKey && noteHit.productKey !== selectedId) select(noteHit.productKey, 'canvas');
          toggleNote(noteHit.id);
          return;
        }

        setSelectedNoteKey(null);   // ★ 点实例/空白 → 退出标注拖拽，恢复实例 Gizmo
        const pickedId = pickInstanceAt(e.clientX, e.clientY);
        if (pickedId) {
          select(pickedId, 'canvas');
        } else {
          // ★ D7（2026-10-16）：点空白 → 回落到「空间底模」但用 'idle' 源（非 canvas）→
          //   既在右栏保留底模信息，又不挂 Gizmo（selectSource!=='canvas' 不挂）、不飞相机
          //   （仅 'list' 源才飞）。彻底消灭"点空白就选中底模+Gizmo 弹屏中央→底模被拖飞"。
          select(ROOM_SELECTION_ID, 'idle');
        }
        return;
      }

      // ── 指定新商品落点 ──
      // ★ 核心需求（2026-09-16 用户实测）：点哪落哪，模型不再"乱跑"到相机前方地面。
      //   点画布即记录世界坐标（pickPoint 命中底模表面）作为草稿落点，再「添加商品」即落此处；
      //   可重复点击刷新落点。不切走本模式，方便用户先瞄好位置再挑模型。
      if (tool === 'drop-instance') {
        const world = computeDropWorld(e.clientX, e.clientY);
        if (world) onPickPlacement?.(world);
        else message.warning('未能取到落点（底模可能未加载完），请稍候再点');
        return;
      }

      // ── 落数据面板（S2 / S3.6 贴墙融入）──
      // ★ 默认落为**场景级**面板（anchor=世界坐标，instanceId=null）：点哪落哪 + **贴面朝向**——
      //   命中墙面 → 法线对齐 + 沿法线外移 2cm（贴在墙上，不再垂直于视线悬浮）；
      //   命中地面/顶面 → 竖直摆放 + 抬升半高；无表面信息 → 维持面向相机（旧行为零回归）。
      //   放置后自动选中 → 右栏检查器绑数据源/字段，画布实时预览（示意视图）。
      if (tool === 'drop-panel') {
        const placement = computePanelPlacement(e.clientX, e.clientY);
        if (!placement) {
          message.warning('未能取到落点（底模可能未加载完），请稍候再点');
          return;
        }
        const cur = doc.panels ?? [];
        if (cur.length >= MAX_SCENE_PANELS) {
          message.warning(`数据面板已达上限（${MAX_SCENE_PANELS} 块）`);
          return;
        }
        // ★ S3.26b：按「子工具」类型落面板（看板=kpi / 展签=sign / 海报=image / 视频=video）
        const subTool = getPanelSubTool();
        const subComponent: ScenePanel['component'] =
          subTool === 'image' ? 'image' : subTool === 'video' ? 'video' : subTool === 'sign' ? 'sign' : 'kpi';
        const panel: ScenePanel = {
          id: createPanelId(),
          title: `${subComponent === 'image' ? '海报' : subComponent === 'video' ? '视频屏' : subComponent === 'sign' ? '展签' : '看板'} ${cur.length + 1}`,
          instanceId: null,
          anchor: placement.anchor,
          // ★ 场景感知默认尺寸（2026-09-22 用户反馈「海报怎么这么大」——茶馆 ±0.5m 微缩场景里
          //   0.66m 缺省=一面墙）。底模包围盒最长边 × 12% 为缺省宽（大佛寺 30m → 钳回 0.66 上限；
          //   茶馆 ~1m → ≈0.12m）。无包围盒信息时维持 0.66 原缺省。
          size: (() => {
            const sb = sceneBoundsRef.current;
            const maxDim = sb
              ? Math.max(sb.max[0] - sb.min[0], sb.max[1] - sb.min[1], sb.max[2] - sb.min[2])
              : 0;
            const defW = maxDim > 0.5 ? Math.min(0.66, Math.max(0.08, Number((maxDim * 0.12).toFixed(3)))) : 0.66;
            if (subComponent === 'video') return { w: defW, h: Number((defW * 9 / 16).toFixed(3)) };
            if (subComponent === 'sign') return { w: Number(Math.min(defW, 0.4).toFixed(3)), h: Number((Math.min(defW, 0.4) * 0.625).toFixed(3)) };
            return { w: defW, h: Number((defW * 0.4 / 0.66).toFixed(3)) };
          })(),
          rotationY: placement.rotationY,
          component: subComponent,
          binding: { datasourceId: '', fields: [], refreshMs: 5000 },
        };
        commit((d) => ({ ...d, panels: [...(d.panels ?? []), panel] }));
        onToolChange('select');
        onSelectedPanelIdChange?.(panel.id);
        message.success(
          placement.snapped === 'wall'
            ? '面板已贴墙放置（朝向随墙面）——请在右栏绑定数据源'
            : '数据面板已放置——请在右栏绑定数据源',
        );
        return;
      }

      // ── 落热点 / 落标注 ──
      // ★ 判定复用 dropTargeting.pickDropTarget：① 射线∩世界包围盒（网格族）
      //   ② 屏幕投影兜底（高斯 SplatMesh 包围盒退化时）。锚点：盒命中用交点，
      //   屏幕命中用"射线离商品中心最近点"。不依赖 pickPoint（对 Spark 高斯失效）。
      const ray = rayFromScreen(e.clientX, e.clientY);
      if (!ray) return;

      const picked = pickDropTarget({
        raycaster: ray.raycaster,
        camera: ray.camera,
        width: ray.rect.width,
        height: ray.rect.height,
        px: e.clientX - ray.rect.left,
        py: e.clientY - ray.rect.top,
        candidates: buildCandidates(),
      });

      const targetId = picked.id;
      let anchorWorld = picked.world;

      if (!targetId || !anchorWorld) {
        console.warn('[SceneCanvas] 落点未命中任何商品', {
          候选诊断: picked.diag.map((d) => ({
            商品: doc.instances.find((it) => it.instanceId === d.id)?.alias ?? d.id,
            屏幕距离px: d.screenDistPx,
            允许px: d.allowPx,
          })),
          提示: picked.diag.length === 0 ? '没有实例挂载到画布（模型可能仍在加载）' : '点击位置离所有商品都太远',
        });
        message.warning('点击位置不在任何商品本体上，请对准商品再落点');
        return;
      }
      if (picked.via === 'screen') console.info('[SceneCanvas] 落点使用屏幕投影兜底命中', targetId);

      // 点中的商品 ≠ 当前选中 → 自动切换选中（所见即所得）
      if (targetId !== selectedId) {
        select(targetId, 'canvas');
        message.info(`已自动选中「${doc.instances.find((it) => it.instanceId === targetId)?.alias ?? targetId}」`);
      }

      // 锚点精修：网格族与实例自身 mesh 精确求交（真正贴在表面）；高斯族无三角面，保留上面结果
      const targetObj = getObject3D(targetId);
      if (targetObj) {
        try {
          const meshHits = ray.raycaster.intersectObject(targetObj, true);
          if (meshHits.length > 0) anchorWorld = meshHits[0].point;
        } catch { /* 高斯族射线求交不支持 */ }
      }

      const local = worldToLocal(targetId, anchorWorld);
      if (!local) return;
      const anchor: [number, number, number] = [local.x, local.y, local.z];
      const targetAlias = doc.instances.find((it) => it.instanceId === targetId)?.alias ?? '';
      if (tool === 'drop-hotspot') {
        // ★ 编号由「选项栏 · 起始编号 / 自动递增」决定（单一真源在 editor 偏好）。
        //   ★ 2026-09-23 审计修复：原式 `auto || hsAuto ? max+1 : 1` 在「自动递增」默认开启时
        //   会**架空起始编号**（选 5 也没用）。现改组合语义：
        //   · auto/续号 → max+1；· 起始 N + 递增 → max(N, max+1)（新场地从 N 起、已有号续排）；
        //   · 起始 N + 不递增 → 固定 N。
        const maxSeq = doc.instances.reduce(
          (m, it) => (it.hotspot?.seq && it.hotspot.seq > m ? it.hotspot.seq : m),
          0,
        );
        const startNum = editor.hsStart === 'auto' ? 0 : Number(editor.hsStart) || 1;
        const seq = editor.hsStart === 'auto'
          ? maxSeq + 1
          : editor.hsAuto
            ? Math.max(startNum, maxSeq + 1)
            : startNum;
        commit((d) => ({
          ...d,
          instances: d.instances.map((it) =>
            it.instanceId === targetId
              ? { ...it, hotspot: { seq, anchor, offsetAlong: it.hotspot?.offsetAlong ?? 0.03 } }
              : it,
          ),
        }));
        message.success(`编号热点 ${String(seq).padStart(2, '0')} 已锚定到「${targetAlias}」`);
        onToolChange('select');
      } else {
        // ★ 标注由「选项栏 · 样式 / 字号 / 连续落点」决定（editor 偏好）；样式字号落库随标注。
        // ★ 同上（2026-10-02）：连续落标注同毫秒会撞 id，补随机段
        const nid = `note-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
        commit((d) => ({
          ...d,
          instances: d.instances.map((it) =>
            it.instanceId === targetId
              ? {
                  ...it,
                  notes: [
                    ...it.notes,
                    {
                      id: nid,
                      title: `标注 ${it.notes.length + 1}`,
                      anchor,
                      description: '',
                      imageUrl: null,
                      style: editor.noteStyle,
                      badgeSize: editor.noteSize,
                    },
                  ],
                }
              : it,
          ),
        }));
        message.success(`子标注已添加到「${targetAlias}」`);
        // ★ 落完即展开该展签（2026-09-21）：此前落完点在画布上「什么都没发生」，
        //   用户不知道落到了哪、卡片长什么样。key 口径与 useNoteSigns 一致。
        expandNote(`${targetId}:${nid}`);
        if (!editor.noteChain) onToolChange('select');
      }
    },
    [tool, selectedId, viewerRef, worldToLocal, commit, pickPanel, pickNote, toggleNote, expandNote, getNoteObject3D, onSelectedPanelIdChange, doc.panels, editor.hsStart, editor.hsAuto, editor.noteStyle, editor.noteSize, editor.noteChain, doc.instances, doc.cruise.waypoints, onToolChange, select, rayFromScreen, buildCandidates, pickWaypointAt, flyToWaypoint, computeDropWorld, computePanelPlacement, onPickPlacement, selectedNoteKey, setSelectedNoteKey],
  );

  // ── 锚点健康检查：锚点世界位置明显落在商品包围盒外 = 历史坏锚点（修复前落的）──
  //   标红 + 提示重落，避免"编号飘在空中却看不出问题"。
  const staleHotspots = useMemo(() => {
    const stale: Record<string, boolean> = {};
    for (const inst of doc.instances) {
      if (!inst.hotspot) continue;
      const obj = getObject3D(inst.instanceId);
      const m = getMatrix(inst.instanceId);
      if (!obj || !m) continue;
      try {
        const box = new THREE.Box3().setFromObject(obj);
        // ★ 盒子退化（高斯 SplatMesh 常见）时不做判断，避免误报一片红
        if (box.isEmpty() || Math.max(...box.getSize(new THREE.Vector3()).toArray()) < 0.05) continue;
        const p = new THREE.Vector3(...inst.hotspot.anchor).applyMatrix4(m);
        stale[inst.instanceId] = !box.expandByScalar(0.15).containsPoint(p);
      } catch { /* 几何不可用时不做判断 */ }
    }
    return stale;
  }, [doc.instances, getObject3D, getMatrix]);

  // ── 当前选中的实例（供属性面板使用）──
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
      <div
        ref={stageRef}
        className="sc-stage__viewport"
        onClick={handleStageClick}
        onDoubleClick={handleStageDoubleClick}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerLeave={() => {
          // 未在拖拽时离开画布 → 复位「可拖拽」光标
          if (!wpDragRef.current) stageRef.current?.classList.remove('is-wp-hover');
        }}
      >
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
          enableClickFocus={false}
          autoRotate={false}
          // ★ S3.25 真凶修复（"松开鼠标后底模跟着漂浮拉动"）：
          //   编辑器把 1/2/3 用作「移动/旋转/缩放」，而 Viewer 默认也把 1/2/3 当
          //   「轨道/飞行/步行」——快捷键冲突让 Viewer **静默切进飞行模式**（模式 UI 在编辑器里不可见），
          //   于是 FlyControls 的 dragToLook 接管画布拖拽、残留输入每帧推相机：拖拽期被禁（拖时不动）、
          //   松手恢复 ⇒ 相机立刻被拉走 = 用户看到的"底模跟着漂浮"（也解释了 1724mm/帧 与「未捕获写入方」）。
          enableKeyboard={false}
          cameraMode="orbit"
          backgroundColor="#111425"
          // ★ D1/D2：编辑器开启视野平移(右键/双指) + 滚轮朝光标缩放
          enablePan={true}
          zoomToCursor={true}
          // ★ D3：编辑器放宽相机远裁剪面与缩放距离——大场景(828m+)不被 200m 钳住/远处被裁，小场景仍贴近检视
          cameraFarOverride={20000}
          minDistanceOverride={0.05}
          maxDistanceOverride={10000}
          enableControls={tool === 'select' || tool === 'track'}
          height="100%"
          // ★ 加载期海报垫底（2026-09-25）：流式底模骨架阶段用缩略图/场景封面盖住黑底稀疏点云
          posterUrl={room.model.thumbnail || doc.coverUrl || undefined}
          onLoadComplete={handleRoomLoadComplete}
          onError={handleRoomLoadError}
        />

        {/* 热点叠加层 */}
        <div className="sc-pins">
          {doc.instances.map((inst) => {
            if (!editor.showHotspots) return null;
            const pos = pins[inst.instanceId];
            if (!inst.hotspot || !pos || !pos.visible) return null;
            const active = inst.instanceId === selectedId;
            const failed = status[inst.instanceId] === 'error' || !!errors[inst.instanceId];
            const stale = !!staleHotspots[inst.instanceId];
            return (
              <Tooltip
                key={inst.instanceId}
                title={
                  failed
                    ? `${inst.alias}（模型加载失败）`
                    : stale
                      ? `${inst.alias}：编号锚点已脱离商品本体（历史数据），请在右栏「重新落点」`
                      : inst.alias
                }
              >
                <button
                  type="button"
                  className={`sc-pin${active ? ' is-active' : ''}${failed ? ' is-error' : ''}${stale ? ' is-stale' : ''}`}
                  style={{ left: pos.x, top: pos.y }}
                  onClick={(e) => { e.stopPropagation(); select(inst.instanceId); }}
                >
                  {String(inst.hotspot.seq).padStart(2, '0')}
                </button>
              </Tooltip>
            );
          })}
        </div>

        {tool !== 'select' && (
          <>
            {tool !== 'track' && <div className="sc-stage__crosshair" />}
            {/* 落点 / 轨道模式操作提示（消除"点了没反应"的困惑） */}
            <div className="sc-stage__modehint">
              {tool === 'drop-instance'
                ? '指定落点：点击画布上的位置（桌面/地面/任意表面）即记录为新商品落点；可重复点击刷新。之后从左侧「添加商品」选取模型即落在此处'
                : tool === 'drop-hotspot'
                  ? '落编号热点：点击画布上的商品即可锚定（点空白无效果，Esc 返回选择）'
                  : tool === 'track'
                    ? '轨道编辑：点航点飞过去并选中；拖拽编号标记调整线路；Shift+拖调高度'
                    : '落子标注：点击画布上的商品即可添加，可连续落多个（Esc 返回选择）'}
              {tool === 'drop-instance' && pendingDropPoint && (
                // ★ 必须 stopPropagation：本按钮在画布 viewport 内，否则点击会冒泡到
                //   handleStageClick → 在 drop-instance 模式下"刚清掉又立刻落了一个新点"
                <button
                  type="button"
                  className="sc-stage__cleardrop"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClearPlacement?.();
                  }}
                >
                  清除落点
                </button>
              )}
            </div>
          </>
        )}

        {/* ★ 变换 HUD（底部单行：位置 X/Y/Z · 旋转 X/Y/Z · 缩放 S · 贴地；键入/失焦即改）
            ★ 底模选中同样显示（2026-09-30 底模可操作配套）——无 fit 数据故不显示「贴地」 */}
        {selectedId && displayCoords && tool === 'select' && (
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

            {!isRoomSelected && (
              <button
                type="button"
                className="sc-transform-panel__ground"
                title="一键贴面：包围盒底部落到「接触面高度」（落点处表面；未指定落点则落世界地面 y=0）"
                onClick={snapSelectedToGround}
              >
                贴地
              </button>
            )}
          </div>
        )}
      </div>

      {/* ★ 俯瞰（顶视）控件已移至顶部「工具栏 → 轨道选项栏」（v1.2 规范：删画布左缘浮层，避免与选项栏重复） */}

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
