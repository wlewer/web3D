/**
 * SceneCanvas —— 中栏 3D 编排画布（v2 对标 SuperSplat）
 *
 * 四件事：
 *   1. 渲染空间底模（Base3DViewer）
 *   2. 商品实例挂载（useSceneInstances，按格式族分流）
 *   3. ★ TransformControls 变换 Gizmo + 属性面板（对标 SuperSplat）
 *
 * ★ 2026-10-28：编辑器画布不再渲染商品编号胶囊（01…N）——
 *   编号只在左栏/发布数据/前台展厅出现，避免模型本体上的数字与用户标准编号冲突；
 *   同时移除每帧热点投影与坏锚点 Box3 检查，降低编辑器主线程开销。
 *   ★ 2026-11-07 补：当年被移除的是「每帧 setState + 每帧 getBoundingClientRect + 坏锚点
 *   Box3 全量检查」这套写法，不是「DOM 悬浮层」本身。屏幕空间 2D 卡片层（src/overlay）
 *   重新引入时必须守住两条：永不在模型上画编号；投影一律直接写 el.style，
 *   并走内核的空闲跳过 + 30fps 上限（判据见 overlay/kernel.ts）。
 *
 * ★ v2 改进（对标 SuperSplat）：
 *   - TC 可靠显示：确保加入正确的 THREE.Scene、绑定正确的 canvas DOM
 *   - 选择拾取增强：支持 SplatMesh（屏幕投影兜底）+ 热点按钮直达选中
 *   - 属性面板：右侧详情区显示选中实例的 XYZ 位置 / XYZ 欧拉旋转 / 统一缩放（均可编辑）
 *   - 拖拽实时预览：silent 更新 + 松手 commit（undo 友好）
 *
 * @date 2026-09-12
 */
import React, { useCallback, useRef, useState, useEffect, useMemo, startTransition } from 'react';
import { Alert, Empty, message, InputNumber } from 'antd';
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
  message.warning(tf('落点超出场景合理范围，已限制在安全域内——请把对象拖回房间附近'), 5);
};
const anchorWasClamped = (before: [number, number, number], after: [number, number, number]) =>
  before.some((v, i) => Math.abs(v - after[i]) > 1e-9);
type SceneBounds = { min: [number, number, number]; max: [number, number, number] } | null;
// ★ D10（2026-10-16）：兜底安全域从 ±30m 放大到 ±SAFE_ANCHOR_FALLBACK_M。
//   旧值对巨石阵(828m)等「高斯底模包围盒退化(bounds=null)」场景过紧，商品拖到 ±30m 外
//   即被钳死，表现为"拖到一半拖不动"。兜底域仅当 bounds 退化时生效；微缩/人类尺度 mesh
//   场景仍走真实 bounds（±(bounds+2)），放大不影响它们。
const SAFE_ANCHOR_FALLBACK_M = 2000;
/**
 * 拖拽时写入 React 文档的上限频率（30fps）。
 * 8M 高斯的 Spark 异步排序期间，React 全树每帧同步只会和 GPU 抢主线程；
 * 画面本身每帧已由 three 对象直接更新，文档/右栏/HUD 30fps 足够。
 */
const DRAG_WRITE_INTERVAL_MS = 33;
/**
 * ★ 拾取诊断开关（2026-10-27）：URL 带 `?scdiag=1` 时打印「落点/单击」的拾取三要素实况
 *   （pickPoint 是否命中、可用盒来源与范围、最终落点坐标）。
 *   默认关闭、纯 console.log、不改任何行为 —— 排查「点了没反应 / 落点埋地」的标准取证入口。
 */
/** 点云邻域网格哈希（建索引 / 查询共用同一份，避免两处写法漂移导致查不到点） */
const splatGridHash = (ix: number, iy: number, iz: number): number =>
  (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) | 0;

/**
 * 射线管最近点：在点集里取「到射线垂距 ≤ tolM 且沿射线 t 最小」的真实采样点。
 * 稀疏 3DGS 单射线会从缝里穿过去（实测 486k 点房间 60% 漏检），
 * 用它把"指到墙上"变成"吸附到墙上最近的真实点"（点本身在模型上，不会凭空造点）。
 */
function tubeNearestPoint(
  pts: Float32Array, ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number, tolM: number,
): { t: number; x: number; y: number; z: number } | null {
  const tol2 = tolM * tolM;
  let bestT = Infinity, bi = -1;
  for (let i = 0; i < pts.length; i += 3) {
    const px = pts[i] - ox, py = pts[i + 1] - oy, pz = pts[i + 2] - oz;
    const t = px * dx + py * dy + pz * dz;
    if (t <= 0 || t >= bestT) continue;
    const perp2 = px * px + py * py + pz * pz - t * t;
    if (perp2 <= tol2) { bestT = t; bi = i; }
  }
  return bi < 0 ? null : { t: bestT, x: pts[bi], y: pts[bi + 1], z: pts[bi + 2] };
}

const SC_DIAG =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('scdiag') === '1';
const clampSceneAnchor = (a: [number, number, number], bounds: SceneBounds): [number, number, number] => {
  // ★ 2026-11-10：外扩从固定 2m 改为「2m 与场景尺寸 15% 取大」——
  //   屋顶/露台等场景边界外的合法落点不再被死死钳回原点附近（用户实测"一拖就回原点"）
  const margin = (i: number) => {
    if (!bounds) return 2;
    const span = Math.max(0.001, bounds.max[i] - bounds.min[i]);
    return Math.max(2, span * 0.15);
  };
  const lo = (i: number) => (bounds ? bounds.min[i] - margin(i) : -SAFE_ANCHOR_FALLBACK_M);
  const hi = (i: number) => (bounds ? bounds.max[i] + margin(i) : SAFE_ANCHOR_FALLBACK_M);
  return [
    Math.max(lo(0), Math.min(hi(0), a[0])),
    Math.max(lo(1), Math.min(hi(1), a[1])),
    Math.max(lo(2), Math.min(hi(2), a[2])),
  ];
};

// ★ D6 / 2026-10-28 三套 TC 单一真源：摘除哪些 Gizmo 手柄。
//   XY/XZ/YZ 三个平面手柄全部保留（拖商品/底模到桌面、墙面、任意竖直平面都能一次到位），
//   只摘除万能旋转球 XYZE（它的射线命中区与轴/平面重叠，误触成本高，旋转仍用 X/Y/Z 轴）。
//   three 内置 raycast 命中顺序「轴优先于平面」，误触可控。
//   ★ 实例/面板海报/标注三套 TransformControls 必须同口径，否则手感割裂。
const GIZMO_PLANE_KILL = new Set(['XYZE']);
/** 从 TransformControls 的 helper 上摘除被砍手柄（游离对象不渲染、拾取随之失效） */
const stripGizmoPlaneHandles = (helper: THREE.Object3D): void => {
  const doomed: THREE.Object3D[] = [];
  helper.traverse((o) => { if (GIZMO_PLANE_KILL.has(o.name)) doomed.push(o); });
  doomed.forEach((o) => o.parent?.remove(o));
};
/** 展签锚点只要「中心点自由平移」：摘掉三根轴箭头 + 三块平面手柄（gizmo 与 picker 两棵树一起摘）。
 *  ★ 不能用 showX/showY/showZ=false 实现——three r180 按名字**子串**判定（'XYZ' 也含 'X'），
 *    三个开关一关会把中心点连同它的不可见拾取体一起隐藏：手柄既看不见也抓不住，锚点根本拖不动。
 *    见 node_modules/three/examples/jsm/controls/TransformControls.js:1782 与 :1005 的 visible 过滤。 */
const GIZMO_AXIS_HANDLE_KILL = new Set(['X', 'Y', 'Z', 'XY', 'XZ', 'YZ']);
const stripGizmoAxisHandles = (helper: THREE.Object3D): void => {
  const doomed: THREE.Object3D[] = [];
  helper.traverse((o) => { if (GIZMO_AXIS_HANDLE_KILL.has(o.name)) doomed.push(o); });
  doomed.forEach((o) => o.parent?.remove(o));
};
import { Base3DViewer, type Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { SmartCenteringEngine } from '@/components/3d';
import type { SplatMesh } from '@sparkjsdev/spark';
import { isGaussianObject } from '@/components/3d/engines/ModelLoader';
import { useComposer } from '../store';
import { useSceneInstances, useViewerHostReady, type ModelMetrics } from '../hooks/useSceneInstances';
import { useInstanceMotion } from '../hooks/useInstanceMotion';
import { usePanelSurfaces } from '../hooks/usePanelSurfaces';
import { useSceneOverlay } from '../hooks/useSceneOverlay';
import { MAX_SCENE_CARDS, cardWorldAnchor, cardsOf, createCardId, worldToInstanceAnchor, type SceneCard } from '../types';
import { getCardSubTool } from './toolbar/toolRegistry';
import { OverlayLayer } from '@/overlay/OverlayLayer';
import { resolvePanelRenderMode } from '@/overlay/buildOverlaySpecs';
import { pxPerMeter } from '@/overlay/project';
import { useNoteSigns } from '../hooks/useNoteSigns';
import { isStreamInstance } from '../format';
import { pickDropTarget, isUsableBox, type DropCandidate } from '../dropTargeting';
import { readInstanceTransform as readInstanceTransformCore, applyInstanceTransform, compensatePivot, reRootPivot, composeModelTransforms , proportionalPanelSize } from '../transformMath';
import { TARGET_DISPLAY_HEIGHT_M, MAX_SCENE_PANELS, createPanelId, panelWorldAnchor, panelPlacementFromHit, normalizePanelYaw, panelYawOfNormal, type PanelPlacement, type ScenePanel } from '../types';
import { fitPlaneNormal, ransacPlaneNormal, nearestBoxFaceNormal, faceToward, type Pt3 } from '../splatNormals';
import { ROOM_SELECTION_ID } from '../types';
import { cameraPoseFromModel, orbitBoundOf } from '../types';
import { groundSnapY } from '../types';
import type { InstanceTransform } from '../types';
import type { Vec3 } from '../types';
import { buildCruiseSampler, buildCruiseTubeGeometry, effectiveCruiseSpeed, validCruiseWaypoints } from '../../../../utils/cruisePath';
import { tf } from '@/i18n/dict';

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
import {
  FLY_SPEED,
  LOOK_SPEED,
  flyMoveVector,
  flyLook,
  flyInitAngles,
  flyBasisOf,
  flySpeedOf,
  flyWheelDolly,
  type FlyKeyState,
} from './flyControls';
import { createRoomOccluder, removeRoomOccluder } from '@/showroom/roomOccluder';

/**
 * ★ 相机手感基准（2026-10-28 改判：对齐 SuperSplat 官方 orbit 口径，档位倍率见灵敏度 effect，
 *   慢 0.5× / 中 1× / 快 1.8×；入口在右栏「默认机位 · 视角速度」）。
 *   推导（three r180 OrbitControls 实测公式 vs 官方 controllers.ts/camera.ts）：
 *   · rotate：官方 controllers.ts `orbit()` azim/elev -= dx|dy × orbitSensitivity(0.3°/px)，
 *     **与窗口高度无关**；three 为 360° × dx/clientHeight × rotateSpeed ⇒ rotateSpeed 只能
 *     按画布高度换算（见应用处），写死常数会在非 1080p 窗口下偏快/偏慢。
 *   · zoom：官方每格 ≈ 距离 ×8%（setDistance 线性式，zoomSensitivity 0.4 × 0.002 × 100）；
 *     three 为 0.95^(zoomSpeed×|deltaY×0.01|) ⇒ 0.95^z = 0.92 → z ≈ 1.6。
 *   · pan：  官方 screenToWorld 1:1；three `_panLeft(2·dx·dist/h)` 同为 1:1 ⇒ 基准 1.0。
 *   旧基准 (0.55/0.7/0.8) 是「S3.27 降敏」拍的，旋转与缩放都只有官方一半 ⇒
 *   用户判「环绕完全不是官方效果」的量化来源。嫌快用慢档（0.45 ≈ 旧中档）。
 */
const CAM_SPEED_BASE = { pan: 1.0, zoom: 1.6 } as const;
/** 官方 `scene.config.controls.orbitSensitivity` 默认值（度/屏幕像素） */
const ORBIT_DEG_PER_PX = 0.3;

/** 面板组件 → 中文名（新建默认标题 / 画布世界坐标回显共用，避免各处各写一份三元） */
const PANEL_COMPONENT_LABEL: Record<ScenePanel['component'], string> = {
  kpi: '看板',
  line: '趋势',
  table: '表格',
  status: '状态',
  image: '海报',
  video: '视频屏',
  sign: '展签',
  web: '网页',
};

/**
 * ★ 2026-10-25 用户定稿（方案 B）：**编辑器内收起「飞行漫游」入口**（2026-11-06 复核回收）。
 *   原因：漫游是"只看不编辑"——一旦进入，单击改方位 / 双击拉近 / 拖拽编辑会被
 *   `if (flyModeRef.current) return` 全部静默拦下（本文件 4051/4420/4475），用户会误判为
 *   "点了完全没反应"；编辑器快捷键也在 3025 行被整体屏蔽。
 *   ★★ 2026-10-27 曾因「想要环绕/飞行切换」短暂改回 true，实测引入三项回归：
 *     ① 这对按钮是**自研**（three OrbitControls + flyControls.ts rAF），不是 SuperSplat /
 *        PlayCanvas 官方功能。官方三模式在 /showcase 的 viewer26 iframe 内
 *        （OrbitController/FlyController/WalkController），编辑器只是数值仿制，易误导；
 *     ② 飞行中编辑被静默吞掉，界面没有「编辑已暂停」提示；
 *     ③ 飞到近景后 editor 画质档 minAlpha=0.5/255（BV:1165「不做去噪式 alpha 裁剪」）
 *        放行全部离群薄高斯 ⇒ floater 被近景放大成半透明白/彩虹光斑，
 *        即用户反馈的「底模加载的模型怎么色调变了」。
 *   处置：入口与飞行 HUD 一律不渲染（底层 enterFly/exitFly/监听全部保留，供前台/预览复用）。
 *   需临时演示或做 A-B 对照时，URL 追加 `?fly=1` 显式开启（与 SC:58 scdiag 同款约定）。
 */
const FLY_ENABLED_IN_EDITOR =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('fly') === '1';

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
  cruiseProgressRef,
  cruiseStopRef,
  motionPreviewRef,
  pendingDropPoint,
  onPickPlacement,
  onClearPlacement,
  /** ★ 编辑器偏好（坐标系/吸附/显示开关/灵敏度…）；由页面层持有，画布据此驱动引擎 */
  editor,
  /** ★ 编辑器偏好变更回调（X 热键切坐标系等场景内快捷修改） */
  onEditorChange,
  /** ★ 选中航点 id：提升到页面层（工具栏「删除选中航点」需要它），画布内部点选/拖拽仍回写 */
  selectedWaypointId,
  onSelectedWaypointIdChange,
  /** ★ 选中数据面板 id（S3.4）：非空时挂 XYZ 平移 Gizmo（面板迁移），与实例 Gizmo 互斥 */
  selectedPanelId,
  /** ★ 选中卡片 id（编辑器选中反馈：卡面描边；展厅不传） */
  selectedCardId,
  /** ★ 外部海报（编辑器缓存的"上次画面"）+ 首帧就绪回调 */
  posterOverride,
  /** ★ 画布背景色（后台配色盘 → 用户选择） */
  viewportBg,
  viewportTransparent,
  onRoomReady,
  roomBoundsRef,
  snapCardRef,
  orbitPickMode,
  orbitFloorY,
  onOrbitFloorPick,
  onOrbitFinish,
  orbitDraft,
  /** ★ 数据面板点选回写（S2）：命中面板置 id、命中实例/空白清空——页面层持有，右栏检查器消费 */
  onSelectedPanelIdChange,
  onSelectedCardIdChange,
  renderCardActions,
  renderPanelActions,
  twoDMode,
  onCardEdit,
  onSignEdit,
  /** ★ 视角预设（顶/前/左/右）：SceneCanvas 注册 frameContentView 实现，工具栏「视角」段控件调用 */
  viewPresetRef,
  gotoCameraPoseRef,
  exitFlyRef,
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
  previewPathRef?: React.MutableRefObject<((speedScale?: number) => void) | null>;
  /** ★ 巡航播放进度（0~1；null=结束/被用户接管）：页面层用来自驱时间轴播放头 */
  cruiseProgressRef?: React.MutableRefObject<((u: number | null) => void) | null>;
  /** ★ 停止巡航（播放按钮再点一次）；由 SceneCanvas 注册 */
  cruiseStopRef?: React.MutableRefObject<(() => void) | null>;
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
  /** ★ 编辑器偏好变更回调（X 热键切坐标系等场景内快捷修改偏好用） */
  onEditorChange?: (patch: Partial<EditorPrefs>) => void;
  /** ★ 选中航点 id（受控，页面层持有） */
  selectedWaypointId: string | null;
  /** ★ 选中航点变化回调（画布内点选/拖拽回写） */
  onSelectedWaypointIdChange: (id: string | null) => void;
  /** ★ 数据面板点选回写（S2；可选：不接面板能力的宿主可不传） */
  onSelectedPanelIdChange?: (id: string | null) => void;
  /** 落卡片后选中回调（与面板同款） */
  onSelectedCardIdChange?: (id: string | null) => void;
  /** ★ 选中卡片的就地操作条（编辑器）：内容由页面渲染，本层负责贴到卡上方 */
  renderCardActions?: (id: string) => React.ReactNode;
  /** ★ 选中面板（展签/大屏）的就地操作条：本层按世界锚点投影定位（随相机跟随） */
  renderPanelActions?: (id: string) => React.ReactNode;
  /** ★ 2D 内容模式（编辑器）：模型保持 3D，可 DOM 化的面板改走 2D 浮层 */
  twoDMode?: boolean;
  /** ★ 双击卡片 → 就地编辑（编辑器传；展厅不传 = 只读） */
  onCardEdit?: (id: string, at: { x: number; y: number }) => void;
  /** ★ 双击展签贴片 → 就地编辑（仅 component='sign'；其余面板内容来自数据源/媒体） */
  onSignEdit?: (panelId: string, at: { x: number; y: number }) => void;
  /** ★ 选中数据面板 id（S3.4，可选）：非空即挂平移 Gizmo */
  selectedPanelId?: string | null;
  /** ★ 选中卡片 id（可选）：编辑态卡面描边；展厅不传 */
  selectedCardId?: string | null;
  /** ★ 编辑器自缓存海报（上次画面）；优先于模型缩略图，避免二次进入黑屏 */
  posterOverride?: string;
  /**
   * ★ 画布背景色（2026-11-10）：由后台配色盘 + 用户选择决定，只影响本机观感，
   *   不进场景文档、不随发布下发。缺省 = 历史默认 #111425（旧宿主行为零变化）。
   */
  viewportBg?: string;
  /** ★ 2026-11-10 透明画布（编辑器统一背景）：底色由宿主 CSS 渐变承接 */
  viewportTransparent?: boolean;
  /** ★ 底模首帧就绪（页面抓帧缓存） */
  onRoomReady?: () => void;
  /**
   * ★ 底模世界包围盒取用器（2026-11-09）：环绕范围面板要用"真实房间范围"，
   *   不能各自 new Box3().setFromObject（3DGS 没有 geometry.boundingBox，会得到空盒）。
   *   与拾取/贴地同一来源：roomGaussianBoundsRef → sceneBounds → 模型盒兜底。
   */
  roomBoundsRef?: React.MutableRefObject<(() => { center: [number, number, number]; size: [number, number, number]; minY: number } | null) | null>;
  /** ★ 卡片「一键贴墙」：SceneCanvas 注册 (cardId)=>是否成功；壳的操作条按钮调用 */
  snapCardRef?: React.MutableRefObject<((id: string) => boolean) | null>;
  /** ★ 环绕范围「描点划线」：开启后点画布地面即回传一个 XZ 点（壳负责拼多边形） */
  orbitPickMode?: boolean;
  orbitFloorY?: number;
  onOrbitFloorPick?: (xz: [number, number]) => void;
  /** 描点完成（双击地面 = 完成；少点一次按钮） */
  onOrbitFinish?: () => void;
  /** 未提交的多边形草稿（壳持有；画布只负责显示） */
  orbitDraft?: Array<[number, number]> | null;
  /** ★ 视角预设注册点：SceneCanvas 写入 frameContentView，工具栏「视角」段调用 */
  viewPresetRef?: React.MutableRefObject<((p: ViewPreset) => boolean) | null>;
  /** ★ 机位平滑跳转：由 SceneCanvas 注册，RoomPanel「回到机位」/ CanvasToolbar「回到默认机位」调用 */
  gotoCameraPoseRef?: React.MutableRefObject<
    ((pos: [number, number, number], target: [number, number, number]) => boolean) | null
  >;
  /** ★ 退出飞行：由 SceneCanvas 注册，供外部相机操作（如 CanvasToolbar「重置视角」）先交还相机控制权 */
  exitFlyRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const {
    doc, selectedId, selectedIds, lockedIds, hiddenIds, selectSource, selectSeq, select, toggleSelected, setSelection, clearSelection, silent, commit, undo, redo,
    canUndo, canRedo,
    duplicateInstance, removeInstance, removePanel,
  } = useComposer();
  // ★ 仅 DEV：渲染计数（操控探针据此证明"拖动期不再 10Hz 整树重渲染"）
  if (import.meta.env.DEV) {
    const w = window as unknown as { __scRenders?: number };
    w.__scRenders = (w.__scRenders ?? 0) + 1;
  }
  const internalRef = useRef<Base3DViewerRef>(null);
  const viewerRef = externalRef ?? internalRef;
  const stageRef = useRef<HTMLDivElement>(null);
  /** ★ 2026-11-26：面板拖拽预览节流策略用（2D 浮层要跟手 33ms；3D 贴片可用 150ms） */
  const twoDModeRef = useRef(false);
  twoDModeRef.current = twoDMode === true;
  const [ready, setReady] = useState(false);
  // ── Fly 模式（P2-3）：WASD 漫游 + 右键拖拽看向 ──
  //   ★ 复用引擎原生飞行模式（Base3DViewer.setCameraMode('fly')），但关闭引擎自带
  //     OrbitControls/FlyControls，改由本文件自管 WASD + 右键看向（规避画布焦点导致的 WASD 失灵、
  //     与 OrbitControls.update 每帧抢相机）。flyModeRef 供既有控制自愈/快捷键 early-return 读取。
  const [flyMode, setFlyMode] = useState(false);
  const flyModeRef = useRef(false);
  /** ★ 2026-10-25 引擎相机模式回写（稳定引用）：内联箭头会让 Base3DViewer 的相机模式 effect
   *  （deps 含 onCameraModeChange）随任意重渲染重跑——配合其幂等修复，双保险不清轨道目标 */
  const handleEngineCameraMode = useCallback((m: 'orbit' | 'fly' | 'walk') => setFlyMode(m === 'fly'), []);
  // ── Fly 模式（P2-3）运行时状态（命令式，不进 React 渲染路径）──
  const flyKeyRef = useRef<FlyKeyState>({ forward: false, back: false, left: false, right: false, up: false, down: false, boost: false, slow: false });
  const flyYawRef = useRef(0);
  const flyPitchRef = useRef(0);
  const flyRafRef = useRef<number | null>(null);
  const flyLastTRef = useRef(0);
  const flyLookingRef = useRef(false);
  const flyLastPointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  /** ★ 官方口径：滚轮 = 沿视线推进/后退（不是调速）。wheel 事件累加待消费的距离，
   *  由 flyStep 每帧取走并清零，保证与 WASD 同一条钳制/目标同步管线，不出现两套位置写入。 */
  const flyDollyRef = useRef(0);
  /** ★ 飞行时把 oc.target 钉在视线前方的距离（进入时取当时相机→target 距离，退化取 5m） */
  const flyTargetDistRef = useRef(5);
  /** ★ 飞行速度（进入飞行时按场景包围盒自适应；退化场景用默认 FLY_SPEED） */
  const flySpeedRef = useRef(FLY_SPEED);
  /** ★ 飞行速度的展示值：仅进入飞行时 setState（避免每帧重渲染），供 HUD 反馈当前速度 */
  const [flySpeedView, setFlySpeedView] = useState(FLY_SPEED);

  // 每帧驱动：由按键状态平移相机 + 由 yaw/pitch 写回朝向。
  // 引擎 fly 分支（Base3DViewer.animate）跳过 oc.update，故不与 OrbitControls 抢相机；
  // 引擎自带 FlyControls 已在进入时禁用，故不会双重驱动。
  const flyStep = useCallback(() => {
    const v = viewerRef.current;
    const cam = v?.getCamera() ?? null;
    // ★ 探针口（仅 DEV，且只有 e2e 探针装了 window.__flyDbg 才计数；不装 ⇒ 零开销）：
    //   「按了键镜头不动」的病因有三种长相（rAF 链死掉 / 拿不到相机 / 按键状态没进 flyMoveVector），
    //   只看相机末位置分不清，必须逐帧计数。见 tests/_controls_probe.mjs。
    const dbg = import.meta.env.DEV
      ? (window as unknown as { __flyDbg?: { ticks: number; noCam: number; path: number; keys: string; speed: number } }).__flyDbg
      : undefined;
    if (dbg) { dbg.ticks += 1; if (!cam) dbg.noCam += 1; }
    if (!cam) { flyRafRef.current = requestAnimationFrame(flyStep); return; }
    const now = performance.now();
    let dt = (now - flyLastTRef.current) / 1000;
    flyLastTRef.current = now;
    if (dt > 0.1) dt = 0.1; // 后台切回防大跳
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);
    // ★ 官方口径：WASD 走「压平到水平面」的基向量（低头看地面按 W 不会往地里钻）；
    //   滚轮推进则用完整 3D 视线（官方 camera.getZ() 不压平）。
    const basis = flyBasisOf(fwd);
    const move = flyMoveVector(basis, flyKeyRef.current, flySpeedRef.current, dt);
    if (dbg) {
      dbg.path += Math.hypot(move[0], move[1], move[2]);
      dbg.keys = JSON.stringify(flyKeyRef.current);
      dbg.speed = flySpeedRef.current;
    }
    const dolly = flyDollyRef.current;
    flyDollyRef.current = 0;
    cam.position.x += move[0] + fwd.x * dolly;
    cam.position.y += move[1] + fwd.y * dolly;
    cam.position.z += move[2] + fwd.z * dolly;
    // ★ 飞行边界：钳制在场景安全域内（复用落点安全域同一份 clampSceneAnchor 口径，
    //   退化场景走 ±SAFE_ANCHOR_FALLBACK_M 兜底），否则飞出去了就再也找不到场景
    const clamped = clampSceneAnchor(
      [cam.position.x, cam.position.y, cam.position.z],
      sceneBoundsRef.current,
    );
    cam.position.set(clamped[0], clamped[1], clamped[2]);
    const e = new THREE.Euler(flyPitchRef.current, flyYawRef.current, 0, 'YXZ');
    cam.quaternion.setFromEuler(e);
    // ★ P2-3 回审修复：飞行的朝向必须同步给 OrbitControls 的 target，否则
    //   ① 飞行中点「记录机位」→ saveCameraConfig 拿到「新位置 + 旧 target」，记录出的
    //      机位朝向与当时看到的画面不一致（发布后前台初始视角是歪的）；
    //   ② 退出飞行瞬间 oc.update() 会把相机拉去注视旧 target ⇒ 视角突跳。
    //   解法：每帧把 oc.target 钉在「相机位置 + 视线方向 × 进入时的注视距离」。
    const oc = v?.getOrbitControls?.();
    if (oc) {
      const look = new THREE.Vector3();
      cam.getWorldDirection(look);
      oc.target.copy(cam.position).addScaledVector(look, flyTargetDistRef.current);
    }
    cam.updateMatrixWorld();
    flyRafRef.current = requestAnimationFrame(flyStep);
  }, []);

  // 进入飞行：命令式切引擎 fly（跳过 oc.update），并关闭引擎自带 oc/fc，改自管 WASD + 右键看向
  const enterFly = useCallback(() => {
    if (flyModeRef.current) return;
    const v = viewerRef.current;
    if (!v) return;
    flyModeRef.current = true;
    setFlyMode(true);
    v.setCameraMode('fly');
    const oc = v.getOrbitControls?.();
    if (oc) oc.enabled = false;
    const fc = v.getFlyControls?.();
    if (fc) (fc as unknown as { enabled: boolean }).enabled = false; // 关引擎内置 WASD/拖拽看向，避免双重驱动
    const cam = v.getCamera();
    if (cam) {
      const a = flyInitAngles({ x: cam.quaternion.x, y: cam.quaternion.y, z: cam.quaternion.z, w: cam.quaternion.w });
      flyYawRef.current = a.yaw;
      flyPitchRef.current = a.pitch;
      // ★ 记录进入时的注视距离（飞行中 oc.target 钉在视线前方该距离处）
      if (oc) {
        const d = cam.position.distanceTo(oc.target);
        flyTargetDistRef.current = d > 1e-3 ? d : 5;
      }
    }
    // ★ 速度按场景尺度自适应（复用落点安全域同一份 sceneBoundsRef 真源）
    flySpeedRef.current = flySpeedOf(sceneBoundsRef.current);
    setFlySpeedView(flySpeedRef.current);
    v.setContinuousRender?.('fly-roam', true); // 按住引擎渲染循环
    flyLastTRef.current = performance.now();
    flyRafRef.current = requestAnimationFrame(flyStep);
  }, [flyStep]);

  // 退出飞行：回 orbit（setCameraMode 不重置 oc.target，视角不跳），恢复 oc，停止自管循环
  const exitFly = useCallback(() => {
    if (!flyModeRef.current) return;
    flyModeRef.current = false;
    setFlyMode(false);
    const v = viewerRef.current;
    if (v) {
      v.setCameraMode('orbit');
      const oc = v.getOrbitControls?.();
      if (oc) oc.enabled = true;
      // fc 由 setCameraMode('orbit') 自动置 false，无需手动
      v.setContinuousRender?.('fly-roam', false);
    }
    if (flyRafRef.current != null) { cancelAnimationFrame(flyRafRef.current); flyRafRef.current = null; }
    flyKeyRef.current = { forward: false, back: false, left: false, right: false, up: false, down: false, boost: false, slow: false };
    flyLookingRef.current = false;
    flyDollyRef.current = 0;
  }, []);

  /**
   * ★ 引擎控制器开关的**唯一口径**（实例 / 面板 / 标注三套 Gizmo 拖拽互斥共用）。
   *
   * 为什么必须带 `&& !flyModeRef.current`：编辑器自管飞行期间相机唯一的写入者是 flyStep，
   * 而 Gizmo 拖拽收尾（mouseUp）总会把 oc/fc 一起「恢复启用」。运行时取证（tests/_fly_writer_probe.mjs）：
   * 在飞行里左键拖一下（官方 fly 的看向手势正好会命中商品 Gizmo）⇒ 引擎 FlyControls 被放回 enabled
   * ⇒ 此后按 W 由引擎 animate 的 `fc.update(秒)` 一起推相机，与 flyStep 双重驱动，观感即
   * 「飞行一按就飘走/镜头失控」。恢复 orbit 时 exitFly 已先把 flyModeRef 置 false，不受影响。
   */
  const setEngineControlsEnabled = useCallback((viewer: Base3DViewerRef | null, enabled: boolean) => {
    const on = enabled && !flyModeRef.current;
    try {
      const oc = viewer?.getOrbitControls?.();
      if (oc) oc.enabled = on;
      const fc = viewer?.getFlyControls?.();
      if (fc) fc.enabled = on;
    } catch { /* ignore */ }
  }, []);

  /**
   * ★ 位移手势期间冻结高斯排序（与 setEngineControlsEnabled 同为「三套 Gizmo 共用口径」）。
   *   实测（tests/_drag_perf_probe.mjs 出画计量）：一次商品轴拖 1.58s 里只有 18 次真实出画
   *   =11.4Hz、最大画面空洞 573ms，全部开销在 800 万点的一次次重排（单次≈188ms + 同步读回）。
   *   冻结后拖拽期「每帧只画不排」，松手立刻补一次排序纠正终态。
   */
  const setEngineSortFrozen = useCallback((viewer: Base3DViewerRef | null, frozen: boolean) => {
    try { viewer?.setSortFrozen?.(frozen); } catch { /* ignore */ }
  }, []);

  // ── Fly 模式（P2-3）：WASD 键盘 + 左键拖拽看向（常驻监听，仅 flyMode 生效）──
  //   ★ 2026-10-28 对齐 SuperSplat 官方：看向从「右键拖拽」改为「左键拖拽」（官方
  //     controllers.ts fly 分支 pressedButton===0 → look），右键腾给「快速落点」，
  //     与环绕模式共用同一套右键语义；滚轮从「实时调速」改为「沿视线推进」（官方 wheel）。
  useEffect(() => {
    const setKey = (k: string, val: boolean): boolean => {
      switch (k) {
        case 'w': case 'arrowup': flyKeyRef.current.forward = val; return true;
        case 's': case 'arrowdown': flyKeyRef.current.back = val; return true;
        case 'a': case 'arrowleft': flyKeyRef.current.left = val; return true;
        case 'd': case 'arrowright': flyKeyRef.current.right = val; return true;
        case 'e': case ' ': case 'pageup': flyKeyRef.current.up = val; return true;
        case 'q': case 'c': case 'pagedown': flyKeyRef.current.down = val; return true;
        case 'shift': flyKeyRef.current.boost = val; return true;   // 官方 fastDown ×10
        case 'alt': flyKeyRef.current.slow = val; return true;      // 官方 slowDown ×0.1
        default: return false;
      }
    };
    const onFlyKeyDown = (e: KeyboardEvent) => {
      if (!flyModeRef.current) return;
      if (setKey(e.key.toLowerCase(), true)) e.preventDefault();
    };
    const onFlyKeyUp = (e: KeyboardEvent) => {
      if (!flyModeRef.current) return;
      if (setKey(e.key.toLowerCase(), false)) e.preventDefault();
    };
    const onFlyPointerDown = (e: PointerEvent) => {
      if (!flyModeRef.current || e.button !== 0) return;
      // 只在画布上起手：面板/工具条内的左键拖拽不该转动镜头
      if ((e.target as HTMLElement | null)?.tagName !== 'CANVAS') return;
      // Gizmo 手柄 / 航点拖拽已在各自 pointerdown 中接管本次左键 ⇒ 不再叠加看向
      if (wpDragRef.current || Date.now() - gizmoHitAtRef.current < 120) return;
      flyLookingRef.current = true;
      flyLastPointerRef.current = { x: e.clientX, y: e.clientY };
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      e.preventDefault();
    };
    const onFlyPointerMove = (e: PointerEvent) => {
      if (!flyModeRef.current || !flyLookingRef.current) return;
      const dx = e.clientX - flyLastPointerRef.current.x;
      const dy = e.clientY - flyLastPointerRef.current.y;
      flyLastPointerRef.current = { x: e.clientX, y: e.clientY };
      const r = flyLook(flyYawRef.current, flyPitchRef.current, dx, dy, LOOK_SPEED);
      flyYawRef.current = r.yaw;
      flyPitchRef.current = r.pitch;
    };
    const onFlyPointerUp = (e: PointerEvent) => {
      if (e.button === 0) flyLookingRef.current = false;
    };
    const onFlyContextMenu = (e: MouseEvent) => {
      if (flyModeRef.current) e.preventDefault();
    };
    /** ★ 滚轮 = 官方 fly 的「推/拉焦点」：沿视线平移整机（向上滚前进）。
     *   精细作业用官方修饰键：按住 Alt 滚 = ×0.1，按住 Shift 滚 = ×10。 */
    const onFlyWheel = (e: WheelEvent) => {
      if (!flyModeRef.current) return;
      e.preventDefault();
      flyDollyRef.current += flyWheelDolly(e.deltaY, flySpeedRef.current, e.shiftKey, e.altKey);
    };
    window.addEventListener('keydown', onFlyKeyDown);
    window.addEventListener('keyup', onFlyKeyUp);
    window.addEventListener('pointerdown', onFlyPointerDown);
    window.addEventListener('pointermove', onFlyPointerMove);
    window.addEventListener('pointerup', onFlyPointerUp);
    window.addEventListener('contextmenu', onFlyContextMenu);
    window.addEventListener('wheel', onFlyWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onFlyKeyDown);
      window.removeEventListener('keyup', onFlyKeyUp);
      window.removeEventListener('pointerdown', onFlyPointerDown);
      window.removeEventListener('pointermove', onFlyPointerMove);
      window.removeEventListener('pointerup', onFlyPointerUp);
      window.removeEventListener('contextmenu', onFlyContextMenu);
      window.removeEventListener('wheel', onFlyWheel);
    };
  }, []);
  /** ★ R3'（2026-10-17）：挂载点就绪信号——宿主（scene/spark）一旦就绪即可挂载商品，
   *   不再等底模 onLoadComplete，解商品串行阻塞。底模相关的 effect 仍用 `ready`。 */
  const hostReady = useViewerHostReady(viewerRef);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // ── TransformControls 状态 ──
  const tcRef = useRef<TransformControls | null>(null);
  /** Gizmo 可视化 helper（干净截图时需要临时隐藏） */
  const tcHelperRef = useRef<THREE.Object3D | null>(null);
  const tcAttachedRef = useRef<string | null>(null);
  const draggingRef = useRef(false);
  /** ★ 2026-11-26 实例/底模拖拽代次（同面板）：作废松手后迟到的过渡预览，防「松手弹回原位」 */
  const instDragGenRef = useRef(0);
  /**
   * ★ 2026-11-26 操控性能：实例/底模拖拽预览写库节流（150ms）。
   *   3D 对象是唯一真源，`isTransformOwner` 已在拖拽期挡掉 doc→对象回灌 ⇒ 不会回拽；
   *   HUD 读数 6.7Hz 刷新足够，换来拖拽期提交次数约 4 倍下降。
   */
  const instPreviewAtRef = useRef(0);
  /** 拖拽起点文档快照：拖拽中逐帧 silent() 改写 live doc，松手 commit 必须拿这个快照入撤销栈，
   *  否则 past==新态，Ctrl+Z 等于没撤（取证 tests/_gizmo_undo_probe.mjs） */
  const dragBaselineRef = useRef<typeof doc | null>(null);
  const panelDragBaselineRef = useRef<typeof doc | null>(null);
  const noteDragBaselineRef = useRef<typeof doc | null>(null);
  /** 最近一次命中 Gizmo 手柄的时间戳（画布 click 的点选豁免；时间戳天然自愈不会卡死） */
  const gizmoHitAtRef = useRef(0);
  /** 画布本轮按下点：handleStageClick 用它判「拖过一段距离 ≠ 点击」（见该函数位移守卫） */
  const stagePointerDownRef = useRef<{ x: number; y: number } | null>(null);
  /** 框选：Shift+空白处拖拽的屏幕矩形（client 坐标）；null=未在框选 */
  const [boxSel, setBoxSel] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const boxSelRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const boxSelPrevEnabledRef = useRef<boolean>(true);
  /**
   * ★ P2-4 本体直拖（社区共识清单里唯一空缺项，Blender 式 Alt+拖拽）。
   *
   * 触发：**Alt + 按住商品本体拖动** → 沿「过实例、法线朝相机」的平面直接移动该实例。
   * 刻意用 Alt 修饰的原因：**普通左键拖拽仍保持「旋转视角」不变**（零现有行为破坏），
   * 而 Blender / SuperSplat 同样是 Alt+拖 = 本体移动，属于社区通行手感。
   *
   * 位移阈值 4px：小于它算「点击选中」，不启动拖拽 —— 避免与点选/OrbitControls 抢输入。
   * 读写链路完全复用 Gizmo 那套（wrapper 纯摆放 ⇒ 拖拽回读无需基准逆变换）。
   */
  const bodyDragRef = useRef<{
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    plane: THREE.Plane;
    startHit: THREE.Vector3;
    obj: THREE.Object3D;
    /** 按下瞬间 obj 的父级局部位置（拖动时以此为基准，避免逐帧累加漂移） */
    startLocal: THREE.Vector3;
    /** ★ 2026-11-27 整组拖拽：多选时同组对象一起按同一世界位移移动 */
    group: Array<{ id: string; obj: THREE.Object3D; startWorld: THREE.Vector3; startLocal: THREE.Vector3 }>;
    moved: boolean;
    /** ★ Shift+Alt = 沿地面(XZ) 拖拽；纯 Alt = 沿屏幕平面拖拽（Blender 式） */
    ground: boolean;
    /** 已排队的合帧写入（rAF id，0=无）与其时间基准；见 handleStagePointerMove 的 silent 合帧 */
    writeRaf: number;
    lastWriteAt: number;
    /** 按下瞬间的文档＝撤销起点（拖拽中 silent 改写 live doc，松手不能拿当前态入栈） */
    baseDoc: typeof doc;
  } | null>(null);
  /** ★ 本体直拖结束时刻：用于吞掉浏览器补发的 click（否则拖完会又触发一次「选中」） */
  const bodyDragEndAtRef = useRef(0);
  /** 多选集快照（Alt 拖拽在捕获监听里读，避免闭包陈旧） */
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  /** 锁定集快照（Alt 拖拽/Gizmo 挂载读） */
  const lockedIdsRef = useRef(lockedIds);
  lockedIdsRef.current = lockedIds;
  /** 隐藏集快照（框选投影读） */
  const hiddenIdsRef = useRef(hiddenIds);
  hiddenIdsRef.current = hiddenIds;
  /** 本次按下后 Gizmo 是否真实移动过（objectChange 触发过）——区分「点击」与「拖拽」，防 commit 污染 undo 栈 */
  const movedRef = useRef(false);
  /** ★ 2026-11-27 群组 Gizmo（质心代理）：Tt 挂代理，增量矩阵套到所有选中实例 */
  const groupTcRef = useRef<TransformControls | null>(null);
  const groupProxyRef = useRef<THREE.Group | null>(null);
  const groupTcHelperRef = useRef<THREE.Object3D | null>(null);
  const groupDraggingRef = useRef(false);
  const groupMovedRef = useRef(false);
  const groupBaselineRef = useRef<typeof doc | null>(null);
  const groupStartRef = useRef<{ invStart: THREE.Matrix4; members: Array<{ id: string; obj: THREE.Object3D; world: THREE.Matrix4 }> } | null>(null);
  const groupMemberIdsRef = useRef<Set<string>>(new Set());
  /**
   * ★ 变换归属（任务#5 配套，2026-10-29）：某对象正被手拖时，doc→对象的回写必须给它让位。
   *
   *   为什么需要：拖拽预览写 doc（silent）之后，`useSceneInstances` 的变换同步 effect 与
   *   底模 wrapper 同步 effect 都会把 doc 里的值**再写回对象**。紧急写库时两者只差一帧，
   *   看起来无害；一旦预览写改成可打断过渡（或被输入压力延后），回写拿到的是更旧的值 ⇒
   *   把已经拖到更前面的物体拽回去 = 用户看到的"回跳/一顿一顿"。
   *   拖拽期对象就是唯一真源，回写只有松手后（归属清空）才需要。
   */
  const isTransformOwner = useCallback(
    (instanceId: string): boolean =>
      (draggingRef.current && tcAttachedRef.current === instanceId)
      || bodyDragRef.current?.id === instanceId
      || (groupDraggingRef.current && groupMemberIdsRef.current.has(instanceId)),
    [],
  );
  /** 变换模式镜像（TC 事件注册在空依赖 effect 中，直接读 prop 会拿到过期值） */
  const transformModeRef = useRef<TransformMode>('translate');
  transformModeRef.current = transformMode ?? 'translate';
  /** ★ 镜像当前 tool（capture 监听只注册一次，避免每次 tool 变化重绑；读最新值用 ref） */
  const toolRef = useRef(tool);
  toolRef.current = tool;
  /** ★ Alt 直拖 HUD 角标（屏幕平面 / 沿地面 提示），由 capture 监听与拖拽收尾控制显隐 */
  const dragBadgeRef = useRef<HTMLDivElement | null>(null);
  /** 文档镜像（拖拽回调里读最新实例变换，用于"未拖字段保持原值"） */
  const docRef = useRef(doc);
  docRef.current = doc;

  /** ★ DEV 桥（2026-11-13）：撤销栈状态/直接调用，供探针判定"按键没到"还是"栈里没记录" */
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __spHistory?: unknown };
    w.__spHistory = { canUndo, canRedo, undo, redo };
  }, [canUndo, canRedo, undo, redo]);

  /**
   * 底模世界跨度（米）：引线「随模型大小自动放大」的口径。
   * ★ 必须跟**其它功能同一真源**：`roomBoundsRef` 在模型刚就绪的 ~1s 内先给"精确盒"，
   *   之后稳定在"稳健分位盒"（剔飞点）。实测同一场景 16.71m → 5.17m。
   *   早先取最大值 ⇒ 引线按 16.71 放大 2.09×，比真实房间粗一倍。
   *   现在轮询取**最新稳态值**（加载完成后不再跳变，探针 `_bounds_stability_probe` 可核）。
   */
  const [roomSpanM, setRoomSpanM] = useState(0);
  useEffect(() => {
    setRoomSpanM(0);
    if (!ready) return;
    let n = 0, t = 0;
    /** 取值分布（保留 0.1m 精度）：getter 偶发回落到"精确盒"（含飞点，偏大）——
     *  取**出现次数最多的值**（众数）= 稳态真源，既不会被一次落后读数带偏，也不会被溢出值放大。 */
    const seen = new Map<number, number>();
    const tick = () => {
      const b = roomBoundsRef?.current?.();
      const span = b ? Math.max(b.size[0], b.size[1], b.size[2]) : 0;
      if (span > 0) {
        const k = Math.round(span * 10) / 10;
        seen.set(k, (seen.get(k) ?? 0) + 1);
        let bestK = 0, bestN = -1;
        for (const [k2, c] of seen) if (c > bestN) { bestK = k2; bestN = c; }
        setRoomSpanM(bestK);
      }
      if (++n >= 12) return;
      t = window.setTimeout(tick, 500);
    };
    tick();
    return () => { window.clearTimeout(t); };
  }, [ready, doc.room?.model?.url, roomBoundsRef]);

  /** ★ 引线样式：作者可调（data.overlay.leader），auto 时按场景尺寸放大（大场景 1.4px 看不见） */
  const leaderStyle = useMemo(() => {
    const cfg = (doc.data?.overlay as { leader?: { width?: number; dash?: number; gap?: number; auto?: boolean } } | undefined)?.leader ?? {};
    const scale = cfg.auto === false ? 1 : Math.max(1, Math.min(4, (roomSpanM || 8) / 8));
    const cl = (v: unknown, dflt: number, lo: number, hi: number) =>
      Math.max(lo, Math.min(hi, typeof v === 'number' && Number.isFinite(v) ? v : dflt));
    return { width: cl(cfg.width, 1.4, 0.6, 6) * scale, dash: cl(cfg.dash, 5, 1, 24) * scale, gap: cl(cfg.gap, 4, 1, 24) * scale };
  }, [doc.data?.overlay, roomSpanM]);

  /* ── 选中面板的就地操作条定位（2026-11-13）：世界锚点 → 屏幕，相机/拖拽变化时跟随 ── */
  /**
   * ★ 2026-11-26 操控性能：跟随循环**直接写 DOM**，不再每帧 setState。
   *   旧实现环绕/拖拽时投影键每帧都变 → 每帧一次整编辑器重渲染（选中面板时"越转越卡"的来源）。
   *   纪律与 overlay/kernel 一致：位置/角度/显隐只走 style，React 只负责节点存在与内容。
   */
  const panelActionsElRef = useRef<HTMLDivElement | null>(null);
  /** 2D 内容模式：可 DOM 化的面板本身有浮层节点 ⇒ 操作条贴在节点上，不再走世界锚点投影 */
  const panelActionsInNode = useMemo(() => {
    if (!twoDMode || !selectedPanelId) return false;
    const pn = (doc.panels ?? []).find((x) => x.id === selectedPanelId);
    return !!pn && resolvePanelRenderMode(pn.component, 'overlay', pn.renderMode) === 'overlay';
  }, [twoDMode, selectedPanelId, doc.panels]);
  const panelActionsMounted = !!renderPanelActions && !!selectedPanelId && !panelActionsInNode;
  useEffect(() => {
    if (!panelActionsMounted) return;
    let raf = 0;
    let lastKey = '';
    /** ★ 容器矩形缓存：跟随循环每帧读 getBoundingClientRect 会反复触发布局计算；只在尺寸变化时失效 */
    let rectCache: DOMRect | null = null;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && stageRef.current) {
      ro = new ResizeObserver(() => { rectCache = null; });
      ro.observe(stageRef.current);
    }
    const tick = () => {
      const el = stageRef.current;
      const node = panelActionsElRef.current;
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      const pn = (docRef.current.panels ?? []).find((x) => x.id === selectedPanelId);
      if (!el || !node || !cam || !pn || panelDraggingRef.current) {
        if (lastKey !== '' && node) { node.style.display = 'none'; lastKey = ''; }
      } else {
        const w = panelWorldAnchor(pn, docRef.current.instances);
        // ★ 贴到面板**上沿**（不是中心）：实例缩放同样作用到高度
        const inst = pn.instanceId ? docRef.current.instances.find((i) => i.instanceId === pn.instanceId) : null;
        const sc = inst?.transform?.scale ?? 1;
        const yaw = ((pn.rotationY ?? 0) * Math.PI) / 180;
        // 上沿的右方向（绕 Y）：与 panelNormalOfYaw 的正面法向 [sin,0,cos] 垂直
        const rx = Math.cos(yaw);
        const rz = -Math.sin(yaw);
        const halfW = (pn.size?.w ?? 0.66) / 2;
        const halfH = ((pn.size?.h ?? 0.3) / 2) * sc;
        const r = rectCache ?? (rectCache = el.getBoundingClientRect());
        // ★ 2026-11-26：投**左右两个角**而非中心点 —— 面板是竖在空间里的，
        //   上沿在屏幕上通常有斜率；只投中心再横着放条，面板一斜就"分离"（用户实测）。
        const project = (x: number, y: number, z: number) => {
          const v = new THREE.Vector3(x, y, z).project(cam);
          return { x: (v.x * 0.5 + 0.5) * r.width, y: (-v.y * 0.5 + 0.5) * r.height, z: v.z };
        };
        const tl = project(w[0] - rx * halfW, w[1] + halfH, w[2] - rz * halfW);
        const tr = project(w[0] + rx * halfW, w[1] + halfH, w[2] + rz * halfW);
        const x = (tl.x + tr.x) / 2;
        const y = (tl.y + tr.y) / 2;
        let rot = (Math.atan2(tr.y - tl.y, tr.x - tl.x) * 180) / Math.PI;
        if (rot > 90) rot -= 180;
        else if (rot < -90) rot += 180;
        const off = tl.z > 1 || tr.z > 1 || x < 0 || x > r.width || y < 0 || y > r.height;
        // ★ 2026-11-22 贴合根修：操作条底边钉在面板上沿（translate(-50%,-100%)）。
        //   面板顶边一旦投到 stage 上方、操作条会被 overflow:hidden 裁掉，就翻到顶边**下方**。
        const H = 28, M = 8;
        const flip = y < H + M;
        // 内容为空（如切到非 select 工具）时不显示空壳
        const hasKids = node.childElementCount > 0;
        const key = off ? 'off' : `${Math.round(x)},${Math.round(y)},${Math.round(rot)},${flip ? 1 : 0},${hasKids ? 1 : 0}`;
        if (key !== lastKey) {
          lastKey = key;
          if (off || !hasKids) {
            node.style.display = 'none';
          } else {
            node.style.display = '';
            node.style.left = `${x}px`;
            node.style.top = `${flip ? Math.max(M, y) : y}px`;
            node.style.setProperty('--sp-pa-rot', `${rot}deg`);
            node.dataset.flip = flip ? '1' : '0';
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); ro?.disconnect(); };
  }, [selectedPanelId, panelActionsMounted]);

  /* ── 卡片拖动（2026-11-13）：屏幕位移 → 世界锚点（挂实例折回局部）；拖动中静默、松手一次入栈 ── */
  /** ★ 拖拽中的卡片 id（ref 而非 state：setState 会触发 6694 行组件整树重渲染，拖拽起手长帧来源） */
  const cardDraggingIdRef = useRef<string | null>(null);
  const cardDragRef = useRef<null | {
    id: string; pointerId: number; startX: number; startY: number;
    startWorld: Vec3; moved: boolean; baseline: typeof doc; kind: 'card' | 'panel';
    /** ★ 2026-11-26 按下瞬间卡片中心相对锚点的世界偏移（松手不变量：中心=锚点+偏移） */
    startOffsetWorld?: Vec3;
    /** 按下瞬间卡片中心的世界坐标（= startWorld + startOffsetWorld） */
    startCenterWorld?: Vec3;
    /** 按下瞬间的实例快照（自动适配 scale 可能在拖拽中途变化；换算必须与起点同一份） */
    instSnapshot?: (typeof doc)['instances'][number];
    /** 最近一次指针屏幕坐标（松手时按指针下方真实表面吸附） */
    lastClient?: { x: number; y: number };
    /** 本次拖动是否用了 Shift（=只改高度）⇒ 不许表面吸附，否则 X/Z 会被改写 */
    shiftOnly?: boolean;
  }>(null);
  /**
   * ★ 2026-11-26 操控性能：拖动/改尺寸的坐标 HUD 直接写 DOM（ref），
   *   不再每 10Hz setState —— 旧写法每秒 10 次整编辑器重渲染，和 GPU 抢主线程。
   */
  const dragHudRef = useRef<HTMLDivElement | null>(null);
  const dragHudValRef = useRef<HTMLSpanElement | null>(null);
  /** ★ 瞬态拖拽偏移（屏幕 px）：只移动 DOM，不写文档/不触发 React —— 60fps 跟手的关键 */
  const cardDragOffsetRef = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const cardDragLastWorldRef = useRef<Vec3 | null>(null);
  const cardHudAtRef = useRef(0);
  /**
   * 松手吸附用的表面拾取（悬空引用：这两个 useCallback 声明在本文件更靠后，
   * 直接调用会触发 use-before-declaration；声明后即时回填，指针抬起时必然已就绪）
   */
  const surfacePickRef = useRef<null | {
    inst: (instanceId: string, x: number, y: number) => [number, number, number] | null;
    /** 只认真实表面（底模深度 / 高斯点云），点天空返回 null —— 与「落点」同一把尺子 */
    scene: (x: number, y: number) => Vec3 | null;
  }>(null);
  /** window 级监听清理（★ 不用节点 pointer capture：卡本身在动，指针会滑出节点 → 事件漏给画布转镜头） */
  const cardDragListenersRef = useRef<null | (() => void)>(null);

  /** 世界点 → 舞台内像素（锚点换位时用它把卡片的屏幕位置补回来） */
  const projectWorldToStage = useCallback((w: Vec3): [number, number] | null => {
    const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
    // ★ 必须与 OverlayKernel 同一个容器（.ov）：卡片坐标是按它算的，用 stage 会差几像素/比例
    const el = (stageRef.current?.querySelector('.ov') as HTMLElement | null) ?? stageRef.current;
    if (!cam || !el) return null;
    const v = new THREE.Vector3(w[0], w[1], w[2]).project(cam);
    const r = el.getBoundingClientRect();
    return [(v.x * 0.5 + 0.5) * r.width, (-v.y * 0.5 + 0.5) * r.height];
  }, [viewerRef]);

  /** 世界点 → 视线深度（米，沿相机前向分量）。像素↔米换算必须用它（与渲染端 projectPoint.viewDepth 同口径），
   *  欧氏距离会让偏离画面中心的点 ppm 偏小 ⇒ 拖拽/贴墙松手漂移。 */
  const viewDepthOf = useCallback((w: Vec3): number => {
    const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
    if (!cam) return 0;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    return (w[0] - cam.position.x) * fwd.x + (w[1] - cam.position.y) * fwd.y + (w[2] - cam.position.z) * fwd.z;
  }, [viewerRef]);

  /** 屏幕米偏移（右 / 下）→ 世界向量（当前相机基） */
  const screenMetersToWorld = useCallback((dxM: number, dyM: number): Vec3 => {
    const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
    if (!cam) return [0, 0, 0];
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const v = right.multiplyScalar(dxM).add(up.multiplyScalar(-dyM));
    return [v.x, v.y, v.z];
  }, [viewerRef]);

  /**
   * 卡片相对锚点的世界偏移（新卡走 offsetWorld；老卡 offsetPx 是屏幕米，按当前相机基折算一次）。
   * 拖动/贴墙都以「卡片中心=锚点+本向量」为不变量，松手不再回弹，也不随镜头绕圆点摆。
   */
  const cardOffsetWorldOf = useCallback((card: SceneCard): Vec3 => {
    if (card.offsetWorld) return [card.offsetWorld[0], card.offsetWorld[1], card.offsetWorld[2]];
    const off = card.offsetPx;
    if (!off || (!off[0] && !off[1])) return [0, 0, 0];
    const el = (stageRef.current?.querySelector('.ov') as HTMLElement | null) ?? stageRef.current;
    const ppm = pxPerMeter((viewerRef.current?.getCamera?.() as THREE.PerspectiveCamera | null)?.fov ?? 60, el?.clientHeight ?? 0, viewDepthOf(cardWorldAnchor(card, docRef.current.instances)));
    if (!(ppm > 0)) return [0, 0, 0];
    return screenMetersToWorld(off[0] / ppm, off[1] / ppm);
  }, [viewerRef, viewDepthOf, screenMetersToWorld]);

  const cardDragCoreMove = useCallback((id: string, clientX: number, clientY: number, shiftKey: boolean) => {
    const drag = cardDragRef.current;
    if (!drag || drag.id !== id) return;
    const dx = clientX - drag.startX;
    const dy = clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;   // 3px 内算点击（双击编辑不受影响）
    if (!drag.moved) {
      drag.moved = true;
      // ★ 拖拽标记走 ref + DOM 直设（不 setState，避免整树重渲染拖出起手长帧）
      cardDraggingIdRef.current = id;
      document.querySelector(`[data-ov-id="${id}"]`)?.setAttribute('data-dragging', '1');
    }
    const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
    const h = stageRef.current?.clientHeight ?? 0;
    if (!cam || (cam as unknown as { isOrthographicCamera?: boolean }).isOrthographicCamera || h <= 0) return;
    // ★ 用**视深**（沿视线方向的 z）而不是欧氏距离：点偏离画面中心时欧氏距离更大，
    //   世界位移会被放大 → 长距离拖动时卡片越拖越超前于手指（实测 700px 漂 ~46px）
    const toP = new THREE.Vector3(drag.startWorld[0], drag.startWorld[1], drag.startWorld[2]).sub(cam.position);
    const viewDepth = Math.max(0.05, toP.dot(cam.getWorldDirection(new THREE.Vector3())));
    const wPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) * viewDepth) / h;
    const world = new THREE.Vector3(drag.startWorld[0], drag.startWorld[1], drag.startWorld[2]);
    if (shiftKey) {
      world.y -= dy * wPerPx;   // Shift = 只改高度
    } else {
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
      world.addScaledVector(right, dx * wPerPx).addScaledVector(up, -dy * wPerPx);
    }
    drag.lastClient = { x: clientX, y: clientY };
    drag.shiftOnly = shiftKey;
    cardDragLastWorldRef.current = [world.x, world.y, world.z];
    // ★ 只动 DOM：内核每帧读这个偏移 → 拖动跟手 60fps，文档等松手才写一次
    cardDragOffsetRef.current = { id, dx, dy };
    // HUD 降频到 ~10Hz（直接写 DOM：逐帧 setState 会让整个 SceneCanvas 每帧重渲染）
    const nowHud = performance.now();
    if (nowHud - (cardHudAtRef.current || 0) > 100) {
      cardHudAtRef.current = nowHud;
      const hud = dragHudRef.current;
      if (hud) {
        if (hud.style.display === 'none') hud.style.display = '';
        if (dragHudValRef.current) {
          dragHudValRef.current.textContent = `X ${world.x.toFixed(2)}  Y ${world.y.toFixed(2)}  Z ${world.z.toFixed(2)}`;
        }
      }
    }
    // ★ 2026-11-26 操控性能：卡片是 DOM 浮层，拖动只改内核的屏幕偏移，**3D 场景没有任何变化**
    //   ⇒ 这里绝不能 requestRender。旧实现每帧置脏 → Spark 走排序链读回深度
    //   （CPU profile：getBufferSubData 66~207ms + texSubImage2D），拖动期主线程被 GPU 回读吃掉。
  }, [viewerRef]);

  /**
   * ★ 2026-11-26 操控性能：松手后的「圆点吸表面」改为空闲执行。
   *   点云射线拾取实测 19~36ms（大场景更贵），压在松手那一帧 = 一记可见长任务。
   *   这里只改圆点/偏移（卡片中心 = 锚点+偏移 的不变量不变），silent 更新不进撤销栈
   *   （本次拖拽的 undo 基线已经覆盖"移动+吸附"两件事）。
   *   安全阀：只有锚点/偏移仍等于松手时写入的值才吸附 —— 之后的任何编辑都优先。
   */
  const cardSnapAfterDrop = useCallback((
    id: string,
    inst: (typeof doc)['instances'][number] | null,
    job: { lc: { x: number; y: number }; centerTarget: Vec3; committedAnchor: Vec3; committedOffset: Vec3 },
  ) => {
    const same3 = (a: unknown, b: Vec3): boolean => Array.isArray(a) && a.length >= 3
      && Math.abs(Number(a[0]) - b[0]) < 1e-6 && Math.abs(Number(a[1]) - b[1]) < 1e-6 && Math.abs(Number(a[2]) - b[2]) < 1e-6;
    /** ★ 仅 DEV：探针据此判定「空闲吸附」停在哪一步（no-hit / 守卫拦截 / 已应用） */
    const dbg = (stage: string, extra?: unknown) => {
      if (import.meta.env.DEV) (window as unknown as { __cardSnapDbg?: unknown }).__cardSnapDbg = { stage, ...(extra ? { extra } : {}) };
    };
    dbg('scheduled', { lc: job.lc });
    const run = () => {
      dbg('enter');
      if (cardDragRef.current) { dbg('skip-dragging'); return; }   // 已开始下一次拖拽：不抢
      const d = docRef.current;
      const cur = cardsOf(d.data).find((c) => c.id === id);
      if (!cur) { dbg('skip-no-card'); return; }
      if (!same3(cur.anchor, job.committedAnchor)) { dbg('skip-anchor-changed'); return; }
      if (!same3(cur.offsetWorld, job.committedOffset)) { dbg('skip-offset-changed'); return; }
      const pickers = surfacePickRef.current;
      if (!pickers) { dbg('skip-no-pickers'); return; }
      let hitWorld: Vec3 | null = null;
      if (inst) hitWorld = pickers.inst(inst.instanceId, job.lc.x, job.lc.y);
      else if (d.room?.model) hitWorld = pickers.scene(job.lc.x, job.lc.y);
      if (hitWorld) {
        // ★ 与松手路径同一条守卫：命中点离卡片中心太远 = 远处点云误命中，不吸
        const dHit = Math.hypot(hitWorld[0] - job.centerTarget[0], hitWorld[1] - job.centerTarget[1], hitWorld[2] - job.centerTarget[2]);
        if (dHit > 8) { dbg('skip-far-hit', { dHit, hitWorld }); hitWorld = null; }
      }
      if (!hitWorld) { dbg('no-hit'); return; }
      dbg('apply', { hitWorld });
      const newAnchor: Vec3 = inst ? worldToInstanceAnchor(hitWorld, inst) : hitWorld;
      const off: Vec3 = [
        Math.max(-40, Math.min(40, job.centerTarget[0] - newAnchor[0])),
        Math.max(-40, Math.min(40, job.centerTarget[1] - newAnchor[1])),
        Math.max(-40, Math.min(40, job.centerTarget[2] - newAnchor[2])),
      ];
      silent((dd) => ({
        ...dd,
        data: {
          ...dd.data,
          cards: cardsOf(dd.data).map((c) => (c.id === id ? { ...c, anchor: newAnchor, offsetWorld: off, offsetPx: [0, 0] as [number, number] } : c)),
        },
      }));
    };
    // ★ rIC + setTimeout 双通道：后台标签页里 rIC 可能被无限期节流（吸附会丢），
    //   400ms 兜底保证终态一定落地；once 幂等。
    let done = false;
    const once = () => { if (done) return; done = true; run(); };
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(once, { timeout: 300 });
    window.setTimeout(once, 400);
  }, [silent, worldToInstanceAnchor]);

  const cardDragFinish = useCallback((id: string) => {
    const drag = cardDragRef.current;
    if (!drag || drag.id !== id) return;
    cardDragRef.current = null;
    const draggingWas = cardDraggingIdRef.current;
    cardDraggingIdRef.current = null;
    if (draggingWas) document.querySelector(`[data-ov-id="${draggingWas}"]`)?.removeAttribute('data-dragging');
    if (dragHudRef.current) dragHudRef.current.style.display = 'none';
    cardDragOffsetRef.current = null;
    if (cardDragListenersRef.current) { cardDragListenersRef.current(); cardDragListenersRef.current = null; }
    // ★ 松手才写文桳一次：位置换算 → 一次 commit（一步撤销）
    const p = cardDragLastWorldRef.current;
    cardDragLastWorldRef.current = null;
    if (drag.moved && p) {
      const d = docRef.current;
      const inst = drag.instSnapshot ?? (drag.kind === 'card'
        ? (() => { const c = cardsOf(d.data).find((x) => x.id === id); return c?.instanceId ? d.instances.find((i) => i.instanceId === c.instanceId) : null; })()
        : (() => { const pn = (d.panels ?? []).find((x) => x.id === id); return pn?.instanceId ? d.instances.find((i) => i.instanceId === pn.instanceId) : null; })());
      // ★ 2026-11-13 用户：圆点必须"贴墙在模型上"——
      //   指针下方有真实表面 → 圆点落到该表面；**没有 → 圆点原地不动**（绝不悬空）。
      // ★ 2026-11-26：拾取挪到松手之后（cardSnapAfterDrop），松手帧只做记账。
      let anchor: Vec3 = inst ? worldToInstanceAnchor(p, inst) : p;
      let nextOffsetWorld: Vec3 | null = null;
      let deferred: { lc: { x: number; y: number }; centerTarget: Vec3; committedAnchor: Vec3; committedOffset: Vec3 } | null = null;
      const lc = drag.lastClient;
      if (drag.kind === 'card' && !drag.shiftOnly && lc) {
        const cur = cardsOf(d.data).find((c) => c.id === id);
        if (cur) {
          // ★ 2026-11-26 不变量：卡片中心 = 按下时的中心 + 本次世界位移；松手只改「锚点/偏移」，
          //   中心固定在用户松手处 —— 不再用像素补偿拼凑（那套在镜头倾斜/深度变化时会回弹）。
          const startOff = drag.startOffsetWorld ?? cardOffsetWorldOf(cur);
          const startCenter = drag.startCenterWorld ?? [
            drag.startWorld[0] + startOff[0], drag.startWorld[1] + startOff[1], drag.startWorld[2] + startOff[2],
          ] as Vec3;
          const centerTarget: Vec3 = [
            startCenter[0] + (p[0] - drag.startWorld[0]),
            startCenter[1] + (p[1] - drag.startWorld[1]),
            startCenter[2] + (p[2] - drag.startWorld[2]),
          ];
          // 先按“无表面命中”落库：圆点保持原处，卡片中心钉在松手点
          anchor = cur.anchor;
          nextOffsetWorld = [
            Math.max(-40, Math.min(40, centerTarget[0] - anchor[0])),
            Math.max(-40, Math.min(40, centerTarget[1] - anchor[1])),
            Math.max(-40, Math.min(40, centerTarget[2] - anchor[2])),
          ];
          deferred = { lc, centerTarget, committedAnchor: [anchor[0], anchor[1], anchor[2]], committedOffset: [...nextOffsetWorld] as Vec3 };
        }
      }
      commit((dd) => (drag.kind === 'card'
        ? { ...dd, data: { ...dd.data, cards: cardsOf(dd.data).map((c) => (c.id === id ? { ...c, anchor, ...(nextOffsetWorld ? { offsetWorld: nextOffsetWorld, offsetPx: [0, 0] as [number, number] } : {}) } : c)) } }
        : { ...dd, panels: (dd.panels ?? []).map((x) => (x.id === id ? { ...x, anchor } : x)) }), drag.baseline);
      if (deferred) cardSnapAfterDrop(id, inst ?? null, deferred);
    } else {
      commit((dd) => dd, drag.baseline);
    }
  }, [commit, viewerRef, cardOffsetWorldOf, cardSnapAfterDrop]);

  const cardDragBegin = useCallback((id: string, ev: React.PointerEvent) => {
    if (tool !== 'select' || ev.button !== 0) return;
    const d = docRef.current;
    const card = cardsOf(d.data).find((c) => c.id === id);
    const panel = card ? undefined : (d.panels ?? []).find((x) => x.id === id);
    if (!card && !panel) return;
    const owner = card ?? panel!;
    // ★ 2026-11-26 操控性能：卡片是 DOM 浮层，拖动本身不动 3D。
    //   ⚠ 不能在这里 setSortFrozen(true)：Base3DViewer 的渲染门把「frozen」当作持续渲染理由
    //   （reason='drag'），实测 paints=64/70 —— 冻排序反而把整棵 3D 按 60fps 画起来。
    //   正确姿势：不请求渲染、不冻排序 ⇒ 渲染循环真空转自停（下方 finish 也不补渲染）。
    const startWorld = card ? cardWorldAnchor(card, d.instances) : panelWorldAnchor(panel!, d.instances);
    const startOffsetWorld = card ? cardOffsetWorldOf(card) : undefined;
    cardDragRef.current = {
      id, pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY,
      startWorld, moved: false,
      ...(startOffsetWorld ? {
        startOffsetWorld,
        startCenterWorld: [
          startWorld[0] + startOffsetWorld[0],
          startWorld[1] + startOffsetWorld[1],
          startWorld[2] + startOffsetWorld[2],
        ] as Vec3,
      } : {}),
      instSnapshot: owner.instanceId ? (JSON.parse(JSON.stringify(d.instances.find((i) => i.instanceId === owner.instanceId))) as typeof d.instances[number] | undefined) : undefined,
      baseline: JSON.parse(JSON.stringify(d)) as typeof d,
      kind: card ? 'card' : 'panel',
    };
    ev.preventDefault();   // 防选中文本/原生拖拽
    const onMove = (e: PointerEvent) => cardDragCoreMove(id, e.clientX, e.clientY, e.shiftKey);
    const onUp = () => cardDragFinish(id);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    cardDragListenersRef.current = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
    };
  }, [tool, cardDragCoreMove, cardDragFinish, cardOffsetWorldOf]);

  /* ── 卡片拖角改尺寸（2026-11-13）：卡是像素尺寸 ⇒ 屏幕位移 1:1 映射 sizePx；同款"静默+一次入栈" ── */
  const [resizingCardId, setResizingCardId] = useState<string | null>(null);
  /** ★ 2026-11-26：改尺寸 HUD 同样直接写 DOM（不再 10Hz setState） */
  const resizeHudRef = useRef<HTMLDivElement | null>(null);
  const resizeHudValRef = useRef<HTMLSpanElement | null>(null);
  const cardResizeRef = useRef<null | {
    id: string; startX: number; startY: number; startW: number; startH: number;
    moved: boolean; baseline: typeof doc;
  }>(null);
  const cardResizeListenersRef = useRef<null | (() => void)>(null);
  const cardResizeRafRef = useRef(0);
  const cardResizePendingRef = useRef<{ w: number; h: number } | null>(null);
  const cardResizeHudAtRef = useRef(0);

  const CARD_MIN_W = 120, CARD_MIN_H = 64, CARD_MAX_W = 720, CARD_MAX_H = 520;

  const cardResizeCoreMove = useCallback((id: string, clientX: number, clientY: number, shiftKey: boolean) => {
    const drag = cardResizeRef.current;
    if (!drag || drag.id !== id) return;
    const dx = clientX - drag.startX;
    const dy = clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    if (!drag.moved) { drag.moved = true; setResizingCardId(id); }
    let w = drag.startW + dx;
    let h = drag.startH + dy;
    if (shiftKey) {
      // 等比：以位移更大的那一边为准
      const ratio = Math.abs(dx) >= Math.abs(dy) ? (drag.startW + dx) / drag.startW : (drag.startH + dy) / drag.startH;
      w = drag.startW * ratio;
      h = drag.startH * ratio;
    }
    w = Math.max(CARD_MIN_W, Math.min(CARD_MAX_W, Math.round(w)));
    h = Math.max(CARD_MIN_H, Math.min(CARD_MAX_H, Math.round(h)));
    cardResizePendingRef.current = { w, h };
    if (!cardResizeRafRef.current) {
      cardResizeRafRef.current = requestAnimationFrame(() => {
        cardResizeRafRef.current = 0;
        const p = cardResizePendingRef.current;
        if (!p) return;
        const now = performance.now();
        // ★ 2026-11-26 操控性能：手势期**只写 DOM 宽高**，文档等松手一次提交。
        //   旧实现每 33ms silent 写一次文档 = 30 次/秒整编辑器重渲染；卡片尺寸真源仍是 DOM，
        //   只要文档 sizePx 没变，React 的 style diff 不会把这几个内联宽高改回去。
        const node = document.querySelector(`[data-ov-id="${id}"]`) as HTMLElement | null;
        if (node) {
          node.style.width = `${p.w}px`;
          node.style.height = `${p.h}px`;
        }
        // HUD 读数 10Hz 足够（直接写 DOM，避免整树重渲染）
        if (now - cardResizeHudAtRef.current > 100) {
          cardResizeHudAtRef.current = now;
          const hud = resizeHudRef.current;
          if (hud) {
            if (hud.style.display === 'none') hud.style.display = '';
            if (resizeHudValRef.current) resizeHudValRef.current.textContent = `${p.w} × ${p.h} px`;
          }
        }
        // ★ 不 requestRender：卡片是 DOM 浮层，改尺寸不动 3D 场景
      });
    }
  }, []);

  const cardResizeFinish = useCallback((id: string) => {
    const drag = cardResizeRef.current;
    if (!drag || drag.id !== id) return;
    cardResizeRef.current = null;
    setResizingCardId(null);
    if (resizeHudRef.current) resizeHudRef.current.style.display = 'none';
    if (cardResizeListenersRef.current) { cardResizeListenersRef.current(); cardResizeListenersRef.current = null; }
    if (cardResizeRafRef.current) { cancelAnimationFrame(cardResizeRafRef.current); cardResizeRafRef.current = 0; }
    // ★ 2026-11-26：手势期零落库 ⇒ 松手一次提交（一步撤销）。pending 就是最终尺寸。
    const pending = cardResizePendingRef.current;
    cardResizePendingRef.current = null;
    if (drag.moved) {
      commit((dd) => (pending
        ? { ...dd, data: { ...dd.data, cards: cardsOf(dd.data).map((c) => (c.id === id ? { ...c, sizePx: { w: pending.w, h: pending.h } } : c)) } }
        : dd), drag.baseline);
    }
  }, [commit]);

  const cardResizeBegin = useCallback((id: string, ev: React.PointerEvent) => {
    if (tool !== 'select' || ev.button !== 0) return;
    const d = docRef.current;
    const card = cardsOf(d.data).find((c) => c.id === id);
    if (!card) return;
    // ★ 2026-11-26：改尺寸同样不动 3D —— 不请求渲染、不冻排序（frozen 会被渲染门当成持续渲染）
    cardResizeRef.current = {
      id, startX: ev.clientX, startY: ev.clientY,
      startW: card.sizePx?.w ?? 240, startH: card.sizePx?.h ?? 110,
      moved: false, baseline: JSON.parse(JSON.stringify(d)) as typeof d,
    };
    ev.preventDefault();
    const onMove = (e: PointerEvent) => cardResizeCoreMove(id, e.clientX, e.clientY, e.shiftKey);
    const onUp = () => cardResizeFinish(id);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    cardResizeListenersRef.current = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
    };
  }, [tool, cardResizeCoreMove, cardResizeFinish]);

  // 卸载兜底（与拖动同一纪律）
  useEffect(() => () => { cardResizeListenersRef.current?.(); cardResizeListenersRef.current = null; }, []);

  // 卸载兜底：拖到一半切页/切场景也不留 window 监听
  useEffect(() => () => { cardDragListenersRef.current?.(); cardDragListenersRef.current = null; }, []);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __cardDragState?: unknown };
    w.__cardDragState = () => ({
      active: !!cardDragRef.current,
      id: cardDragRef.current?.id ?? null,
      listeners: !!cardDragListenersRef.current,
      draggingId: cardDraggingIdRef.current,
    });
  }, []);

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
  /** 当前预览的释放函数（停止播放用；null=没在播） */
  const previewReleaseRef = useRef<(() => void) | null>(null);
  /** ★ S3.20 面板拖拽修饰键（原型同款）：Alt=锁 Z 贴墙、Shift=0.1m 吸附；拖拽起步 Z 供 Alt 回锚 */
  const panelDragAltRef = useRef(false);
  const panelDragShiftRef = useRef(false);
  const panelDragStartZRef = useRef<number | null>(null);
  /** ★ 2026-11-22 面板 Shift 吸附步长 = editor.step；拖拽 effect 依赖不含 editor，用 ref 取最新值防陈旧闭包 */
  const panelSnapStepRef = useRef(parseFloat(editor.step) || 0.1);
  panelSnapStepRef.current = parseFloat(editor.step) || 0.1;
  /** ★ 2026-11-10 落位分段计时（DEV 取证：pickPoint / 点云射线 / 法线拟合各耗多少） */
  const pickTimingRef = useRef({ pick: 0, ray: 0, nrm: 0 });
  /** ★ 2026-11-12 落位证据来源（mesh=三角面 / cloud=点云 / fallback=相机距离兜底） */
  const pickViaRef = useRef<'mesh' | 'cloud' | 'fallback'>('fallback');
  /** ★ 2026-11-12 自动取景只做一次（按底模 url 去重，绝不跟用户抢镜头） */
  const autoFitRef = useRef<string | null>(null);
  /** ★ 2026-11-10 探针取证：最近一次面板落位结论（snapped/anchor/rotationY/挂到哪个实例） */
  const lastPlacementRef = useRef<(PanelPlacement & { instanceId?: string | null; ms?: number; via?: 'mesh' | 'cloud' | 'object' | 'fallback'; t?: { pick: number; ray: number; nrm: number } }) | null>(null);
  /** ★ S3.23 场景安全域：底模包围盒（min/max），拖拽/手输写入按它 +2m 余量钳制 */
  const sceneBoundsRef = useRef<SceneBounds>(null);
  /**
   * ★ 2026-10-27 底模「点云体素索引」（高斯专用，落点/对焦的真源）：
   *   实测结论：3DGS 半透明混合 ⇒ **不写深度缓冲** ⇒ GPU 深度拾取在高斯底模上 100% 失效
   *   （固定相机下 6/6 采样点全 MISS，且邻域外扩也全空）。此前偶发"命中"实际命中的是
   *   商品/面板等网格物体，不是底模。故落点必须走 CPU 侧点云求交：
   *   采样 splat centers → 体素占用哈希 → 射线步进取第一个被占用体素（≈表面点）。
   *   按底模 url 缓存，换底模自动重建。仅在深度拾取失败时启用（零回归）。
   */
  const roomSplatIndexRef = useRef<{
    key: string;
    cell: number;
    min: THREE.Vector3;
    dims: [number, number, number];
    occ: Set<number>;
    /** 建索引时的 splat 总数（流式加载会增长，用于判断是否需要重建） */
    total: number;
    /**
     * ★ 2026-11-10 贴墙吸附用：采样点的世界坐标（x,y,z 平铺）。
     *   法线只能从**点云局部形状**反推（3DGS 无三角面、不写深度 ⇒ 深度邻域法线恒失效），
     *   重建索引时顺手存一份，避免每次点选重新遍历 packedSplats。
     */
    pts: Float32Array;
    /** 采样步长相对 total 的倒数值（pts 长度 = ceil(total/stride)*3） */
    stride: number;
    /**
     * ★ 2026-11-10 邻域网格（`floor(x/gs)` 三维哈希 → 点索引数组）。
     *   贴墙法线每次点击都要取"命中点邻域的点"，旧实现**全量扫 33 万点 × 4 档半径**
     *   ⇒ 实测单次落位 243~367ms（明显的点击卡顿）。有了网格只需查几个格子。
     */
    grid: Map<number, number[]>;
    /** 网格边长（米） */
    gs: number;
  } | null>(null);
  /**
   * ★ 2026-10-25 底模「拾取分位数盒」（世界坐标，高斯专用）：
   *   单击改方位 / 双击拉近要取「视线 ∩ 底模 ≈ 表面点」才准——但安全域对高斯恒 null（防钳制语义，勿改），
   *   故这里单独存一份高斯的分位数采样盒（SmartCenteringEngine.sampleSplatBounds，毫秒级），
   *   乘 matrixWorld 转世界坐标；网格底模直接复用 sceneBoundsRef。仅用于拾取，不做任何钳制。
   */
  const roomGaussianBoundsRef = useRef<THREE.Box3 | null>(null);
  /**
   * ★ 2026-10-25 相机稳定（滚轮漂移到很远 / 拖拽漂移快 的根因修复）：
   *   编辑器开了 `zoomToCursor`（滚轮朝光标缩放），而 OrbitControls 的轨道目标 `oc.target`
   *   默认**无任何钳制**——每次滚轮都朝光标世界点移动 target，光标落在底模边缘/空白时
   *   target 会被推到很远；一旦 target 远了，后续的滚轮缩放与拖拽旋转都绕着「远点」进行，
   *   表现为「镜头漂到很远 / 轻轻一拖就飞快跑动」。
   *   修复 = 把 `oc.target` 钳制在「房间盒 + 余量」内（每帧 change 事件里夹紧），同时把
   *   min/maxDistance 收敛到房间尺度（替代原 0.05~10000 的极端值）。这样 zoomToCursor 保留、
   *   但 target 永远跑不出去，滚轮与拖拽都稳定。
   */
  const camTargetClampRef = useRef<THREE.Box3 | null>(null);
  const camDistRangeRef = useRef<{ min: number; max: number }>({ min: 0.2, max: 2000 });
  /** 程序化相机动画（animateCameraTo）进行中：期间不钳制 target（其目标本就在界内） */
  const isCamAnimatingRef = useRef(false);
  /** 实时坐标（供属性面板展示和编辑） */
  const [liveCoords, setLiveCoords] = useState<LiveTransform | null>(null);
  /** 编辑中的坐标（InputNumber 未确认前不写入） */
  const [editingCoords, setEditingCoords] = useState<LiveTransform | null>(null);
  /** 海报/展签/视频/子标注的世界坐标回显（只读，见下方 overlayAnchor effect 的取舍说明） */
  const [overlayAnchor, setOverlayAnchor] = useState<
    { x: number; y: number; z: number; label: string; attached: boolean } | null
  >(null);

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
    onRoomReady?.();
  }, [onRoomReady]);
  const handleRoomLoadError = useCallback((err: Error | null) => {
    const url = doc.room?.model.url ?? '（未知）';
    const fmt = doc.room?.model.format ?? '（未知）';
    const name = doc.room?.model.name ?? '（未知）';
    console.error(`[SceneCanvas] 空间底模加载失败`, { url, format: fmt, name, rawError: err });
    setLoadError(err?.message || `模型「${name}」(${fmt}) 加载失败，请检查文件 URL 是否有效：${url}`);
  }, [doc.room?.model.url, doc.room?.model.format, doc.room?.model.name]);

  /**
   * ★ 枢轴归一记账（修「XYZ 世界坐标与实际模型不在一个点位」+ S2-6「Gizmo 与模型分离」）：
   * 模型几何自带烘焙偏移时，挂载会把内容平移 −pivot（摆放位置=视觉底面中心）。
   * 按实例代际分流（useSceneInstances 同步量盒与 onMeansBBox 延迟归一两路共用本入口）：
   *   - pivotDone=false（存量旧坐标）：doc 位置补偿 R·s·pivot —— **视觉保持原地不动**；
   *   - pivotDone=true（新建/已迁移）：position 不动（落点即视觉——归一后模型从烘焙域
   *     偏移处吸附回落点，正是 S2-6 修复语义），仅补记 fit.pivot —— 前台热点投影
   *     （ShowroomPage anchorWorldOf 读 fit.pivot）与后续归一都依赖该记账。
   * silent 更新（不进撤销栈）。★ 补偿公式单源：transformMath.compensatePivot（勿手写第二份）。
   */
  const handlePivotFix = useCallback(
    (instanceId: string, pivot: [number, number, number]) => {
      silent((d) => ({
        ...d,
        instances: d.instances.map((it) => {
          if (it.instanceId !== instanceId) return it;
          if (!it.fit?.pivotDone) {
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
          }
          // 已迁移/新建：位置不动，只把 pivot 记进账（已记账则不覆盖）
          if (it.fit.pivot) return it;
          return { ...it, fit: { ...it.fit, pivot } };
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

  const hiddenSet = useMemo(() => new Set(hiddenIds), [hiddenIds]);
  /** 可参与群组 Gizmo 的实例（排除锁定/隐藏）；排序保证选中顺序变化不重挂 */
  const groupKey = useMemo(
    () => selectedIds.filter((id) => !lockedIds.includes(id) && !hiddenIds.includes(id)).slice().sort().join('|'),
    [selectedIds, lockedIds, hiddenIds],
  );
  const { worldToLocal, getObject3D, getMatrix, getBasis } = useSceneInstances({
    viewerRef,
    hostReady,
    instances: stableInstances,
    hiddenIds: hiddenSet,
    isTransformOwner,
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

  // ★ 真 3D 数据面板（S1.5）：编辑器画布与展厅共用 panelSurfaceRenderer —— 所见即所得，
  //   顺带解决「编辑器画布看不到面板」的遗留；编辑态只渲染示意视图（字段占位，不取数）。
  //   引用稳定化同 stableInstances 范式：`?? []` 每次渲染都是新数组，会让同步 effect 空转。
  const stablePanels = useMemo(() => (doc.panels ?? []).filter((p) => !p.instanceId || !hiddenSet.has(p.instanceId)), [doc.panels, hiddenSet]);
  /** 隐藏实例时，其挂载的浮层卡也一并从 overlay 数据里剔除（不渲染、不拾取） */
  const overlayDoc = useMemo(() => {
    if (!hiddenSet.size) return doc;
    return {
      ...doc,
      panels: (doc.panels ?? []).filter((p) => !p.instanceId || !hiddenSet.has(p.instanceId)),
      data: {
        ...(doc.data ?? {}),
        cards: cardsOf(doc.data).filter((c) => !c.instanceId || !hiddenSet.has(c.instanceId)),
      },
    };
  }, [doc, hiddenSet]);
  // ★ 2026-11-22 3D 模式同样按 renderMode 过滤：贴片层 owns「surface」、DOM 浮层 owns「overlay」，
  //   判定必须与 useSceneOverlay/buildOverlaySpecs 同一把尺子，否则 renderMode=屏幕浮层 的面板
  //   会被贴片 + 浮层画两遍（用户实测"切呈现方式后重叠两张卡"的根因）。
  const surfacePanels = useMemo(() => {
    const panelMode = twoDMode ? 'overlay' : (doc.data?.overlay?.panelMode ?? 'surface');
    return stablePanels.filter((p) => resolvePanelRenderMode(p.component, panelMode, p.renderMode) === 'surface');
  }, [twoDMode, stablePanels, doc.data?.overlay?.panelMode]);
  /** ★ 2026-11-26：Gizmo 拖拽中的面板 id —— 贴片同步跳过它（文档预览已降频，滞后锚点不许回拽网格） */
  const panelDragAnchorSkipRef = useRef<string | null>(null);
  const { pickPanel, getPanelObject } = usePanelSurfaces({ viewerRef, ready, panels: surfacePanels, instances: stableInstances, cullM: doc.panelCullM, containerRef: stageRef, enableVideoScrub: true, skipAnchorIdRef: panelDragAnchorSkipRef });

  // ★ 屏幕空间 2D 悬浮层（2026-11-07 M1）：轻量卡片 + 切到 overlay 模式的面板。
  //   与上面的真 3D 贴片是**双轨**，同一面板只会有一条路激活（判定在 buildOverlaySpecs）。
  //   遮挡盒暂不提供：本里程碑先把投影/避让/剔除的数学与循环纪律跑硬，
  //   遮挡要复用 useNoteSigns 那套 Box3 缓存（签名不含 position），留到 M2 一并接，
  //   届时行为退化为"永不淡化"——是可见性上的保守，不是错。
  // ★ 2D 内容模式：模型仍是 3D；可 DOM 化的面板（web/sign/kpi/table/status）改走 2D 浮层，
  //   图片/视频没有对应的 DOM 卡型，继续用贴片（能力边界，文档记录）。
  const overlay = useSceneOverlay({ doc: overlayDoc, viewerRef, containerRef: stageRef, panelModeOverride: twoDMode ? 'overlay' : undefined });

  // ★ 标注展签（2026-09-21 A+B 混合）：编辑器画布与展厅共用 noteSignRenderer ——
  //   徽章常显、点击展开立柱/引线卡片；开关沿用「设置 → 显示说明标注」（原先是死开关）。
  //   同一时刻只展开一张（key = `${instanceId}:${noteId}`，noteId 只在实例内唯一）。
  const { pickNote, toggleNote, expandNote, getObject3D: getNoteObject3D } = useNoteSigns({
    // ★ 2026-10-29 必须传 doc.instances（与 useInstanceMotion 同口径，见上方 948 注释）：
    //   stableInstances 的签名 key 只比 id/url/transform/format、**不含 notes** ⇒ 改锚点/标题
    //   不换引用 ⇒ hook 里的 syncNoteSigns 不跑 ⇒ 拖完 Ctrl+Z 数据回了、徽章还停在拖后位置，
    //   右栏改锚点数值同样不跟手（实测 doc 已回滚而画面 dWorld=1.0231，
    //   取证 tests/_note_undo_probe.mjs）。徽章位置的真源是 doc 锚点，就得跟着 doc 走；
    //   高频的遮挡盒 Box3 已在 hook 内改用几何签名依赖，不会因此重算包围盒。
    viewerRef, ready, instances: doc.instances, enabled: editor.showNotes,
    activeProductKey: selectedId, getMatrix, getObject3D,
  });

  // e2e 探针句柄（仅 DEV）：操控手感只能靠「真实按下 → 真实对象位移 + 真实帧耗时」断言验证，
  // 与 Base3DViewer 的 __editorCam/__editorControls 同一套纪律。见 tests/_drag_perf_probe.mjs。
  // ★ 取值一律走 getter：本 effect 无依赖数组、每帧重挂，但探针可能持有旧快照——
  //   doc/selectedPanelId 这类「拖拽后必须读到新值」的一律现取。
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __scGizmo?: unknown }).__scGizmo = {
      // ★ 2026-10-29 三把 Gizmo 改 getter：本 effect 声明在手柄创建 effect 之前，
      //   快照值会整整落后一次提交；探针把「快照里读不到」误报成「手柄没挂上」。
      get tc() { return tcRef.current; },
      get panelTc() { return panelTcRef.current; },
      get noteTc() { return noteTcRef.current; },
      get cardTc() { return cardTcRef.current; },
      getObject3D,
      getPanelObject,
      getNoteObject3D,
      pickInstanceAt,
      pickPanel,
      pickSurface: (x: number, y: number) => pickRaySurfacePoint(x, y)?.point ?? null,
      /** 只认真实表面（吸附口径）：点天空返回 null */
      pickSurfaceOnly: (x: number, y: number) => computeDropWorld(x, y, true),
      /** 实例三角面真实命中点（世界坐标；吸附口径，探针用来挑"确实落在模型上"的屏幕点） */
      instSurface: (id: string, x: number, y: number) => surfacePickRef.current?.inst(id, x, y) ?? null,
      /**
       * 点云最近采样点（探针"贴墙是真的"反证用）：返回 { d, at }，
       * 与“拾取器自己给的答案”无关 —— 用它证明锚点确实贴在模型点云上，而不是自证。
       */
      splatNearest: (w: Vec3) => {
        const idx = roomSplatIndexRef.current;
        if (!idx || !idx.pts?.length) return null;
        const pts = idx.pts;
        let best = Infinity, bi = -1;
        for (let i = 0; i < pts.length; i += 3) {
          const dx = pts[i] - w[0], dy = pts[i + 1] - w[1], dz = pts[i + 2] - w[2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < best) { best = d2; bi = i; }
        }
        if (bi < 0) return null;
        return { d: Math.sqrt(best), at: [pts[bi], pts[bi + 1], pts[bi + 2]] };
      },
      /** DEV 探针：包围盒取自哪个兜底分支（定位"跨度跳变"用）+ 当前世界缩放 */
      boundsSrc: () => {
        const m = viewerRef.current?.getModel?.() as THREE.Object3D | null;
        const mk = m ? new THREE.Vector3().setFromMatrixScale(m.matrixWorld).toArray().map((v) => +v.toFixed(3)) : null;
        const localBox = robustRoomBoundsRef.current;
        const localSpan = localBox ? +Math.max(...localBox.getSize(new THREE.Vector3()).toArray()).toFixed(3) : null;
        return {
          src: boundsSrcRef.current, worldScale: mk, docScale: doc.room?.transform?.scale ?? null,
          localSpan, objType: m?.type ?? null,
        };
      },
      /** DEV 探针：底模在屏幕上的包围框（含在画面前方的角）；无有效框返回 null */
      roomScreenBox: () => {
        const b = roomBoundsRef?.current?.();
        if (!b) return null;
        const xs: number[] = []; const ys: number[] = [];
        for (const dx of [-0.5, 0.5]) for (const dy of [-0.5, 0.5]) for (const dz of [-0.5, 0.5]) {
          const q = projectWorldToStage([
            b.center[0] + dx * b.size[0], b.center[1] + dy * b.size[1], b.center[2] + dz * b.size[2],
          ]);
          if (q) { xs.push(q[0]); ys.push(q[1]); }
        }
        if (xs.length < 4) return null;
        return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      },
      /**
       * DEV 探针：把镜头框到底模（=「自动取景」的手动版）。
       * 空场景首帧常常没对准模型，探针必须先取景再测拾取/贴墙，否则测的是"画面里没有模型"。
       */
      fitModel: () => {
        const b = roomBoundsRef?.current?.();
        const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
        if (!b || !cam) return false;
        const center = new THREE.Vector3(b.center[0], b.center[1], b.center[2]);
        const radius = Math.max(0.5, Math.max(b.size[0], b.size[1], b.size[2]) * 0.5);
        const fov = ((cam.fov || 60) * Math.PI) / 180;
        const d = Math.max(1.2, (radius / Math.tan(fov / 2)) * 1.35);
        viewerRef.current?.loadCameraConfig?.({
          position: [center.x, center.y + radius * 0.22, center.z + d],
          target: [center.x, center.y, center.z],
          zoom: 1,
        });
        viewerRef.current?.requestRender?.();
        return true;
      },
      /** DEV 探针：给定屏幕点、任意管半径做"点到射线距离"测试（独立于拾取器的对照尺子） */
      splatRayTube: (x: number, y: number, tolM: number) => {
        const idx = roomSplatIndexRef.current;
        const r = rayFromScreen(x, y);
        if (!idx || !r) return null;
        const ray = r.raycaster.ray;
        const hit = tubeNearestPoint(idx.pts, ray.origin.x, ray.origin.y, ray.origin.z,
          ray.direction.x, ray.direction.y, ray.direction.z, tolM);
        return hit ? [hit.x, hit.y, hit.z] : null;
      },
      /** 一键贴墙（探针直接驱动用）：(cardId)=>是否命中表面 */
      snapCard: (id: string) => snapCardToSurface(id),
      /** ★ 实例高斯点云拾取诊断：(instanceId, x, y)=>世界命中点 */
      pickInstSplat: (id: string, x: number, y: number) => pickInstanceSplatWorld(id, x, y),
      /** ★ 实例拾取自检：读实例高斯对象世界位置→屏幕投影→拾取命中（探针端到端核账） */
      instSplatTest: (id: string) => {
        const obj = getObject3D(id);
        if (!obj) return { err: 'no obj' };
        let g: THREE.Object3D | null = null;
        if ((obj as unknown as { packedSplats?: unknown }).packedSplats) g = obj;
        else obj.traverse((c) => { if (!g && (c as unknown as { packedSplats?: unknown }).packedSplats) g = c as THREE.Object3D; });
        if (!g) return { err: 'no packedSplats' };
        g.updateWorldMatrix(true, false);
        const wp = new THREE.Vector3();
        g.getWorldPosition(wp);
        const sp = projectWorldToStage([wp.x, wp.y, wp.z]);
        const sr = stageRef.current?.getBoundingClientRect();
        if (!sp || !sr) return { err: 'no screen', wp: [wp.x, wp.y, wp.z] };
        const hit = pickInstanceSplatWorld(id, sr.left + sp[0], sr.top + sp[1]);
        return { wp: [wp.x, wp.y, wp.z], screen: sp, hit };
      },
      /** 引线倍率取证：跨度 / 重算计数 / 实际下发值 */
      leaderDbg: () => ({ spanM: roomSpanM, span: roomBoundsRef?.current?.() ?? null, style: leaderStyle }),
      /** 底模稳健包围盒最大边（引线「随模型放大」的口径，探针核对用） */
      roomSpan: () => { const b = roomBoundsRef?.current?.(); return b ? Math.max(b.size[0], b.size[1], b.size[2]) : 0; },
      pickNote,
      rayFromScreen,
      selectedId,
      selectedNoteKey,
      // ★ 2026-10-29 补 selectedPanelId：探针此前只能反推「panelTc 挂没挂上」，
      //   选不中时无法区分「点击没落到面板」还是「选中了但手柄没挂」——取证被迫靠猜。
      selectedPanelId,
      cam: () => viewerRef.current?.getCamera() ?? null,
      doc: () => doc,
      // ★ 2026-10-29 撤销栈可读 + 可驱动：「拖完 Ctrl+Z 画面不动」到底是**没入栈**还是
      //   **入栈了但画面不重绘**，光看画面分不出来（实测前者排除、后者成立，
      //   见 tests/_note_undo_probe.mjs 的 docBack/worldBack 两列）。
      hist: () => ({ canUndo, canRedo }),
      undo: () => undo(),
      // ★ 2026-10-29 探针取证用：展签徽章/热点在画布里「点不中」时，先分清是
      //   「用户把显示标注关了」还是「距离剔除/背面」——不读偏好就只能靠猜。
      editorPrefs: () => editor,
      panelAnchor: (id: string) => {
        const p = (doc.panels ?? []).find((x) => x.id === id);
        return p ? panelWorldAnchor(p, doc.instances) : null;
      },
      /** ★ 2026-11-10 贴墙验收：最近一次落位的 snapped/anchor/rotationY（不读渲染态，直接读结论） */
      lastPlacement: () => lastPlacementRef.current,
      /** ★ 2026-11-10 贴墙验收：点云索引盒 + 采样点数（判断「有无证据可用」先于「贴没贴上」） */
      splatInfo: () => {
        const idx = roomSplatIndexRef.current;
        if (!idx) return null;
        return {
          cell: idx.cell,
          dims: idx.dims,
          pts: idx.pts.length / 3,
          min: idx.min.toArray(),
          max: [
            idx.min.x + idx.dims[0] * idx.cell,
            idx.min.y + idx.dims[1] * idx.cell,
            idx.min.z + idx.dims[2] * idx.cell,
          ],
        };
      },
      /**
       * ★ 2026-11-10 贴墙验收（仅 DEV）：取锚点邻域真实点云（最多 cap 个）。
       *   探针用它量「面板平面到墙面的残差」——这是"贴没贴上墙"唯一不可造假的判据
       *   （锚点、朝向、截屏都能被看成"差不多"，平面残差不能）。
       */
      splatNear: (pt: [number, number, number], radius = 0.6, cap = 300) => {
        const idx = roomSplatIndexRef.current;
        if (!idx) return [];
        const { pts } = idx;
        const r2 = radius * radius;
        const all: Array<[number, number, number]> = [];
        for (let i = 0; i < pts.length; i += 3) {
          const dx = pts[i] - pt[0];
          const dy = pts[i + 1] - pt[1];
          const dz = pts[i + 2] - pt[2];
          if (dx * dx + dy * dy + dz * dz > r2) continue;
          all.push([pts[i], pts[i + 1], pts[i + 2]]);
          if (all.length >= 4000) break;
        }
        if (all.length <= cap) return all;
        // 均匀抽稀（保持空间分布，不偏向遍历顺序靠前的点）
        const stepF = all.length / cap;
        const out: Array<[number, number, number]> = [];
        for (let k = 0; k < cap; k++) out.push(all[Math.floor(k * stepF)]);
        return out;
      },
    };
  });

  // ★ 按需渲染配套（2026-10-28，perfProfile='editor'）：相机不动但画面内容变了也要重绘。
  //   商品增删/变换、面板、标注、落点草稿都属于「非相机路径」，动画循环的位姿比对抓不到，
  //   必须显式置脏。requestRender 只置一个布尔位（由 rAF 消费），成本可忽略；quality 档是空操作。
  useEffect(() => {
    viewerRef.current?.requestRender?.();
  }, [stableInstances, stablePanels, pendingDropPoint, viewerRef]);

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
  const noteMovedRef = useRef(false);
  const noteKeyRef = useRef<{ instanceId: string; noteId: string } | null>(null);
  /**
   * ★ 当前 Gizmo 实际挂载的对象（S3.9）：优先**面板真实网格**，未挂载时回退代理。
   * 拖拽回读以此为准 —— 与商品实例「挂真实对象」完全同构。
   */
  const panelDragObjRef = useRef<THREE.Object3D | null>(null);
  const panelIdRef = useRef<string | null>(null);
  const panelDraggingRef = useRef(false);
  const panelMovedRef = useRef(false);
  /**
   * ★ 2026-11-26 拖拽代次：拖拽预览走 `startTransition`（低优先级），可能在**松手 commit 之后**
   *   才落地；闭包里捕获的是拖动早期的 anchor ⇒ 面板被写回起点（用户实测"松手就弹回原位"）。
   *   每次按下/松手都 +1，迟到的预览发现代次不匹配直接 no-op。
   */
  const panelDragGenRef = useRef(0);
  /** ★ 2026-11-26：面板拖拽预览写库节流（150ms）。网格是视觉真源，HUD/2D 面板 6.7Hz 刷新足够 */
  const panelPreviewAtRef = useRef(0);
  panelIdRef.current = selectedPanelId ?? null;   // 事件闭包读最新值（本 effect 空依赖）
  // ★ 2026-11-14 卡片 Gizmo（移动工具=translate 模式下，选中卡片挂 XYZ 手柄三维拖拽；select 2D 拖拽仍保留）
  const cardTcRef = useRef<TransformControls | null>(null);
  const cardTcHelperRef = useRef<THREE.Object3D | null>(null);
  const cardProxyRef = useRef<THREE.Object3D | null>(null);
  const cardGizmoDraggingRef = useRef(false);
  const cardGizmoMovedRef = useRef(false);
  const cardGizmoBaselineRef = useRef<typeof doc | null>(null);
  const cardGizmoIdRef = useRef<string | null>(null);
  cardGizmoIdRef.current = selectedCardId ?? null;   // 事件闭包读最新值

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
    // 初值取当前坐标系偏好（与实例手柄同一真源）；真正的吸附/步进仍由下方「编辑器偏好 → Gizmo」effect 统一驱动
    tc.setSpace(editor?.coordSpace ?? 'world');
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
    // ★ 仅 DEV：把面板 Gizmo 暴露给探针（模拟拖拽 → 验证"松手不回弹"的时序）
    if (import.meta.env.DEV) {
      (window as unknown as { __spPanelTc?: TransformControls }).__spPanelTc = tc;
      (window as unknown as { __spPanelDrag?: () => unknown }).__spPanelDrag = () => ({
        dragging: panelDraggingRef.current,
        moved: panelMovedRef.current,
        id: panelIdRef.current,
        objPos: panelDragObjRef.current?.position.toArray() ?? null,
        tcObjPos: (tc.object as THREE.Object3D | null)?.position.toArray() ?? null,
      });
    }
    panelTcHelperRef.current = helper;

    // ★ 与实例 Gizmo 同款控制互斥（S3.6 补齐）：**轨道 + 飞行都要禁**——
    //   此前面板只禁轨道：飞行控制器在拖拽中仍响应鼠标 → 相机被同时转动，
    //   整个空间（底模）看起来跟着面板一起移动/摆动（用户实测反馈「拖面板底模也跟着动」）。
    const setControls = (enabled: boolean) => setEngineControlsEnabled(viewer, enabled);

    // ★★ 2026-10-26 修复：three r180 的 TransformControls **不再派发 dragging-changed**
    //   （仅 change/mouseDown/mouseUp/objectChange）。旧代码把「武装拖拽状态 + 禁用控制器 +
    //   快照守卫」全写在 dragging-changed 监听里 —— 该监听永不触发，导致：
    //   ① 拖 Gizmo 时 OrbitControls 仍生效 → 相机被一并转动（用户实测「镜头被拉跑」）；
    //   ② S3.8 守卫永不武装；③ 松手后浏览器补发的 click 不被吞 → 误取消选中 + clickToOrient 镜头飞走。
    //   改在 mouseDown（仅命中手柄时派发）武装，并在真正拖动后补戳 gizmoHitAtRef 吞掉尾部 click。
    // ★ 2026-10-29：戳位从 mouseDown 挪到 objectChange——mouseDown 对「点住手柄没动」也派发，
    //   那 300ms 豁免会把手柄覆盖范围内的贴片/徽章点选一并吃掉（展签正好压在商品中心时点不中）。
    tc.addEventListener('mouseDown', () => {
      panelDraggingRef.current = true;
      panelDragAnchorSkipRef.current = panelIdRef.current;   // ★ 贴片同步跳过被拖面板
      panelDragGenRef.current += 1;   // ★ 新拖拽代次：上一轮迟到的预览一律作废
      panelDragBaselineRef.current = docRef.current;   // ★ 撤销起点（松手 commit 入栈用，非当前态）
      if (!flyModeRef.current) setControls(false);
      setEngineSortFrozen(viewer, true);
      // ★ 缩放模式基准（松手 commitPanelScale 折算尺寸用）——原 dragging-changed(true) 逻辑迁移
      if (transformModeRef.current === 'scale') {
        const bp = (docRef.current.panels ?? []).find((x) => x.id === panelIdRef.current);
        const bo = (panelDragObjRef.current ?? proxy) as THREE.Object3D;
        panelScaleBaseRef.current = bp ? { w: bp.size.w, h: bp.size.h, sx: bo.scale.x || 1, sy: bo.scale.y || 1 } : null;
      }
      panelDragStartZRef.current = (panelDragObjRef.current ?? proxy).position.z;   // ★ S3.20：Alt 锁 Z 回锚点
      if (!guardRaf) guardRaf = requestAnimationFrame(guardTick);   // ★ S3.16：拖拽期间每帧守卫
      try { (viewer as any).wakeAnimationLoop?.(); } catch { /* ignore */ }
    });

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

    // ★ 2026-10-26：旧 dragging-changed 监听已删除——three r180 不再派发该事件（武装逻辑见上方 mouseDown）。
    // ★ 自愈兜底（与实例 TC 同款）：任何新指针交互开始时若非面板拖拽，强制恢复控制器——
    //   无论哪条异常路径把控制器禁用/漏禁，都不会把「画布卡死」或「拖面板带着相机跑」留给用户。
    const onCanvasPointerDown = () => {
      // ★ Alt 直拖已在 capture 阶段抢先禁用控制器并接管——此处若还恢复控制器会把禁用冲掉，
      //   导致拖拽期间相机仍被 OrbitControls 抢占。故 Alt 直拖进行中直接跳过自愈。
      if (bodyDragRef.current) return;
      if (!panelDraggingRef.current && !flyModeRef.current) {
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
          const s = panelSnapStepRef.current || 0.1;
          anchor = anchor.map((v) => Math.round(v / s) * s) as [number, number, number];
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
        commit((d) => ({ ...d, panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, anchor } : p)) }),
          panelDragBaselineRef.current);
        panelDragBaselineRef.current = null;
      } else {
        // ★ 拖拽预览走「可打断过渡」（2026-10-29，任务#5）：画面真源是 3D 对象本身，
        //   doc 只是旁路读数；紧急 setState 会让 Provider 全量重渲染抢占主线程出画。
        // ★ 2026-11-26 操控性能：预览再降频到 150ms（6.7Hz）——每次写库=一次全编辑重渲染，
        //   30Hz→6.7Hz 砍掉约 4/5 的提交；被拖网格由贴片同步 skip 保护，不会被滞后锚点回拽。
        const nowP = performance.now();
        // ★ 2D 浮层/浮层模式面板：DOM 要靠文档跟手（33ms）；3D 贴片面板：网格是真源，150ms 足够。
        //   DEV 覆盖仅供 A/B 取证。
        const isOverlayDrag = twoDModeRef.current
          || resolvePanelRenderMode(panel.component, docRef.current.data?.overlay?.panelMode ?? 'surface', panel.renderMode) === 'overlay';
        const baseMs = isOverlayDrag ? 33 : 150;
        const minMs = import.meta.env.DEV
          ? ((window as unknown as { __panelPreviewMs?: number }).__panelPreviewMs ?? baseMs)
          : baseMs;
        if (nowP - panelPreviewAtRef.current < minMs) return;
        panelPreviewAtRef.current = nowP;
        // ★ 2026-11-26：代次守卫 —— 迟到的过渡更新不许覆盖松手时的最终 anchor（"松手弹回原位"）。
        const gen = panelDragGenRef.current;
        startTransition(() => silent((d) => (gen !== panelDragGenRef.current
          ? d
          : { ...d, panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, anchor } : p)) })));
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
      commit((d) => ({ ...d, panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, rotationY: Number(yaw.toFixed(1)) } : p)) }),
        panelDragBaselineRef.current);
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
      // ★ 等比：取两轴平均系数，再用统一 helper 在合法域内同收同放
      const { w, h } = proportionalPanelSize(base.w, base.h, (kx + ky) / 2);
      commit((d) => ({ ...d, panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, size: { w, h } } : p)) }),
        panelDragBaselineRef.current);
    };

    let dragRaf = 0;
    let lastWriteAt = 0;
    tc.addEventListener('objectChange', () => {
      viewerRef.current?.requestRender?.();   // ★ 按需渲染：Gizmo 拖拽不改相机位姿，须显式置脏
      if (!panelDraggingRef.current) return;
      if (!guardArmed) guardSnapshot();   // ★ 2026-10-26：真实移动首帧才武装守卫（避免纯点击刷屏 S3.24 自检）
      panelMovedRef.current = true;
      gizmoHitAtRef.current = Date.now();   // ★ 真实拖动才豁免尾部 click（见上方 mouseDown 注释）
      // ★ 2026-11-10：缩放模式**同步**强制等比（不等 rAF，拖拽中始终不出现单轴拉长/压短）
      if (transformModeRef.current === 'scale') {
        const o = (panelDragObjRef.current ?? proxy) as THREE.Object3D;
        const sx = Math.abs(o.scale.x) || 1;
        const sy = Math.abs(o.scale.y) || 1;
        const uni = Math.min(50, Math.max(0.02, Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy));
        if (Math.abs(o.scale.x - uni) > 1e-4 || Math.abs(o.scale.y - uni) > 1e-4) {
          o.scale.x = uni;
          o.scale.y = uni;
        }
        viewerRef.current?.requestRender?.();
        return;
      }
      const now = performance.now();
      if (dragRaf || now - lastWriteAt < DRAG_WRITE_INTERVAL_MS) return;
      lastWriteAt = now;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        const mode = transformModeRef.current;
        if (mode === 'rotate') { draftPanelYaw(); return; }   // 旋转：只记草稿不提交（防每帧重建贴片）
        if (mode === 'scale') return;                          // 缩放：视觉由 mesh.scale 承载，松手一次提交
        writeAnchor(false);
        // 漂移兜底已由 S3.16 的 guardTick（拖拽期间每帧）接管，此处不再重复
      });
    });
    // ★ 2026-10-29：只在真实拖拽结束后补戳。写在 window mouseup 里＝每次画布点击都被自己的豁免吃掉（点不中任何东西）
    tc.addEventListener('mouseUp', () => { if (panelMovedRef.current) gizmoHitAtRef.current = Date.now(); });
    const onUp = () => {
      panelDraggingRef.current = false;
      panelDragAnchorSkipRef.current = null;   // ★ 松手：贴片同步恢复，按终态锚点对齐
      // ★ 2026-11-26：作废本轮未落地的拖拽预览 —— 否则它们可能在下面的 commit 之后落地，
      //   把面板 anchor 写回拖动早期位置（"松手弹回原位"）。
      panelDragGenRef.current += 1;
      if (!flyModeRef.current) setControls(true);
      setEngineSortFrozen(viewer, false);
      guardRestore();   // ★ S3.8：松手兜底（dragging-changed(false) 可能因异常路径丢失）
      guardRelease();   // ★ S3.11：还原阻尼开关 + 解除武装
      if (!panelMovedRef.current) {   // 纯点击不 commit（不污染撤销栈）；草稿一并作废
        panelYawDraftRef.current = null;
        panelScaleBaseRef.current = null;
        panelDragBaselineRef.current = null;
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
      setEngineSortFrozen(viewer, false);   // ★ 卸载时若正拖拽：必须解冻，否则引擎永久停在「不排序」档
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
    // ★ 2026-10-25 用户反馈「标注这里显示 XYZ 坐标了，这种逻辑是否需要」：锚点是**一个点**，
    //   不需要三根轴箭头——只留中心点（拖中心 = 视平面自由平移），外观与"锚点圆点"一致。
    //   ★ 2026-10-29 根修：此前用 showX/showY/showZ=false 达成，实测把中心点连拾取体一起藏了
    //   （three 按名字子串过滤，'XYZ' 含 'X'）→ 锚点根本抓不住、拖不动。改为删对象、开关全开。
    //   重落点能力保留（拖拽写回锚点），三轴视觉噪音不再出现。
    tc.setSpace(editor?.coordSpace ?? 'world');
    tc.setMode('translate');
    const helper = typeof (tc as any).getHelper === 'function'
      ? ((tc as any).getHelper() as THREE.Object3D)
      : (tc as unknown as THREE.Object3D);
    // ★ 与实例 Gizmo 同款精简（单一真源 GIZMO_PLANE_KILL，D6 后保留 XY/XZ 平面手柄）
    stripGizmoPlaneHandles(helper);
    // ★ 标注专属：再把三根轴箭头摘掉，只剩中心自由平移球（见 stripGizmoAxisHandles 注释）
    stripGizmoAxisHandles(helper);
    scene.add(helper);
    noteTcRef.current = tc;
    noteTcHelperRef.current = helper;
    const setControls = (enabled: boolean) => setEngineControlsEnabled(viewer, enabled);
    // ★★ 2026-10-26 修复：three r180 无 dragging-changed，改 mouseDown 武装 + 禁用控制器（与面板 Gizmo 同口径）
    //   ★ 2026-10-29：gizmoHitAtRef 豁免戳改到 objectChange（真实拖动才打），纯点手柄不再吃掉贴片/徽章点选
    tc.addEventListener('mouseDown', () => {
      noteDraggingRef.current = true;
      noteDragBaselineRef.current = docRef.current;   // ★ 撤销起点，非松手时的中途态
      if (!flyModeRef.current) setControls(false);
      setEngineSortFrozen(viewer, true);
      try { (viewer as any).wakeAnimationLoop?.(); } catch { /* ignore */ }
    });

    // ★ S1-8（S-P0-2）：子标注拖拽提交对齐面板/实例五件套
    //   —— silent 预览（不入撤销栈）+ 松手一次 commit + rAF 节流 + window mouseup 兜底 + 纯点击守卫。
    //   修复前 objectChange 每帧直接 updateNote（=commit），一次拖拽冲光 HISTORY_LIMIT=50 撤销栈。
    let dragRaf = 0;
    let lastWriteAt = 0;
    tc.addEventListener('objectChange', () => {
      viewerRef.current?.requestRender?.();   // ★ 按需渲染：Gizmo 拖拽不改相机位姿，须显式置脏
      if (!noteDraggingRef.current) return;
      noteMovedRef.current = true;
      gizmoHitAtRef.current = Date.now();   // ★ 真实拖动才豁免尾部 click（纯点手柄要让位给徽章/贴片点选）
      const now = performance.now();
      if (dragRaf || now - lastWriteAt < DRAG_WRITE_INTERVAL_MS) return;
      lastWriteAt = now;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        const key = noteKeyRef.current;
        if (!key) return;
        const obj = tc.object as THREE.Object3D | null;
        if (!obj) return;
        const local = worldToLocal(key.instanceId, obj.position.clone());
        if (!local) return;
        const anchor: [number, number, number] = [local.x, local.y, local.z];
        // 逐帧紧急写库（不转过渡）：`syncNoteSigns` 会按 doc 锚点重摆徽章，拖拽期没有
        // 「归属让位」闸 ⇒ 迟到的写回会把正被拖的徽章拽回去。写库保持与对象等值才不打架。
        silent((d) => ({
          ...d,
          instances: d.instances.map((it) =>
            it.instanceId === key.instanceId
              ? { ...it, notes: it.notes.map((n) => (n.id === key.noteId ? { ...n, anchor } : n)) }
              : it),
        }));
      });
    });

    // ★ 与面板 Gizmo 同口径：只在真实拖拽结束后补戳（window mouseup 无条件打戳会吞掉每一次画布点击）
    tc.addEventListener('mouseUp', () => { if (noteMovedRef.current) gizmoHitAtRef.current = Date.now(); });
    const onUp = () => {
      noteDraggingRef.current = false;
      if (!flyModeRef.current) setControls(true);
      setEngineSortFrozen(viewer, false);
      if (!noteMovedRef.current) { noteDragBaselineRef.current = null; return; } // 纯点击不 commit（不污染撤销栈）
      noteMovedRef.current = false;
      const key = noteKeyRef.current;
      if (!key) { noteDragBaselineRef.current = null; return; }
      const obj = tc.object as THREE.Object3D | null;
      if (!obj) { noteDragBaselineRef.current = null; return; }
      const local = worldToLocal(key.instanceId, obj.position.clone());
      if (!local) { noteDragBaselineRef.current = null; return; }
      const anchor: [number, number, number] = [local.x, local.y, local.z];
      commit((d) => ({
        ...d,
        instances: d.instances.map((it) =>
          it.instanceId === key.instanceId
            ? { ...it, notes: it.notes.map((n) => (n.id === key.noteId ? { ...n, anchor } : n)) }
            : it),
      }), noteDragBaselineRef.current);
      noteDragBaselineRef.current = null;
    };
    // ★ 与面板/实例对齐：绑 window 而非 canvas —— 松手在画布外/右栏上时 canvas.mouseup 不触发，
    //   会导致拖拽标记卡真（轨道控制器不恢复＝画布卡死不能转）+ 最后一段拖拽不入撤销栈。
    window.addEventListener('mouseup', onUp);

    return () => {
      window.removeEventListener('mouseup', onUp);
      if (dragRaf) cancelAnimationFrame(dragRaf);
      setEngineSortFrozen(viewer, false);   // ★ 拖拽中被卸载：解冻，否则引擎永久停在「不排序」档
      scene.remove(helper);
      try { (tc as any).dispose?.(); } catch { /* ignore */ }
      noteTcRef.current = null;
      noteTcHelperRef.current = null;
    };
  }, [ready, viewerRef, worldToLocal, silent, commit]);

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
    if (cardTcRef.current) { cardTcRef.current.detach(); cardTcRef.current.enabled = false; }
    if (noteTcRef.current) { noteTcRef.current.detach(); noteTcRef.current.enabled = false; }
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
    if (cardTcRef.current) { cardTcRef.current.detach(); cardTcRef.current.enabled = false; }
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

  // ★ 2026-11-14 卡片 Gizmo 创建：移动工具（transformMode='translate'）+ 选中卡片 → XYZ 手柄三维拖拽。
  //   保留三轴箭头 + XY/XZ/YZ 平面手柄（用户要能往深度方向拖），只摘万能旋转球（GIZMO_PLANE_KILL）。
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
    stripGizmoPlaneHandles(helper);
    scene.add(helper);
    const proxy = new THREE.Object3D();   // 坐标载体：位置=卡片世界锚点，不参与渲染
    proxy.visible = false;
    scene.add(proxy);
    cardTcRef.current = tc;
    cardTcHelperRef.current = helper;
    cardProxyRef.current = proxy;
    const setControls = (enabled: boolean) => setEngineControlsEnabled(viewer, enabled);

    tc.addEventListener('mouseDown', () => {
      cardGizmoDraggingRef.current = true;
      cardGizmoBaselineRef.current = docRef.current;   // ★ 撤销起点，非松手时的中途态
      if (!flyModeRef.current) setControls(false);
      setEngineSortFrozen(viewer, true);
      try { (viewer as any).wakeAnimationLoop?.(); } catch { /* ignore */ }
    });

    // ★ 与面板/标注同口径：silent 预览（不入撤销栈）+ 松手一次 commit + rAF 节流 + window mouseup 兜底。
    let dragRaf = 0;
    let lastWriteAt = 0;
    const writeAnchor = (final: boolean) => {
      const id = cardGizmoIdRef.current;
      const obj = tc.object as THREE.Object3D | null;
      if (!id || !obj) return;
      const d = docRef.current;
      const card = cardsOf(d.data).find((c) => c.id === id);
      if (!card) return;
      const inst = card.instanceId ? d.instances.find((i) => i.instanceId === card.instanceId) : null;
      const anchor = worldToInstanceAnchor([obj.position.x, obj.position.y, obj.position.z], inst);
      const patch = (dd: typeof d) => ({ ...dd, data: { ...dd.data, cards: cardsOf(dd.data).map((c) => (c.id === id ? { ...c, anchor } : c)) } });
      if (final) commit(patch, cardGizmoBaselineRef.current);
      else silent(patch);
    };
    tc.addEventListener('objectChange', () => {
      viewerRef.current?.requestRender?.();   // ★ 按需渲染：Gizmo 拖拽不改相机位姿，须显式置脏
      if (!cardGizmoDraggingRef.current) return;
      cardGizmoMovedRef.current = true;
      gizmoHitAtRef.current = Date.now();   // ★ 真实拖动才豁免尾部 click
      const now = performance.now();
      if (dragRaf || now - lastWriteAt < DRAG_WRITE_INTERVAL_MS) return;
      lastWriteAt = now;
      dragRaf = requestAnimationFrame(() => { dragRaf = 0; writeAnchor(false); });
    });
    tc.addEventListener('mouseUp', () => { if (cardGizmoMovedRef.current) gizmoHitAtRef.current = Date.now(); });
    const onUp = () => {
      cardGizmoDraggingRef.current = false;
      if (!flyModeRef.current) setControls(true);
      setEngineSortFrozen(viewer, false);
      if (!cardGizmoMovedRef.current) { cardGizmoBaselineRef.current = null; return; }   // 纯点击不 commit
      cardGizmoMovedRef.current = false;
      writeAnchor(true);
      cardGizmoBaselineRef.current = null;
    };
    window.addEventListener('mouseup', onUp);

    return () => {
      window.removeEventListener('mouseup', onUp);
      if (dragRaf) cancelAnimationFrame(dragRaf);
      setEngineSortFrozen(viewer, false);
      scene.remove(helper);
      scene.remove(proxy);
      try { (tc as any).dispose?.(); } catch { /* ignore */ }
      cardTcRef.current = null;
      cardTcHelperRef.current = null;
      cardProxyRef.current = null;
    };
  }, [ready, viewerRef, worldToInstanceAnchor, silent, commit]);

  // ★ 2026-11-14 卡片 Gizmo 挂载：translate 模式 + 选中卡片 → 挂 XYZ 手柄（与实例/面板/标注四向互斥）。
  //   select 工具的 2D 拖拽（cardDragBegin）保留 —— 拖卡片本身=2D，拖 gizmo 手柄=3D，互不干扰。
  useEffect(() => {
    const tc = cardTcRef.current;
    const proxy = cardProxyRef.current;
    if (!tc || !proxy) return;
    if (!selectedCardId || tool !== 'select' || (transformMode ?? 'translate') !== 'translate') {
      tc.detach();
      if (tcRef.current) tcRef.current.enabled = true;
      if (panelTcRef.current) panelTcRef.current.enabled = true;
      if (noteTcRef.current) noteTcRef.current.enabled = true;
      return;
    }
    if (cardGizmoDraggingRef.current) return;   // 拖拽中不重挂
    // 四向互斥硬闸（enabled=false 让 TransformControls 全部指针 handler 早退，唯一硬闸）
    if (tcRef.current) { tcRef.current.detach(); tcRef.current.enabled = false; }
    if (panelTcRef.current) { panelTcRef.current.detach(); panelTcRef.current.enabled = false; }
    if (noteTcRef.current) { noteTcRef.current.detach(); noteTcRef.current.enabled = false; }
    tcAttachedRef.current = null;
    const card = cardsOf(docRef.current.data).find((c) => c.id === selectedCardId);
    if (!card) { tc.detach(); return; }
    const w = cardWorldAnchor(card, docRef.current.instances);
    proxy.position.set(w[0], w[1], w[2]);
    tc.enabled = true;
    if (tc.object !== proxy) { tc.detach(); tc.attach(proxy); }
    // ★ 2026-11-26：文档变化（2D 拖动落库 / 撤销 / 贴墙改锚点）后手柄必须回到新锚点。
    //   拖拽 Gizmo 自身期间上面的 guard 会早退，不会打断拖拽会话。
  }, [selectedCardId, tool, ready, transformMode, doc.data?.cards]);

  // ★ 海报 / 展签 / 视频 / 子标注的世界坐标回显（2026-10-29 用户要求「这些都应该可以点击选择
  //   位移世界坐标」）：选中即在画布底部 HUD 报「这个贴片/锚点现在在世界哪儿」，拖拽中随
  //   doc 每帧刷新（写 doc 那条路径本来就在跑，不额外加帧）。
  //   ★ 刻意只读：面板 anchor 挂实例时是**实例局部**、标注 anchor 恒为实例局部，可编辑数值
  //   在右栏检查器；画布再开一个写入口 = 同一份位置两个真源，历史上已因此串扰过多次。
  useEffect(() => {
    const put = (w: THREE.Vector3, label: string, attached: boolean) => setOverlayAnchor((prev) => (
      prev && prev.label === label && prev.attached === attached
        && Math.abs(prev.x - w.x) < 1e-4 && Math.abs(prev.y - w.y) < 1e-4 && Math.abs(prev.z - w.z) < 1e-4
        ? prev
        : { x: w.x, y: w.y, z: w.z, label, attached }
    ));
    // 与实例变换 HUD 二选一：点徽章会**同时**选中所属商品，此时 HUD 报的是锚点而不是商品变换
    //（实例 HUD 见下方 `!selectedNoteKey` 条件，两块 HUD 同位叠加会糊成一片）。
    if (tool !== 'select' || !ready || (!selectedNoteKey && selectedId)) { setOverlayAnchor(null); return; }
    if (selectedNoteKey) {
      const ci = selectedNoteKey.indexOf(':');
      const inst = doc.instances.find((it) => it.instanceId === selectedNoteKey.slice(0, ci));
      const note = inst?.notes.find((n) => n.id === selectedNoteKey.slice(ci + 1));
      const obj = getNoteObject3D(selectedNoteKey);
      if (!obj) { setOverlayAnchor(null); return; }
      put(obj.getWorldPosition(new THREE.Vector3()), `展签「${note?.title ?? ''}」锚点`, true);
      return;
    }
    if (!selectedPanelId) { setOverlayAnchor(null); return; }
    const panel = (doc.panels ?? []).find((p) => p.id === selectedPanelId);
    const obj = getPanelObject(selectedPanelId);
    if (!panel || !obj) { setOverlayAnchor(null); return; }
    put(obj.getWorldPosition(new THREE.Vector3()), panel.title || PANEL_COMPONENT_LABEL[panel.component], !!panel.instanceId);
  }, [tool, ready, selectedId, selectedNoteKey, selectedPanelId, doc, getNoteObject3D, getPanelObject]);

  const room = doc.room;
  /** ★ 环绕范围（2026-11-09）：文档真源 → 渲染器约束 + 地面范围线 */
  const orbitBound = useMemo(() => orbitBoundOf(doc.data), [doc.data?.orbitBound]);

  /**
   * 范围线：floorY+0.02 画边界（**多边形优先**，否则圆）；设了高度上限再在天花处画一圈淡线。
   * 隐藏（show=false）时只关线、**不解除约束**（作者可临时看图）。
   */
  useEffect(() => {
    const scene = viewerRef.current?.getScene?.();
    if (!scene || !ready) return;
    const disposeByName = (name: string) => {
      const old = scene.getObjectByName(name);
      if (!old) return;
      scene.remove(old);
      const g = (old as THREE.Line).geometry;
      const m = (old as THREE.Line).material;
      g?.dispose?.();
      (Array.isArray(m) ? m : [m]).forEach((mm) => (mm as THREE.Material)?.dispose?.());
    };
    disposeByName('orbit-bound-ring');
    disposeByName('orbit-bound-ceiling');
    if (!orbitBound || orbitBound.show === false) return;
    const y = (orbitBound.floorY ?? 0) + 0.02;

    /** 边界点列：多边形优先（长走廊），否则圆 */
    const outline = (): THREE.Vector3[] => {
      const pts: THREE.Vector3[] = [];
      const ring = orbitBound.ring && orbitBound.ring.length >= 3 ? orbitBound.ring : null;
      if (ring) {
        for (const [x, z] of ring) pts.push(new THREE.Vector3(x, y, z));
        pts.push(pts[0].clone()); // 闭合
      } else {
        const N = 128;
        for (let i = 0; i <= N; i += 1) {
          const a = (i / N) * Math.PI * 2;
          pts.push(new THREE.Vector3(orbitBound.center[0] + Math.cos(a) * orbitBound.radius, y, orbitBound.center[1] + Math.sin(a) * orbitBound.radius));
        }
      }
      return pts;
    };

    const geo = new THREE.BufferGeometry().setFromPoints(outline());
    const mat = new THREE.LineDashedMaterial({ color: 0x60a5fa, dashSize: 0.28, gapSize: 0.18, transparent: true, opacity: 0.85, depthWrite: false });
    const line = new THREE.Line(geo, mat);
    line.name = 'orbit-bound-ring';
    line.computeLineDistances();
    scene.add(line);

    // ★ 高度上限也画出来（天花一圈更淡）：作者一眼看到"镜头上限在哪"
    let ceilGeo: THREE.BufferGeometry | null = null;
    let ceilMat: THREE.LineDashedMaterial | null = null;
    if (typeof orbitBound.maxY === 'number' && Number.isFinite(orbitBound.maxY) && orbitBound.maxY > (orbitBound.floorY ?? 0) + 0.5) {
      const y2 = orbitBound.maxY - 0.02;
      const pts2 = outline().map((v) => new THREE.Vector3(v.x, y2, v.z));
      ceilGeo = new THREE.BufferGeometry().setFromPoints(pts2);
      ceilMat = new THREE.LineDashedMaterial({ color: 0x60a5fa, dashSize: 0.2, gapSize: 0.3, transparent: true, opacity: 0.35, depthWrite: false });
      const ceil = new THREE.Line(ceilGeo, ceilMat);
      ceil.name = 'orbit-bound-ceiling';
      ceil.computeLineDistances();
      scene.add(ceil);
    }
    viewerRef.current?.requestRender?.();
    return () => {
      scene.remove(line);
      geo.dispose();
      mat.dispose();
      if (ceilGeo) ceilGeo.dispose();
      if (ceilMat) ceilMat.dispose();
    };
  }, [orbitBound, ready, viewerRef]);

  /** 描点草稿：虚线折线 + 每个点一个屏幕恒定大小的小方块（贴地可见） */
  useEffect(() => {
    const scene = viewerRef.current?.getScene?.();
    if (!scene || !ready) return;
    const dispose = (name: string) => {
      const old = scene.getObjectByName(name);
      if (!old) return;
      scene.remove(old);
      const g = (old as THREE.Line).geometry;
      const m = (old as THREE.Line).material;
      g?.dispose?.();
      (Array.isArray(m) ? m : [m]).forEach((mm) => (mm as THREE.Material)?.dispose?.());
    };
    dispose('orbit-draft-line');
    dispose('orbit-draft-pts');
    const pts = orbitDraft ?? [];
    if (pts.length < 1) { viewerRef.current?.requestRender?.(); return; }
    const y = (orbitFloorY ?? orbitBound?.floorY ?? 0) + 0.04;
    const vecs = pts.map(([x, z]) => new THREE.Vector3(x, y, z));
    const geo = new THREE.BufferGeometry().setFromPoints(vecs.length > 1 ? vecs : [vecs[0], vecs[0].clone()]);
    const mat = new THREE.LineDashedMaterial({ color: 0x93c5fd, dashSize: 0.2, gapSize: 0.12, transparent: true, opacity: 0.95, depthWrite: false });
    const line = new THREE.Line(geo, mat);
    line.name = 'orbit-draft-line';
    line.computeLineDistances();
    scene.add(line);
    const ptGeo = new THREE.BufferGeometry().setFromPoints(vecs);
    const ptMat = new THREE.PointsMaterial({ color: 0x60a5fa, size: 8, sizeAttenuation: false, depthWrite: false, depthTest: false });
    const pointsObj = new THREE.Points(ptGeo, ptMat);
    pointsObj.name = 'orbit-draft-pts';
    scene.add(pointsObj);
    viewerRef.current?.requestRender?.();
    return () => {
      scene.remove(line); geo.dispose(); mat.dispose();
      scene.remove(pointsObj); ptGeo.dispose(); ptMat.dispose();
    };
  }, [orbitDraft, orbitFloorY, orbitBound?.floorY, ready, viewerRef]);

  /** 描点模式：点画布 = 与地面 y=floorY 求交，回传 XZ（capture 阶段拦下 OrbitControls 的拖拽） */
  useEffect(() => {
    if (!orbitPickMode || !onOrbitFloorPick) return;
    const el = stageRef.current;
    if (!el) return;
    let lastPickAt = 0;
    const onDown = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      // ★ 双击完成时，第二次 pointerdown 不应再落一个点（260ms 内视为同一次操作）
      const nowPick = performance.now();
      if (nowPick - lastPickAt < 260) return;
      lastPickAt = nowPick;
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (!cam) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const ndc = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, cam);
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(orbitFloorY ?? 0));
      const hit = new THREE.Vector3();
      if (!ray.ray.intersectPlane(plane, hit)) {
        if (import.meta.env.DEV) console.info('[orbitPick] miss plane', { floorY: orbitFloorY, ndc: [ndc.x, ndc.y] });
        return;
      }
      if (import.meta.env.DEV) console.info('[orbitPick] hit', +hit.x.toFixed(2), +hit.z.toFixed(2));
      ev.stopPropagation();
      ev.preventDefault();
      onOrbitFloorPick([+hit.x.toFixed(2), +hit.z.toFixed(2)]);
    };
    const onDbl = (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      onOrbitFinish?.();
    };
    el.addEventListener('pointerdown', onDown, true);
    el.addEventListener('dblclick', onDbl, true);
    return () => {
      el.removeEventListener('pointerdown', onDown, true);
      el.removeEventListener('dblclick', onDbl, true);
    };
  }, [orbitPickMode, orbitFloorY, onOrbitFloorPick, onOrbitFinish]);

  /**
   * ★ 底模最终朝向 = **模型库校正（modelTransform）∘ 用户覆盖（overrideTransform）**。

  /**
   * ★ 底模最终朝向 = **模型库校正（modelTransform）∘ 用户覆盖（overrideTransform）**。
   *   旧写法 `override ?? modelTransform` 是覆盖：按「倒立校正」会把库里任意欧拉角的校正整块丢掉
   *   （用户实测：库里调好的模型一进来/一校正就歪）。现改为复合，override 视为世界系二次修正。
   */
  const effectiveRoomTransform = useMemo(() => {
    // 高斯族且库里没写 modelTransform ⇒ 与生产同款兜底 Z 轴 180°（否则"海报正、进来倒立"）
    const fmt = String(room?.model.format || '').toLowerCase();
    const isGaussian = ['spz', 'ply', 'splat', 'ksplat', 'rad', 'sog'].includes(fmt);
    const base = room?.model.modelTransform ?? (isGaussian ? { rotation: [0, 0, Math.PI] as [number, number, number] } : undefined);
    return composeModelTransforms(base, room?.overrideTransform) ?? base;
  }, [room?.model.modelTransform, room?.model.format, room?.overrideTransform]);

  /**
   * ★ 文档默认机位 → 引擎「自定义机位」（2026-11-09）：
   *   引擎见到 customCameraConfig 就**跳过全部智能取景**（含流式底模 30% 的骨架早取景），
   *   这正是"模型库调好的镜头在编辑器里被飞走"的根因。引用必须稳定：只在机位数值变化时新建。
   */
  const docCameraCfg = useMemo(() => {
    const c = room?.defaultCamera;
    if (!c) return null;
    return {
      position: [c.position[0], c.position[1], c.position[2]] as [number, number, number],
      target: [c.target[0], c.target[1], c.target[2]] as [number, number, number],
      zoom: c.zoom ?? 1,
    };
  }, [
    room?.defaultCamera?.position?.[0], room?.defaultCamera?.position?.[1], room?.defaultCamera?.position?.[2],
    room?.defaultCamera?.target?.[0], room?.defaultCamera?.target?.[1], room?.defaultCamera?.target?.[2],
    room?.defaultCamera?.zoom,
  ]);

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
    // ★ 底模正被拖时让位给对象本身（同实例侧 isTransformOwner 语义）：
    //   迟到的 doc 写回会把底模拽回一帧前 = 拖拽"回跳"。松手后归属清空，等值写回无副作用。
    if (isTransformOwner(ROOM_SELECTION_ID)) return;
    applyInstanceTransform(wrapper, room.transform, null);
    // ★ 2026-11-09（用户：改底模坐标"没反应"）：数值输入只改 doc，按需渲染要显式补一帧才会看见
    viewerRef.current?.requestRender?.();
  }, [room?.transform, ready, isTransformOwner, viewerRef]);   // eslint-disable-line react-hooks/exhaustive-deps

  // ★ 加载完成后应用**已记录的默认机位**：机位一旦记录就该停在这个位置，
  //   而不是让引擎自动取景（用户实测："机位已经确定了，就应该在这个位置"）。
  const camAppliedRef = useRef<string | null>(null);
  /**
   * ★ 2026-11-12：默认机位有 0/400/1500/2800ms 四次"压制补丁"（压引擎的自动取景）。
   *   风险：用户刚进场景就动相机（滚轮/拖拽）时，后续补丁会把手动视角覆盖掉。
   *   加"用户已动过相机"闸门：任一次 wheel/pointerdown 之后，后续压制一律让位。
   *   （本机探针里 CDP 的 trusted 滚轮不驱动 three OrbitControls，无法直接复现该竞态；
   *     闸门属防御性修复，不影响正常加载时的机位还原。）
   */
  const camUserTouchedRef = useRef(false);
  useEffect(() => {
    const cam = room?.defaultCamera;
    const key = `${room?.model.url ?? ''}|${cam ? cam.position.join(',') : 'none'}|${cam?.fov ?? ''}`;
    if (!ready || !cam || camAppliedRef.current === key) return;
    camAppliedRef.current = key;
    // ★ 2026-11-13（注入式复现·真凶）：这里原先每跑一次就 `touched=false`。
    //   文档/机位对象身份在加载后还会被同步刷新 ⇒ effect 重跑 ⇒ 用户刚飞到的机位被 0ms apply 打回。
    //   现改为**只在换底模时**复位（见下方按 url 的 effect），重跑不再清掉"用户已接管"。
    const apply = () => {
      if (import.meta.env.DEV) console.info('[cam-apply] touched=', camUserTouchedRef.current, 'at', Math.round(performance.now()));
      if (camUserTouchedRef.current) return; // 用户自己接管了镜头 → 压制补丁让位
      try {
        viewerRef.current?.loadCameraConfig({ position: cam.position, target: cam.target, zoom: cam.zoom ?? 1 });
        // ★ 2026-11-09：模型库快照的 fov（常见 75）必须一并还原；只给 pos/target 会按默认 50 取景 ⇒
        //   用户看到"模型萎缩成一团/贴脸"。fov 直接写相机并补一帧。
        // ★ fov：快照里有就用；老场景只有 pos/target（无 fov）→ 回落到模型库快照的 fov（常见 75）。
        //   否则默认 50 会把画面"怼近裁掉一半"（用户实测：模型萎缩成一团）。
        const modelFov = cameraPoseFromModel(room?.model as never)?.fov;
        const fovToUse = typeof cam.fov === 'number' && Number.isFinite(cam.fov) ? cam.fov : modelFov;
        if (typeof fovToUse === 'number' && Number.isFinite(fovToUse)) {
          const c = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
          if (c) {
            c.fov = fovToUse;
            c.updateProjectionMatrix();
            viewerRef.current?.getOrbitControls?.()?.update();
            viewerRef.current?.requestRender?.();
          }
        }
        console.info('[SceneCanvas] 已应用默认机位', { position: cam.position, target: cam.target, fov: cam.fov });
      } catch { /* 机位应用失败不阻断编辑 */ }
    };
    const canvasEl = stageRef.current?.querySelector('canvas') ?? null;
    const markTouched = () => { camUserTouchedRef.current = true; };
    canvasEl?.addEventListener('wheel', markTouched, { capture: true, passive: true });
    canvasEl?.addEventListener('pointerdown', markTouched, { capture: true });
    apply();
    // 引擎可能在 onLoadComplete 之后自行取景，稍后压一次确保生效
    const t = setTimeout(apply, 400);
    // ★ 2026-11-09：资产级 modelTransform 自愈是**加载后**才落进文档的，Base3DViewer 的
    //   「变换变更 → 智能居中」会在那之后把相机再拽走一次（实测：文档机位 (-5.13,1.82,-16.36)
    //   vs 实机 (-3.14,1.38,-8.28) ⇒ 画面只剩几颗点）。这里补两次压制，晚于那次 refit。
    const t2 = setTimeout(apply, 1500);
    const t3 = setTimeout(apply, 2800);
    return () => {
      clearTimeout(t); clearTimeout(t2); clearTimeout(t3);
      canvasEl?.removeEventListener('wheel', markTouched, true);
      canvasEl?.removeEventListener('pointerdown', markTouched, true);
    };
  }, [ready, room?.defaultCamera, room?.model.url, viewerRef, stageRef]);

  /**
   * ★ 2026-11-09：fov 单独同步。默认机位的主 effect 受 `ready` 闸门与 key 去重影响，
   *   老场景补 fov（75）后不一定触发相机更新 —— 这里只要"文档里的 fov ≠ 相机 fov"就同步一次，
   *   与机位平移/朝向互不干扰（幂等，数值相等直接返回）。
   */
  useEffect(() => {
    const f = room?.defaultCamera?.fov;
    if (typeof f !== 'number' || !Number.isFinite(f)) return;
    const apply = () => {
      const c = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (!c || Math.abs((c.fov ?? 0) - f) < 1e-3) return;
      c.fov = f;
      c.updateProjectionMatrix();
      viewerRef.current?.getOrbitControls?.()?.update();
      viewerRef.current?.requestRender?.();
    };
    // 引擎 onLoadComplete 后还会做一次自动取景（会覆盖 fov）→ 立即与稍后各压一次
    apply();
    const t1 = window.setTimeout(apply, 600);
    const t2 = window.setTimeout(apply, 1800);
    return () => { window.clearTimeout(t1); window.clearTimeout(t2); };
  }, [room?.defaultCamera?.fov, ready, viewerRef]);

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
    // ★★ 2026-10-25 修复「视角速度选慢了拖拽还是快」的直接原因：
    //   旧写法 `const oc = ...; if (!oc) return;` —— 首次执行时若 OrbitControls 还没建好
    //   （Viewer 未挂载/刚换底模），**直接放弃且不再重试**；而 deps 里的 ready 要等底模加载完
    //   才翻转 ⇒ 灵敏度长期停留在 Base3DViewer 的默认值 1.0（比慢档 0.275 快 3.6 倍）。
    //   探针实测（`node tests/probe.mjs --cam-drag`）打印 rotateSpeed=1 即此 bug。
    //   改为 rAF 重试直到拿到控制器（≤3s），保证档位一定盖上去。
    let raf = 0;
    let tries = 0;
    const f = editor.sensLevel === 'low' ? 0.5 : editor.sensLevel === 'mid' ? 1 : 1.8;
    const apply = () => {
      const oc = viewerRef.current?.getOrbitControls?.();
      if (!oc) {
        if (tries++ < 180) raf = requestAnimationFrame(apply);   // ≈3s 内持续重试
        return;
      }
      // three 的旋转角 = 360°×dx/clientHeight×rotateSpeed ⇒ 要恒等于官方 0.3°/px，
      // rotateSpeed 必须随画布高度换算（编辑器实测 850px 高 ⇒ 0.708，写死 0.9 快 27%）
      const h = oc.domElement?.clientHeight || 1080;
      oc.rotateSpeed = (ORBIT_DEG_PER_PX * h) / 360 * f;
      oc.panSpeed = CAM_SPEED_BASE.pan * f;
      oc.zoomSpeed = CAM_SPEED_BASE.zoom * f;
    };
    apply();
    return () => cancelAnimationFrame(raf);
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
      message.warning(tf('3D 视图尚未就绪'));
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
      message.info(tf('当前没有可俯瞰的内容（先添加航点或选择底模）'));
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
    // ★★ 2026-10-26 修复「视角速度选慢了还是快」：
    //   旧写法在换底模（room?.model.url 变化）时把 `oc.rotateSpeed` 重置回 CAM_SPEED_BASE.rotate（=中档 0.55）。
    //   而灵敏度 effect（约 1722 行）依赖同样含 url，且**声明顺序在其之前** → 它先设 0.275(慢)，
    //   此处再覆盖回 0.55 → 用户存的「慢」被悄悄吞成「中」，再点「慢」因 state 已 low 不重跑 → 永远改不过来。
    //   现删除此处重置：灵敏度 effect 是 rotateSpeed 的唯一权威（挂载/换底模/ready/sensLevel 变化都会重设，
    //   且自带 rAF 重试拿 oc），不存在 1.0 默认速度残留窗口（子组件 initScene 先于父组件 effect 执行，oc 已就绪）。
    tcAttachedRef.current = null; // 允许在新的模型对象上重挂 Gizmo
    setLiveCoords(null);
  }, [room?.model.url]);

  // ★ S1-7（S-P0-1）：场景安全域改为「底模就绪后」标定（修复"安全域是死的"）。
  //   旧写法在上方 [room?.model.url] effect 内、底模未加载完（getModel() 为空）时取盒 → 安全域恒 null → 钳制恒回退 ±2000；
  //   即便取到，对高斯 `Box3.setFromObject` 给出退化盒（如 828×23×808），钳制反而比 ±2000 兜底更离谱。
  //   现改为：底模 ready 后取盒；高斯族 setFromObject 退化 → 不写入（保留 ±2000 兜底，绝不写不可信盒）；
  //   GLB 等可靠模型 → setFromObject 真实盒 + isUsableBox 校验后写入。换底模/未就绪先清空旧域，避免用旧域钳制新房间。
  useEffect(() => {
    if (!ready) {
      sceneBoundsRef.current = null; // 换底模/未就绪：清掉旧房间 bounds
      return;
    }
    try {
      const m = viewerRef.current?.getModel?.();
      if (!m || isGaussianObject(m)) {
        sceneBoundsRef.current = null; // 高斯族取盒退化 → 不写入，保留 ±2000 兜底
        return;
      }
      const box = new THREE.Box3().setFromObject(m);
      if (box.isEmpty()) {
        sceneBoundsRef.current = null; // 取不到真实几何 → 保留 ±2000 兜底
        return;
      }
      if (isUsableBox(box)) {
        sceneBoundsRef.current = {
          min: [box.min.x, box.min.y, box.min.z],
          max: [box.max.x, box.max.y, box.max.z],
        };
      } else {
        sceneBoundsRef.current = null; // 退化盒不可信 → 回退 ±2000
      }
    } catch {
      sceneBoundsRef.current = null; // 取盒失败：保留 ±2000 兜底
    }
  }, [ready, room?.model.url]);

  // ★ 2026-10-25 高斯底模「拾取分位数盒」：供单击改方位 / 双击拉近取「≈表面点」。
  //   与安全域（对高斯恒 null）语义分开：这里只服务拾取，绝不做钳制。网格底模不需要（直接用 sceneBoundsRef）。
  useEffect(() => {
    if (!ready) { roomGaussianBoundsRef.current = null; return; }
    try {
      const m = viewerRef.current?.getModel?.() as THREE.Object3D | null;
      if (!m || !isGaussianObject(m)) { roomGaussianBoundsRef.current = null; return; }
      const local = SmartCenteringEngine.sampleSplatBounds(m as unknown as SplatMesh);
      if (local && !local.isEmpty()) {
        m.updateWorldMatrix(true, false); // 含全部父级（wrapper 的 room.transform）→ matrixWorld 现算最新
        local.applyMatrix4(m.matrixWorld); // splat 中心是模型局部坐标 → 转世界坐标
        roomGaussianBoundsRef.current = local;
      } else {
        roomGaussianBoundsRef.current = null;
      }
    } catch {
      roomGaussianBoundsRef.current = null; // 采样失败 → 单击/双击退回旧兜底
    }
  }, [ready, room?.model.url]);

  /**
   * ★ 稳健包围盒（2026-11-09）：扫描模型常有少量"飞点"（窗外/楼梯/穿模），
   *   直接 getBoundingBox / 抽样都会把它们算进去 —— 实测好八连展馆：bbox 35×30×35m，
   *   而真实三层展厅只有 ~20×12×3m；于是自动圈巨大、地面 -22m、高度上限对不上模型。
   *   做法：**按分位数取 0.5%~99.5%**（抽样 ~2 万点），得到与主体一致的包围盒。
   */
  const robustRoomBoundsRef = useRef<THREE.Box3 | null>(null);
  useEffect(() => {
    robustRoomBoundsRef.current = null;
    if (!ready) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      try {
        const m = viewerRef.current?.getModel?.() as unknown as {
          forEachSplat?: (cb: (i: number, c: THREE.Vector3) => void) => void;
          packedSplats?: { numSplats?: number };
          updateWorldMatrix?: (a: boolean, b: boolean) => void;
          matrixWorld?: THREE.Matrix4;
        } | null;
        if (!m?.forEachSplat) return;
        const total = Number(m.packedSplats?.numSplats ?? 0) || 0;
        const stride = total > 0 ? Math.max(1, Math.floor(total / 20000)) : 1;
        const xs: number[] = []; const ys: number[] = []; const zs: number[] = [];
        m.forEachSplat((i, c) => {
          if (i % stride !== 0) return;
          xs.push(c.x); ys.push(c.y); zs.push(c.z);
        });
        if (xs.length < 200) return;
        const q = (arr: number[], p: number) => {
          const s2 = [...arr].sort((a, b) => a - b);
          return s2[Math.min(s2.length - 1, Math.max(0, Math.floor(s2.length * p)))];
        };
        const box = new THREE.Box3(
          new THREE.Vector3(q(xs, 0.005), q(ys, 0.005), q(zs, 0.005)),
          new THREE.Vector3(q(xs, 0.995), q(ys, 0.995), q(zs, 0.995)),
        );
        m.updateWorldMatrix?.(true, false);
        if (m.matrixWorld) box.applyMatrix4(m.matrixWorld);
        if (!cancelled && !box.isEmpty()) robustRoomBoundsRef.current = box;
      } catch { /* 抽样失败：回退精确盒/抽样盒 */ }
    }, 800);
    return () => { cancelled = true; window.clearTimeout(t); };
  // ★ 方向被纠正（倒立校正 / 覆写）后，世界包围盒要重算 —— 否则圈/高度还停在翻转前的坐标
  }, [ready, room?.model.url, room?.overrideTransform, room?.model.modelTransform, viewerRef]);

  /** 底模包围盒取用器（环绕范围面板专用；与拾取同一真源，兜底顺序见类型注释） */
  const boundsSrcRef = useRef('');
  /** 就绪时刻：稳健分位盒通常 +800ms 才出，之前先别把"含飞点的精确盒"当房间尺寸 */
  const boundsReadyAtRef = useRef(0);
  useEffect(() => { if (ready) boundsReadyAtRef.current = performance.now(); }, [ready]);
  useEffect(() => {
    if (!roomBoundsRef) return;
    roomBoundsRef.current = () => {
      // ① 稳健分位盒（剔除飞点；圈/高度与"真实房间"对齐）
      const rb = robustRoomBoundsRef.current;
      if (rb && !rb.isEmpty()) {
        const c = rb.getCenter(new THREE.Vector3());
        const sz = rb.getSize(new THREE.Vector3());
        boundsSrcRef.current = 'robust';
        return { center: [c.x, c.y, c.z] as [number, number, number], size: [sz.x, sz.y, sz.z] as [number, number, number], minY: rb.min.y };
      }
      // ★ 2026-11-13：能抽样（forEachSplat）的底模，就绪后 3s 内若稳健盒还没出来，
      //   宁可不给尺寸（消费者走缺省），也不返回**含飞点**的精确盒（实测同一场景 16.71 vs 5.17）。
      //   3s 后仍没有稳健盒（模型点太少等）→ 照旧走下面的兜底，避免"永远没有包围盒"。
      if (!rb) {
        const m0 = viewerRef.current?.getModel?.() as { forEachSplat?: unknown } | null;
        const canRobust = !!m0 && typeof m0.forEachSplat === 'function';
        if (canRobust && performance.now() - boundsReadyAtRef.current < 3000) {
          boundsSrcRef.current = 'warmup';
          return null;
        }
      }
      /**
       * ② 精确盒（SplatMesh.getBoundingBox）——含飞点，仅当稳健盒未就绪时用：
       *   旧的 `sampleSplatBounds` 是抽样，实测同一模型两次进场景可差 10m（27×16 vs 27×27），
       *   自动圈/高度会跟着乱跳 —— 用户看到的就是"圈和高度对不上模型"。
       */
      try {
        const m = viewerRef.current?.getModel?.() as unknown as { getBoundingBox?: (c?: boolean) => THREE.Box3; matrixWorld?: THREE.Matrix4; updateWorldMatrix?: (a: boolean, b: boolean) => void } | null;
        if (m && typeof m.getBoundingBox === 'function' && m.matrixWorld) {
          const local = m.getBoundingBox(true);
          if (local && !local.isEmpty()) {
            m.updateWorldMatrix?.(true, false);
            const box = local.clone().applyMatrix4(m.matrixWorld);
            const c = box.getCenter(new THREE.Vector3());
            const sz = box.getSize(new THREE.Vector3());
            return { center: [c.x, c.y, c.z] as [number, number, number], size: [sz.x, sz.y, sz.z] as [number, number, number], minY: box.min.y };
          }
        }
      } catch { /* fallback 到抽样 */ }
      const b = roomGaussianBoundsRef.current;
      if (b && !b.isEmpty()) {
        const c = b.getCenter(new THREE.Vector3());
        const sz = b.getSize(new THREE.Vector3());
        boundsSrcRef.current = 'gaussian';
        return { center: [c.x, c.y, c.z] as [number, number, number], size: [sz.x, sz.y, sz.z] as [number, number, number], minY: b.min.y };
      }
      const sb = sceneBoundsRef.current;
      if (sb) {
        const c: [number, number, number] = [(sb.min[0] + sb.max[0]) / 2, (sb.min[1] + sb.max[1]) / 2, (sb.min[2] + sb.max[2]) / 2];
        const sz: [number, number, number] = [sb.max[0] - sb.min[0], sb.max[1] - sb.min[1], sb.max[2] - sb.min[2]];
        boundsSrcRef.current = 'scene';
        return { center: c, size: sz, minY: sb.min[1] };
      }
      try {
        const m = viewerRef.current?.getModel?.();
        if (!m) return null;
        const box = new THREE.Box3().setFromObject(m);
        if (box.isEmpty()) return null;
        const c = box.getCenter(new THREE.Vector3());
        const sz = box.getSize(new THREE.Vector3());
        boundsSrcRef.current = 'object';
        return { center: [c.x, c.y, c.z] as [number, number, number], size: [sz.x, sz.y, sz.z] as [number, number, number], minY: box.min.y };
      } catch { return null; }
    };
    return () => { if (roomBoundsRef) roomBoundsRef.current = null; };
  }, [roomBoundsRef, ready, room?.model.url]);

  // ★ 2026-10-27 取证结论（勿再踩）：
  //   ① 高斯底模的 GPU 深度拾取**完全不可用**：3DGS 半透明混合关闭深度写入 ⇒
  //      pickPoint / pickPointNear 在底模上恒 null（固定相机 6/6 全 MISS）。
  //      偶发"命中"实为命中商品/面板等网格物体，不是底模。
  //   ② roomGaussianBoundsRef（分位数盒）**与可见表面严重错位**：实测真实地面 Y≈2，
  //      而盒 Y∈[-39,43]、X∈[-260,328]、Z∈[-378,97]，相机视线在触盒前已掉出 Y 范围
  //      ⇒ 用它求交会「落点埋地 / 双击乱飞」。故**拾取不认盒**，盒仅供相机钳制。
  //   ⇒ 落点/对焦的正确路径 = 下方「点云体素索引 + 射线步进」。

  /**
   * 构建（或复用）底模点云体素索引。采样 ≤10 万个 splat centers（世界坐标），
   * 体素边长 = 场景最大边 / 512（大场景约 1~2m），用哈希 Set 记录占用体素。
   */
  const ensureRoomSplatIndex = useCallback(() => {
    const urlKey = room?.model.url ?? '';
    const cur = roomSplatIndexRef.current;
    if (cur && cur.key === urlKey) return cur;
    try {
      // ★ 底模常为「流式 PCSOGS」（本场景 = 1.9GB 流式 ply，走 meta.json + Spark 流式管线）：
      //   这类模型**不会写入 modelRef**，故 getModel() 恒 null（项目已知坑：安全域/分位数盒
      //   恒空即由此而来）。改为：优先 getModel()，否则遍历 splatHost（SparkRenderer/Scene）
      //   找到场景里真实存在的高斯对象。
      const direct = viewerRef.current?.getModel?.() as THREE.Object3D | null;
      let m: THREE.Object3D | null = direct && isGaussianObject(direct) ? direct : null;
      if (!m) {
        // 商品也挂在同一 splatHost 上 ⇒ 必须先排除商品（含其子孙），否则会把
        // 「彩虹蝴蝶」这类小商品误当底模（实测其盒仅 1.8×1.6×0.4m）。
        const instSet = new Set<THREE.Object3D>();
        for (const inst of doc.instances) {
          const o = getObject3D(inst.instanceId);
          if (o) o.traverse((c) => instSet.add(c));
        }
        const cands: THREE.Object3D[] = [];
        const host = viewerRef.current?.getSplatHost?.();
        host?.traverse?.((o) => {
          if (isGaussianObject(o as THREE.Object3D) && !instSet.has(o)) cands.push(o as THREE.Object3D);
        });
        // 底模规模远大于任一商品 ⇒ 取已加载 splat 数最多者
        let best = -1;
        for (const c of cands) {
          const n = (c as unknown as { packedSplats?: { getNumSplats(): number } }).packedSplats?.getNumSplats?.() ?? 0;
          if (n > best) { best = n; m = c; }
        }
        if (SC_DIAG) {
          console.log('[wb:splat-idx] candidates=', cands.length,
            '| splatCounts=', cands.map((c) => (c as unknown as { packedSplats?: { getNumSplats(): number } }).packedSplats?.getNumSplats?.() ?? 0),
            '| excludedInstances=', instSet.size, '| picked=', best);
        }
      }
      if (SC_DIAG) {
        console.log('[wb:splat-idx] enter | getModel=', direct ? direct.type : 'null',
          '| hasPackedSplats=', !!(m as unknown as { packedSplats?: unknown })?.packedSplats,
          '| roomUrl=', urlKey.slice(-28));
      }
      // ★ 2026-11-12：Points 类底模（SOG/点云直出）没有 packedSplats，但 geometry 有顶点坐标
      //   ⇒ 也允许建索引（否则落点/贴墙对这类底模整条链路失效，只剩"面向相机"）。
      if (!m && direct && (direct as THREE.Points).geometry?.getAttribute?.('position')) m = direct;
      if (!m) return null;
      const packed = (m as unknown as {
        packedSplats?: { getNumSplats(): number; getSplat(i: number): { center: THREE.Vector3 } };
      }).packedSplats;
      /**
       * ★ 2026-11-12 实测：部分底模（如 SOG `model.sog`）Spark 加载成 **THREE.Points**
       *   （userData.kind='mesh'，无 packedSplats）⇒ 旧索引直接放弃，落点/贴墙全退化成"面向相机"。
       *   这里补第二条源：Points.geometry.position 采样，后面体素/邻域网格/PCA 全流程共用。
       */
      const _v0 = new THREE.Vector3();
      const posAttr = !(packed && (packed.getNumSplats?.() ?? 0) > 0)
        ? (m as THREE.Points).geometry?.getAttribute?.('position')
        : null;
      const source: { total: number; at: (i: number) => THREE.Vector3 } | null =
        packed && (packed.getNumSplats?.() ?? 0) > 0
          ? { total: packed.getNumSplats(), at: (i) => _v0.copy(packed.getSplat(i).center) }
          : posAttr && posAttr.count > 0
            ? { total: posAttr.count, at: (i) => _v0.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)) }
            : null;
      if (!source) {
        if (SC_DIAG) console.log('[wb:splat-idx] no point source | packed=', !!packed, '| posAttr=', !!posAttr);
        return null;
      }
      const total = source.total;
      // ★ 流式底模会持续追加 splat（本场景 259 万点）：已建索引若点数增长 >25% 则重建，
      //   否则会一直用「刚加载那一小撮点」的残缺索引（落点大面积落空）。
      if (cur && cur.total > 0 && total <= cur.total * 1.25) {
        if (SC_DIAG) console.log('[wb:splat-idx] reuse | pts=', cur.total, '→', total);
        return cur;
      }
      const MAX = 300000;
      const step = Math.max(1, Math.floor(total / MAX));
      const v = new THREE.Vector3();
      const pts: THREE.Vector3[] = [];
      const box = new THREE.Box3();
      for (let i = 0; i < total; i += step) {
        v.copy(source.at(i));
        if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
          pts.push(v.clone());
          box.expandByPoint(v);
        }
      }
      if (!pts.length || box.isEmpty()) return null;
      m.updateWorldMatrix(true, false);
      const mm = m.matrixWorld;
      for (const p of pts) p.applyMatrix4(mm);
      box.applyMatrix4(mm);
      // ★ 2026-11-10：点集平铺存下来（贴墙法线的采样源），与体素索引同寿命
      const flat = new Float32Array(pts.length * 3);
      pts.forEach((p, i) => { flat[i * 3] = p.x; flat[i * 3 + 1] = p.y; flat[i * 3 + 2] = p.z; });
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 1e-3);
      // 体素边长 ≈ 场景最大边 / 1024（本场景 1229m ⇒ ~1.2m），兼顾屋顶精度与内存
      const cell = Math.max(0.15, maxDim / 1024);
      const dims: [number, number, number] = [
        Math.ceil(size.x / cell) + 1,
        Math.ceil(size.y / cell) + 1,
        Math.ceil(size.z / cell) + 1,
      ];
      const occ = new Set<number>();
      const hashAt = (p: THREE.Vector3): number => {
        const ix = Math.floor((p.x - box.min.x) / cell);
        const iy = Math.floor((p.y - box.min.y) / cell);
        const iz = Math.floor((p.z - box.min.z) / cell);
        if (ix < 0 || iy < 0 || iz < 0 || ix >= dims[0] || iy >= dims[1] || iz >= dims[2]) return -1;
        return (Math.imul(ix, 92837111) ^ Math.imul(iy, 689287499) ^ Math.imul(iz, 283923481)) | 0;
      };
      for (const p of pts) {
        const h = hashAt(p);
        if (h !== -1) occ.add(h);
      }
      // ★ 邻域网格：一遍扫描建桶（点索引），供法线估计做球邻域查询
      const gs = Math.max(0.4, cell * 2.5);
      const grid = new Map<number, number[]>();
      for (let i = 0, n = flat.length / 3; i < n; i++) {
        const gx = Math.floor(flat[i * 3] / gs);
        const gy = Math.floor(flat[i * 3 + 1] / gs);
        const gz = Math.floor(flat[i * 3 + 2] / gs);
        const h = splatGridHash(gx, gy, gz);
        const bucket = grid.get(h);
        if (bucket) bucket.push(i);
        else grid.set(h, [i]);
      }
      const idx = { key: urlKey, cell, min: box.min.clone(), dims, occ, total, pts: flat, stride: step, grid, gs };
      roomSplatIndexRef.current = idx;
      if (SC_DIAG) {
        console.log('[wb:splat-idx] built | pts=', pts.length, '/', total,
          '| cell=', cell.toFixed(2),
          '| min=', box.min.toArray().map((v) => v.toFixed(1)),
          '| max=', box.max.toArray().map((v) => v.toFixed(1)),
          '| dims=', dims, '| occ=', occ.size);
      }
      return idx;
    } catch (e) {
      if (SC_DIAG) console.log('[wb:splat-idx] FAILED | ', String(e));
      return null;
    }
  }, [viewerRef, room?.model.url, doc.instances, getObject3D]);

  /**
   * ★ 2026-11-10 空闲预热点云索引：索引要扫 33 万 splat 建体素+邻域网格（首次约 200~300ms）。
   *   不预热的话这 200ms 会落在**第一次点选**上（用户感知＝"点一下卡一下"）。
   *   放到浏览器空闲时段建好，点击时就只剩查询（实测降到 10~30ms）。
   */
  useEffect(() => {
    if (!ready) return;
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
    if (!ric) return;
    const id = ric(() => {
      try {
        const idx = ensureRoomSplatIndex();
        if (!idx) return;
        /**
         * ★ 2026-11-12 自动取景（只在"模型不在画面里"时动手）：
         *   实测部分底模（.ply 直出）引擎自动取景会把相机放到模型**下方**（相机 y=-1，点云 y∈[0.03,4.4]）
         *   ⇒ 打开编辑器看不到模型、点哪都落空。这里用点云 AABB 中心投影判断是否出画，
         *   出画才把机位拉到能看全模型的距离；文档里已有默认机位（作者定过）时一律不动。
         */
        if (room?.defaultCamera) return;
        const key = room?.model.url ?? '';
        if (autoFitRef.current === key) return;
        const { cell, dims, min } = idx;
        const center = new THREE.Vector3(
          min.x + (dims[0] * cell) / 2,
          min.y + (dims[1] * cell) / 2,
          min.z + (dims[2] * cell) / 2,
        );
        const radius = Math.max(0.5, 0.5 * Math.max(dims[0], dims[1], dims[2]) * cell);
        const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
        if (!cam) return;
        const ndc = center.clone().project(cam);
        const offscreen = ndc.z > 1 || Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1;
        const dist = cam.position.distanceTo(center);
        if (!offscreen && dist < radius * 6) { autoFitRef.current = key; return; }
        autoFitRef.current = key;
        const fov = (cam.fov || 60) * Math.PI / 180;
        const d = Math.max(1.2, radius / Math.tan(fov / 2) * 1.35);
        const pose = {
          position: [center.x, center.y + radius * 0.22, center.z + d] as [number, number, number],
          target: [center.x, center.y, center.z] as [number, number, number],
        };
        viewerRef.current?.loadCameraConfig({ ...pose, zoom: 1 });
        viewerRef.current?.requestRender?.();
        console.info('[SceneCanvas] 底模不在画面内 → 自动取景', { center: pose.target, radius });
      } catch { /* 预热/取景失败不影响功能 */ }
    }, { timeout: 4000 });
    return () => { try { cic?.(id); } catch { /* ignore */ } };
  }, [ready, ensureRoomSplatIndex, room?.defaultCamera, room?.model.url, viewerRef]);

  /** 射线 × 底模点云：步进到第一个「被占用体素」⇒ 近似表面世界坐标（点屋顶即屋顶） */
  const raycastRoomSplat = useCallback((ray: THREE.Ray): THREE.Vector3 | null => {
    const idx = ensureRoomSplatIndex();
    if (!idx) return null;
    const { cell, min, dims, occ } = idx;
    const max = min.clone().add(new THREE.Vector3(dims[0] * cell, dims[1] * cell, dims[2] * cell));
    const box = new THREE.Box3(min.clone(), max);
    const entry = new THREE.Vector3();
    const start = new THREE.Vector3();
    let startT = 0;
    // ★ 相机常在底模包围盒**内部**（大场景近距离漫游）。此时 THREE 的 Ray.intersectBox
    //   返回的是「出射点 tmax」，若拿它当起点会一出盒就结束 ⇒ 恒不命中。
    //   故：相机在盒内 ⇒ 从相机自身开始步进；否则用入射点 tmin。
    if (box.containsPoint(ray.origin)) {
      start.copy(ray.origin);
      startT = 0;
    } else {
      const hit = ray.intersectBox(box, entry);
      if (hit) {
        start.copy(entry);
        startT = entry.distanceTo(ray.origin);
      } else {
        if (SC_DIAG) {
          console.log('[wb:splat-ray] no-box-hit | boxMin=', min.toArray().map((v) => v.toFixed(1)),
            '| boxMax=', max.toArray().map((v) => v.toFixed(1)),
            '| camPos=', ray.origin.toArray().map((v) => v.toFixed(1)),
            '| dir=', ray.direction.toArray().map((v) => v.toFixed(3)));
        }
        return null; // 射线不与点云体相交（点天空/背向）
      }
    }
    const stepLen = cell * 0.5;
    const span = Math.max(dims[0], dims[1], dims[2]) * cell * 1.8;
    const q = new THREE.Vector3();
    const hashAt = (p: THREE.Vector3): number => {
      const ix = Math.floor((p.x - min.x) / cell);
      const iy = Math.floor((p.y - min.y) / cell);
      const iz = Math.floor((p.z - min.z) / cell);
      if (ix < 0 || iy < 0 || iz < 0 || ix >= dims[0] || iy >= dims[1] || iz >= dims[2]) return -1;
      return (Math.imul(ix, 92837111) ^ Math.imul(iy, 689287499) ^ Math.imul(iz, 283923481)) | 0;
    };
    // ★ 邻域容差：点云是薄壳（墙面/屋顶），单个体素可能被采样漏掉 ⇒ 判 3×3×3 邻域
    const occNear = (p: THREE.Vector3): boolean => {
      const bx = Math.floor((p.x - min.x) / cell);
      const by = Math.floor((p.y - min.y) / cell);
      const bz = Math.floor((p.z - min.z) / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const ix = bx + dx, iy = by + dy, iz = bz + dz;
            if (ix < 0 || iy < 0 || iz < 0 || ix >= dims[0] || iy >= dims[1] || iz >= dims[2]) continue;
            if (occ.has((Math.imul(ix, 92837111) ^ Math.imul(iy, 689287499) ^ Math.imul(iz, 283923481)) | 0)) return true;
          }
        }
      }
      return false;
    };
    let steps = 0;
    for (let t = startT; t <= startT + span; t += stepLen) {
      q.copy(ray.origin).addScaledVector(ray.direction, t);
      steps += 1;
      if (hashAt(q) === -1) {
        // 已走出体素域：仅起点恰在边界外沿时继续一步，否则结束
        if (t > startT + stepLen) break;
        continue;
      }
      if (occNear(q)) return q.clone();
    }
    /**
     * ★ 2026-11-13（真实 3DGS 实测驱动）：稀疏点云上单条射线常从缝隙穿过去 ——
     *   实测 486k 点房间整屏扫描只有 8% 命中，用户看到的就是"圆点贴不上墙"。
     *   兜底做「射线管吸附」：取管半径内 t 最小的**真实采样点**（点本身在模型上，
     *   不会凭空造点，符合"圆点必须贴墙"）。命中后返回该点，与步进结果同语义。
     */
    {
      const tol = Math.max(0.5, cell * 4);   // 实测：0.375m 管半径在真实稀疏点云上仍有 60% 漏检
      const hit = tubeNearestPoint(idx.pts, ray.origin.x, ray.origin.y, ray.origin.z,
        ray.direction.x, ray.direction.y, ray.direction.z, tol);
      if (hit) {
        if (SC_DIAG) console.log('[wb:splat-ray] tube-hit | t=', hit.t.toFixed(2), '| tol=', tol.toFixed(2), '| steps=', steps);
        return new THREE.Vector3(hit.x, hit.y, hit.z);
      }
    }
    if (SC_DIAG) {
      console.log('[wb:splat-ray] miss after steps=', steps,
        '| startT=', startT.toFixed(1), '| span=', span.toFixed(1), '| cell=', cell.toFixed(2));
    }
    return null;
  }, [ensureRoomSplatIndex]);

  /**
   * ★ 2026-11-10 点云表面法线（贴墙吸附的真源）：
   *   命中点邻域点集 → 主成分平面拟合（薄壳墙面/地面的最小特征向量=法线）。
   *   拟合不可信（点太少 / 不呈平面）时退到「点云 AABB 最近侧面」——用索引盒而非
   *   分位数盒，后者实测与可见表面严重错位（见上方 2747 行注释）。
   *   全部失败返回 null ⇒ 调用方维持旧的「面向相机」行为（零回归）。
   */
  const splatSurfaceNormal = useCallback(
    (p: THREE.Vector3): { normal: [number, number, number]; point: THREE.Vector3 } | null => {
    // 索引按需构建（首次点选才建；已建则直接复用）
    const idx = ensureRoomSplatIndex();
    if (!idx) return null;
    const { cell, pts } = idx;
    /**
     * ★ 自适应半径（实测必要性）：点云是稀疏薄壳，固定小半径常常只有十几点 ⇒ 拟合不稳；
     *   但半径过大又会把相邻垂直墙面一起圈进来 ⇒ 平面度变差。
     *   逐级由小到大试：第一档就够点且够平就返回，否则放宽一档（最多 2.2m）。
     */
    const { grid, gs } = idx;
    const CAP = 2500;
    /** 球邻域取点（走网格桶，不再全量扫 33 万点） */
    const gather = (r: number): Pt3[] => {
      const out: Pt3[] = [];
      const r2 = r * r;
      const x0 = Math.floor((p.x - r) / gs); const x1 = Math.floor((p.x + r) / gs);
      const y0 = Math.floor((p.y - r) / gs); const y1 = Math.floor((p.y + r) / gs);
      const z0 = Math.floor((p.z - r) / gs); const z1 = Math.floor((p.z + r) / gs);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          for (let gz = z0; gz <= z1; gz++) {
            const bucket = grid.get(splatGridHash(gx, gy, gz));
            if (!bucket) continue;
            for (const i3 of bucket) {
              const dx = pts[i3 * 3] - p.x;
              const dy = pts[i3 * 3 + 1] - p.y;
              const dz = pts[i3 * 3 + 2] - p.z;
              if (dx * dx + dy * dy + dz * dz <= r2) {
                out.push([pts[i3 * 3], pts[i3 * 3 + 1], pts[i3 * 3 + 2]]);
                if (out.length >= CAP) return out;
              }
            }
          }
        }
      }
      return out;
    };
    const radii = [Math.max(0.3, cell * 3), Math.max(0.5, cell * 6), Math.max(0.8, cell * 10), 2.2];
    let near: Pt3[] = [];
    let tried = 0;
    for (const r of radii) {
      if (tried && r <= tried * 1.2) continue;
      tried = r;
      near = gather(r);
      if (near.length < 40) continue; // 点太少：放宽半径再来
      // RANSAC 只认「最大的一整片共面点」⇒ 墙角/杂物交界也能贴到最厚那面墙
      const fit = ransacPlaneNormal(near, Math.min(0.12, Math.max(0.03, r * 0.1)));
      if (fit) {
        if (SC_DIAG) {
          console.log('[wb:splat-nrm] ransac | r=', r.toFixed(2), '| near=', near.length,
            '| inliers=', fit.count, '| planarity=', fit.planarity.toFixed(3),
            '| n=', fit.normal.map((v) => v.toFixed(2)));
        }
        return { normal: fit.normal, point: new THREE.Vector3(fit.point[0], fit.point[1], fit.point[2]) };
      }
      if (SC_DIAG) {
        const loose = fitPlaneNormal(near, 12, 99);
        console.log('[wb:splat-nrm] ransac-reject | r=', r.toFixed(2), '| near=', near.length,
          '| pca-planarity=', loose ? loose.planarity.toFixed(3) : 'null');
      }
    }
    // 兜底：点云 AABB 最近侧面（外墙/屋顶点选场景；band = 3 个体素）
    const min: Pt3 = [idx.min.x, idx.min.y, idx.min.z];
    const max: Pt3 = [
      idx.min.x + idx.dims[0] * cell,
      idx.min.y + idx.dims[1] * cell,
      idx.min.z + idx.dims[2] * cell,
    ];
    const face = nearestBoxFaceNormal([p.x, p.y, p.z], { min, max }, cell * 3);
    if (SC_DIAG) {
      console.log('[wb:splat-nrm] box | near=', near.length, '| face=', face ? face.normal : null);
    }
    // 盒面兜底没有点云平面可投影 ⇒ point 用命中点本身（不产生额外位移）
    return face ? { normal: face.normal, point: p.clone() } : null;
  }, [ensureRoomSplatIndex]);

  /**
   * ★ 相机稳定：根据当前底模盒推导「轨道目标钳制盒」与「缩放距离范围」。
   *   优先高斯分位数盒（roomGaussianBoundsRef），否则网格安全域（sceneBoundsRef），
   *   都没有则退回 ±2000 兜底（与既有安全域语义一致）。盒外扩 0.75×最大边作为可平移余量，
   *   距离范围按盒直径收敛（min≈直径×0.008、max≈直径×3，且夹在 [0.2,8000]），
   *   既保留「看全貌/贴近检视」又不至于滑向无穷远。
   */
  const recomputeCamClamp = useCallback(() => {
    const oc = viewerRef.current?.getOrbitControls?.();
    const gb = roomGaussianBoundsRef.current;
    const sb = sceneBoundsRef.current;
    let box: THREE.Box3 | null = null;
    if (gb && !gb.isEmpty()) box = gb.clone();
    if (!box && sb) {
      box = new THREE.Box3(
        new THREE.Vector3(sb.min[0], sb.min[1], sb.min[2]),
        new THREE.Vector3(sb.max[0], sb.max[1], sb.max[2]),
      );
    }
    if (!box || box.isEmpty()) {
      camTargetClampRef.current = new THREE.Box3(
        new THREE.Vector3(-2000, -2000, -2000),
        new THREE.Vector3(2000, 2000, 2000),
      );
      camDistRangeRef.current = { min: 0.2, max: 4000 };
    } else {
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const maxDim = Math.max(size.x, size.y, size.z, 1);
      const margin = maxDim * 0.75; // 允许拖出房间边界 0.75 倍尺度做平移
      camTargetClampRef.current = box.clone().expandByVector(
        new THREE.Vector3(margin, margin, margin),
      );
      const radius = box.getBoundingSphere(new THREE.Sphere()).radius;
      const diam = radius * 2;
      camDistRangeRef.current = {
        min: Math.max(0.2, diam * 0.008),
        max: Math.min(8000, Math.max(diam * 3, 200)),
      };
    }
    if (oc) {
      oc.minDistance = camDistRangeRef.current.min;
      oc.maxDistance = camDistRangeRef.current.max;
    }
  }, [viewerRef]);

  // ★ 相机稳定：底模就绪 / 换底模后推导钳制盒与距离范围（rAF 延后一帧，
  //   确保上方 sceneBoundsRef / roomGaussianBoundsRef 两 effect 已先写入）。
  useEffect(() => {
    if (!ready) { camTargetClampRef.current = null; return; }
    const id = requestAnimationFrame(() => recomputeCamClamp());
    return () => cancelAnimationFrame(id);
    // ★ tool 入依赖：万一将来又有路径重建了 OrbitControls（历史上 enableControls 曾导致整场景重建），
    //   切工具即重新把「钳制盒 + 距离范围」盖回去，避免相机钳制被静默抹掉。
  }, [ready, room?.model.url, tool, recomputeCamClamp]);

  // ★ 相机稳定：每帧把 `oc.target` 钳制在房间盒内（zoomToCursor 漂移的根本止血点）。
  //   'change' 在 OrbitControls.update() 移动 target/相机后触发，此时夹紧 target 即可；
  //   程序化动画（animateCameraTo）期间跳过，避免与平滑过渡抢写（其目标本就在界内）。
  useEffect(() => {
    const oc = viewerRef.current?.getOrbitControls?.();
    if (!oc) return;
    const onChanged = () => {
      if (isCamAnimatingRef.current) return;
      const clamp = camTargetClampRef.current;
      if (!clamp) return;
      const t = oc.target;
      if (
        t.x < clamp.min.x || t.x > clamp.max.x ||
        t.y < clamp.min.y || t.y > clamp.max.y ||
        t.z < clamp.min.z || t.z > clamp.max.z
      ) {
        t.clamp(clamp.min, clamp.max);
      }
    };
    oc.addEventListener('change', onChanged);
    return () => oc.removeEventListener('change', onChanged);
  }, [ready, viewerRef]);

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
    // ★ 初值取当前坐标系偏好（与面板/标注手柄同一真源）：实例 TC 在选中变化时会被销毁重建，
    //   重建后本 effect 不会重跑「偏好→Gizmo」effect，故创建期必须直接写入正确 space，
    //   否则一切换选中即被重置回 world（局部坐标系失效）。默认 coordSpace='world' 时行为不变。
    tc.setSpace(editor?.coordSpace ?? 'world');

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
    const setViewerControlsEnabled = (enabled: boolean) => setEngineControlsEnabled(viewer, enabled);

    // ★ Gizmo 命中标记：TC 的 gizmo 画在 WebGL 里、没有 DOM，画布 onClick 的
    //   closest('.gizmo') 拦截是无效的。用 TC 的 mouseDown（仅命中手柄时派发）记时间戳，
    //   让随后的 click 跳过点选——否则点一下 Gizmo 空隙会误触发「取消选中/选到别的」。
    //   ★ 用时间戳而非布尔：即使 mouseUp 丢失（指针释放在窗外等），标记也会 300ms 自愈。
    // ★★ 2026-10-26 修复：three r180 无 dragging-changed，拖拽开始/结束改由 mouseDown 武装 +
    //   handleMouseUp 复位（原 dragging-changed 监听已删除，因该事件永不派发）。
    // ★ 2026-10-29：只在真实拖拽结束后补戳。写在 window mouseup 里＝每次画布点击都被自己的豁免吃掉（点不中任何东西）
    // ★ 2026-10-29 二次修正：mouseDown 里那记戳也撤了——three 的 mouseDown 对「点住手柄但没动」
    //   同样派发，而手柄拾取体是**看不见的大块**（中心球半径 0.2、轴筒更长），压在它上面的展签徽章/
    //   海报贴片就会被这记 300ms 豁免静默吃掉（用户看到的现象：徽章明明点得中，选中却没反应）。
    //   现在只有真拖过（objectChange）才豁免尾部 click；纯点手柄让位给画布点选。
    tc.addEventListener('mouseUp', () => { if (movedRef.current) gizmoHitAtRef.current = Date.now(); });
    tc.addEventListener('mouseDown', () => {
      draggingRef.current = true;
      instDragGenRef.current += 1;   // ★ 新拖拽代次：上一轮迟到的预览一律作废
      dragBaselineRef.current = docRef.current;   // ★ 撤销起点，非松手时的中途态
      setViewerControlsEnabled(false);
      setEngineSortFrozen(viewer, true);
      try { (viewer as any).wakeAnimationLoop?.(); } catch { /* ignore */ }
    });

    // ★ 核心事件：Gizmo 拖拽中——实时静默更新实例变换（位置/完整欧拉/缩放）
    //   ★ 按帧节流：pointermove 触发频率远高于显示器刷新率，逐事件 setState 会让
    //     React 全页重渲染拖慢拖拽（"不丝滑"的主因）。rAF 合并到每帧一次。
    let dragRaf = 0;
    let lastWriteAt = 0;
    tc.addEventListener('objectChange', () => {
      const id = tcAttachedRef.current;
      // ★ 2026-09-21 防串扰：面板 Gizmo 拖拽期间实例处理器必须闭嘴（双 TC 共享画布指针事件，
      //   任何异常时序下把面板位移写进实例变换 = 用户实测的「拖海报底模跟着动」）
      if (!id || !draggingRef.current || panelDraggingRef.current) return;
      const obj = tc.object as unknown as THREE.Object3D;
      if (!obj) return;

      movedRef.current = true;
      const now = performance.now();
      if (dragRaf || now - lastWriteAt < DRAG_WRITE_INTERVAL_MS) return;
      lastWriteAt = now;
      dragRaf = requestAnimationFrame(() => {
        dragRaf = 0;
        // ★ 2026-11-26 代次守卫：低优先级预览若在松手 commit 之后落地，不得覆盖终态
        const gen = instDragGenRef.current;
        // ★ 2026-11-26 操控性能（探针实测）：实例/底模拖拽的预览写库会被「文档变更级联」放大，
        //   33ms 与 150ms 都是约 120 次整编辑器渲染；**完全不写**时是 0 次。
        //   对象自身是唯一真源、isTransformOwner 已挡回灌 ⇒ 只有在「有浮层挂在该对象上」时
        //   才需要 150ms 让标签跟手；否则松开前不写，松手一次精确 commit。
        const nowP = performance.now();
        const dNow = docRef.current;
        const hasAttachedOverlay = id !== ROOM_SELECTION_ID
          && ((dNow.panels ?? []).some((pn) => pn.instanceId === id)
            || cardsOf(dNow.data).some((c) => c.instanceId === id)
            || ((dNow.instances.find((it) => it.instanceId === id)?.notes?.length ?? 0) > 0));
        const baseMs = hasAttachedOverlay ? 150 : Number.POSITIVE_INFINITY;
        const minMs = import.meta.env.DEV
          ? ((window as unknown as { __instPreviewMs?: number }).__instPreviewMs ?? baseMs)
          : baseMs;
        if (nowP - instPreviewAtRef.current < minMs) return;
        instPreviewAtRef.current = nowP;
        // ★ 底模拖拽：wrapper = 纯摆放（无资产基准），全量回写 doc.room.transform。
        //   位置不做安全域钳制——底模是场景参照系本身，钳制会让它"拖不动"。
        if (id === ROOM_SELECTION_ID) {
          const t = readInstanceTransformCore(obj, null);
          const next: InstanceTransform = {
            position: [t.position[0], t.position[1], t.position[2]],
            rotation: [t.rotation[0], t.rotation[1], t.rotation[2]],
            scale: t.scale,
          };
          // ★ 拖拽预览整段走「可打断过渡」（任务#5，2026-10-29 实测取证）：
          //   一次 0.8s 轴拖 = 14 次 Provider 全量重渲染，paintHz 被压到 17~36（同期环绕 59.7）。
          //   画面真源是 TransformControls 直接改的 3D 对象；HUD 读数与 doc 属于旁路，
          //   标成过渡后输入/出画优先，读数渲染见缝插针。松手 commit 保持紧急（终态必须即刻入账）。
          startTransition(() => {
            if (gen !== instDragGenRef.current) return;
            setLiveCoords({
              x: next.position[0], y: next.position[1], z: next.position[2],
              rx: next.rotation[0], ry: next.rotation[1], rz: next.rotation[2],
              s: next.scale,
            });
            silent((d) => (gen !== instDragGenRef.current ? d : (d.room ? { ...d, room: { ...d.room, transform: next } } : d)));
          });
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
        startTransition(() => {
          if (gen !== instDragGenRef.current) return;
          setLiveCoords({
            x: next.position[0], y: next.position[1], z: next.position[2],
            rx: next.rotation[0], ry: next.rotation[1], rz: next.rotation[2],
            s: next.scale,
          });
          silent((d) => (gen !== instDragGenRef.current ? d : ({
            ...d,
            instances: d.instances.map((it) => (it.instanceId === id ? { ...it, transform: next } : it)),
          })));
        });
      });
    });

    // ★ 松手兜底：无论 dragging-changed(false) 是否送达（指针窗外释放等异常路径），
    //   mouseup 时拖拽必然已结束 → 复位拖拽标记 + 恢复轨道控制器，杜绝「画布卡死不能转」。
    const handleMouseUp = () => {
      draggingRef.current = false;
      instDragGenRef.current += 1;   // ★ 作废本轮未落地的拖拽预览（见鼠标抬起后的 commit）
      setViewerControlsEnabled(true);
      setEngineSortFrozen(viewer, false);
      // 只有真实发生过拖拽（objectChange 触发过）才 commit——普通点击不能污染 undo 栈
      // ★ 2026-09-21 防串扰：面板拖拽期间绝不写实例变换（与 objectChange 守卫成对）
      if (!movedRef.current || !tcAttachedRef.current || panelDraggingRef.current) { dragBaselineRef.current = null; return; }
      movedRef.current = false;
      const id = tcAttachedRef.current;
      const obj = tc.object as unknown as THREE.Object3D;
      if (!obj) { dragBaselineRef.current = null; return; }
      const baseline = dragBaselineRef.current;
      dragBaselineRef.current = null;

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
          : d), baseline);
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
      }), baseline);
    };

    window.addEventListener('mouseup', handleMouseUp);
    // ★ P2（2026-10-25）：触屏/笔中断（pointercancel）不会触发 mouseup → draggingRef 卡在 true、
    //   轨道控制器被永久禁用 = 「画布卡死不能转」。与 mouseup 共用同一收尾（提交当前位置 + 复位 + 恢复控制）。
    window.addEventListener('pointercancel', handleMouseUp);

    // ★ 自愈兜底：任何新指针交互开始时，若非 Gizmo 拖拽中，强制恢复轨道控制器——
    //   无论哪条异常路径（事件丢失、重载等）把控制器禁用了，下一次交互开始都会自愈，
    //   「画布永久卡死不能转」这一类 bug 从机制上被消灭。
    const onCanvasPointerDown = () => {
      // ★★ 2026-10-29 取证定凶（tests/_panel_world_drag_probe.mjs 的 oc.enabled 写栈）：
      //   这里原先只认实例自己的 draggingRef。拖**面板/标注**手柄时，同一记 pointerdown 里
      //   TC 先 enabled=false（0.0ms 后）就被这行无条件 true 冲掉 ⇒ 整场拖拽 OrbitControls 全程在
      //   监听（实测 down→up 阶段 enabledFrames 38/38、相机被绕目标拖走 0.8~26.3m、松手后阻尼再滑 4m），
      //   这就是用户说的「拖海报/展签，底模跟着动」。自愈必须认全部三把 Gizmo 的拖拽锁 + Alt 直拖锁。
      if (draggingRef.current || panelDraggingRef.current || noteDraggingRef.current || bodyDragRef.current) return;
      setViewerControlsEnabled(true);
    };
    canvas.addEventListener('pointerdown', onCanvasPointerDown);

    // ★ 加入 THREE.Scene（gizmo 可视 helper，见上方 getHelper 说明）
    scene.add(tcHelper);
    tcRef.current = tc;
    // ★ 仅 DEV：实例/底模 Gizmo 暴露给探针（A/B：预览写库节流 33ms vs 150ms）
    if (import.meta.env.DEV) {
      (window as unknown as { __spInstTc?: TransformControls }).__spInstTc = tc;
      (window as unknown as { __spInstDrag?: () => unknown }).__spInstDrag = () => ({
        dragging: draggingRef.current, attached: tcAttachedRef.current, objPos: (tc.object as THREE.Object3D | null)?.position.toArray() ?? null,
      });
    }

    console.debug('[SceneCanvas] ✅ TransformControls 已创建', { mode: transformMode ?? 'translate' });

    return () => {
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('pointercancel', handleMouseUp);
      canvas.removeEventListener('pointerdown', onCanvasPointerDown);
      if (dragRaf) cancelAnimationFrame(dragRaf);
      setEngineSortFrozen(viewer, false);   // ★ 拖拽中被卸载：解冻，否则引擎永久停在「不排序」档
      try { tc.detach(); } catch { /* ignore */ }
      try { scene.remove(tcHelper); } catch { /* ignore */ }
      try { tc.dispose(); } catch { /* ignore */ }
      tcRef.current = null;
      tcHelperRef.current = null;
      tcAttachedRef.current = null;
      if (captureRef) captureRef.current = null;
    };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 群组 Gizmo：质心代理 + 第二把 TC ─────────────────────────────────────
  //   多选时在选中质心放一个不可见代理，拖它得到增量矩阵；再把增量套到每个成员。
  //   单选时本 TC detach、实例 TC 接管；两把 TC 共用同一套吸附/坐标系设置。
  useEffect(() => {
    if (!ready || !stageRef.current || !viewerRef.current) return;
    const viewer = viewerRef.current;
    const scene = viewer.getScene();
    const camera = viewer.getCamera();
    const canvas = stageRef.current.querySelector('canvas') as HTMLCanvasElement | undefined;
    if (!scene || !camera || !canvas) return;

    const proxy = new THREE.Group();
    proxy.name = '__group_proxy__';
    proxy.visible = false;
    scene.add(proxy);
    groupProxyRef.current = proxy;

    const tc = new TransformControls(camera as THREE.Camera, canvas);
    tc.setSize(1.0);
    const helper = typeof (tc as any).getHelper === 'function'
      ? ((tc as any).getHelper() as THREE.Object3D)
      : (tc as unknown as THREE.Object3D);
    stripGizmoPlaneHandles(helper);
    helper.visible = false;
    scene.add(helper);
    groupTcRef.current = tc;
    groupTcHelperRef.current = helper;
    if (import.meta.env.DEV) {
      (window as unknown as { __spGroupTc?: TransformControls }).__spGroupTc = tc;
      (window as unknown as { __spGroupProxy?: THREE.Group }).__spGroupProxy = proxy;
    }

    let lastWriteAt = 0;
    const readEntries = () => (groupStartRef.current?.members ?? []).map((m) => {
      const t = readInstanceTransform(m.obj, getBasis(m.id));
      const pos = clampSceneAnchor([t.x, t.y, t.z], sceneBoundsRef.current);
      return { id: m.id, transform: { position: pos, rotation: [t.rx, t.ry, t.rz] as [number, number, number], scale: +t.s.toFixed(4) } };
    });

    const endGroupDrag = () => {
      if (!groupDraggingRef.current) return;
      groupDraggingRef.current = false;
      const oc = viewer.getOrbitControls?.();
      if (oc) oc.enabled = true;
      setEngineSortFrozen(viewer, false);
      if (dragBadgeRef.current) dragBadgeRef.current.style.display = 'none';
      const start = groupStartRef.current;
      const baseline = groupBaselineRef.current;
      groupStartRef.current = null;
      groupBaselineRef.current = null;
      const moved = groupMovedRef.current;
      groupMovedRef.current = false;
      if (!moved || !start) return;
      gizmoHitAtRef.current = Date.now();
      const entries = readEntries();
      commit((d) => ({
        ...d,
        instances: d.instances.map((it) => {
          const entry = entries.find((x) => x.id === it.instanceId);
          return entry ? { ...it, transform: { ...it.transform, ...entry.transform } } : it;
        }),
      }), baseline);
    };

    const handleDown = () => {
      if (groupMemberIdsRef.current.size < 2) return;
      groupDraggingRef.current = true;
      groupMovedRef.current = false;
      groupBaselineRef.current = docRef.current;
      proxy.updateMatrixWorld(true);
      const members: Array<{ id: string; obj: THREE.Object3D; world: THREE.Matrix4 }> = [];
      for (const id of groupMemberIdsRef.current) {
        const obj = getObject3D(id);
        if (!obj) continue;
        obj.updateMatrixWorld(true);
        members.push({ id, obj, world: obj.matrixWorld.clone() });
      }
      groupStartRef.current = { invStart: proxy.matrixWorld.clone().invert(), members };
      const oc = viewer.getOrbitControls?.();
      if (oc) oc.enabled = false;
      setEngineSortFrozen(viewer, true);
      if (dragBadgeRef.current) {
        const mode = transformModeRef.current;
        dragBadgeRef.current.style.display = 'block';
        dragBadgeRef.current.textContent = mode === 'rotate' ? '⟳ 群组旋转' : mode === 'scale' ? '⤢ 群组缩放' : '✥ 群组移动';
      }
    };

    const handleChange = () => {
      if (!groupDraggingRef.current) return;
      const start = groupStartRef.current;
      if (!start || !start.members.length) return;
      groupMovedRef.current = true;
      if (transformModeRef.current === 'scale') {
        // 实例只有统一缩放：把非均匀拖拽折成等比，避免 doc.scale 只取一轴导致比例失真
        const s = Math.max(0.01, (proxy.scale.x + proxy.scale.y + proxy.scale.z) / 3);
        proxy.scale.setScalar(s);
      }
      proxy.updateMatrixWorld(true);
      const delta = proxy.matrixWorld.clone().multiply(start.invStart);
      for (const m of start.members) {
        const parent = m.obj.parent;
        if (parent) parent.updateMatrixWorld(true);
        const invParent = parent ? parent.matrixWorld.clone().invert() : new THREE.Matrix4();
        const local = invParent.multiply(delta).multiply(m.world);
        local.decompose(m.obj.position, m.obj.quaternion, m.obj.scale);
      }
      const now = performance.now();
      if (now - lastWriteAt < 100) return;
      lastWriteAt = now;
      const entries = readEntries();
      silent((d) => ({
        ...d,
        instances: d.instances.map((it) => {
          const entry = entries.find((x) => x.id === it.instanceId);
          return entry ? { ...it, transform: { ...it.transform, ...entry.transform } } : it;
        }),
      }));
    };

    tc.addEventListener('mouseDown', handleDown);
    tc.addEventListener('objectChange', handleChange);
    tc.addEventListener('mouseUp', endGroupDrag);
    window.addEventListener('mouseup', endGroupDrag);
    window.addEventListener('pointercancel', endGroupDrag);

    return () => {
      window.removeEventListener('mouseup', endGroupDrag);
      window.removeEventListener('pointercancel', endGroupDrag);
      try { tc.detach(); } catch { /* ignore */ }
      try { tc.dispose(); } catch { /* ignore */ }
      try { scene.remove(helper); } catch { /* ignore */ }
      try { scene.remove(proxy); } catch { /* ignore */ }
      groupTcRef.current = null;
      groupTcHelperRef.current = null;
      groupProxyRef.current = null;
      groupStartRef.current = null;
      groupMemberIdsRef.current = new Set();
    };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 群组 TC：坐标系/吸附与实例 TC 同源 */
  useEffect(() => {
    const tc = groupTcRef.current;
    if (!tc) return;
    tc.setSpace(editor.coordSpace);
    const step = parseFloat(editor.step);
    const angle = editor.snapAngle !== 'off' ? THREE.MathUtils.degToRad(parseFloat(editor.snapAngle)) : null;
    tc.setTranslationSnap(editor.snapEnabled ? step : null);
    tc.setRotationSnap(editor.snapEnabled && angle !== null ? angle : null);
    (tc as unknown as { setScaleSnap?: (v: number | null) => void }).setScaleSnap?.(editor.snapEnabled ? 0.05 : null);
  }, [editor.coordSpace, editor.snapEnabled, editor.snapAngle, editor.step, ready]);

  useEffect(() => {
    groupTcRef.current?.setMode(transformMode ?? 'translate');
  }, [transformMode, ready]);

  /** 多选 → 代理放到质心并挂上；单选/无可动成员 → 摘下（实例 TC 接管） */
  useEffect(() => {
    const tc = groupTcRef.current;
    const proxy = groupProxyRef.current;
    const helper = groupTcHelperRef.current;
    if (!tc || !proxy) return;
    const ids = groupKey ? groupKey.split('|') : [];
    const members = ids.map((id) => ({ id, obj: getObject3D(id) })).filter((m): m is { id: string; obj: THREE.Object3D } => !!m.obj);
    if (members.length < 2) {
      tc.detach();
      if (helper) helper.visible = false;
      groupMemberIdsRef.current = new Set();
      return;
    }
    const center = new THREE.Vector3();
    for (const m of members) center.add(m.obj.getWorldPosition(new THREE.Vector3()));
    center.divideScalar(members.length);
    proxy.position.copy(center);
    proxy.quaternion.identity();
    proxy.scale.set(1, 1, 1);
    proxy.updateMatrixWorld(true);
    groupMemberIdsRef.current = new Set(members.map((m) => m.id));
    tc.attach(proxy);
    if (helper) helper.visible = true;
    // 群组 Gizmo 独占：其余三把先摘掉，避免同一指针被两把 TC 抢
    try { tcRef.current?.detach(); } catch { /* ignore */ }
    try { panelTcRef.current?.detach(); } catch { /* ignore */ }
    try { noteTcRef.current?.detach(); } catch { /* ignore */ }
  }, [groupKey, ready, getObject3D]);

  // ── 选中实例变化 → 挂载/卸载 TC ──
  //   画布点选（'canvas'）/ 左栏点选（'list'）都挂 Gizmo。
  //   ★ 2026-10-25 P1：空白点击（'idle'）原本恒不挂（D7 防误拖）；现改为「**仅当底模未锁定**才挂」——
  //     锁定态（默认）仍不挂（保留 D7 防护），解锁态才允许画布直接拖底模；未选中（null）永不挂。
  useEffect(() => {
    const tc = tcRef.current;
    if (!tc || !ready) return;

    // ★ 2026-10-25 P1：底模「画布点选(idle)也能直接拖」——仅**未锁定**时放行；
    //   锁定态由下方 lock 闸继续拦截（防误拖）。免去"必须绕左栏点卡片才出 Gizmo"的路径不对称。
    const roomIdleEditable =
      selectedId === ROOM_SELECTION_ID && selectSource === 'idle' && !editor.roomAsWorldAnchor;
    if (tool !== 'select' || !selectedId
      || ((selectSource !== 'canvas' && selectSource !== 'list') && !roomIdleEditable)) {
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

    // ★★ 底模锁定为「世界坐标系」（2026-10-25 用户定稿）：不挂 Gizmo —— 这是「底模被误拖
    //   导致整个参照系漂移、商品集体脱锚」的硬闸。仍写 liveCoords 以便 HUD 只读展示当前位姿。
    if (selectedId === ROOM_SELECTION_ID && editor.roomAsWorldAnchor) {
      tc.detach();
      tcAttachedRef.current = null;
      if (room) {
        setLiveCoords({
          x: room.transform.position[0],
          y: room.transform.position[1],
          z: room.transform.position[2],
          rx: room.transform.rotation[0],
          ry: room.transform.rotation[1],
          rz: room.transform.rotation[2],
          s: room.transform.scale,
        });
      }
      return;
    }

    // ★ 2026-11-27 多选：不挂单选 Gizmo（否则拖动只动主选中，误导用户）；用方向键整体微调
    if (selectedIds.length > 1) {
      tc.detach();
      tcAttachedRef.current = null;
      setLiveCoords(null);
      return;
    }

    // ★ 2026-11-27 锁定：不挂 Gizmo（数值/方向键另有闸门），锁只作用于编辑器、不进文档
    if (selectedId && (lockedIds.includes(selectedId) || hiddenIds.includes(selectedId))) {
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
    if (cardTcRef.current) { cardTcRef.current.detach(); cardTcRef.current.enabled = false; }
    if (noteTcRef.current) { noteTcRef.current.detach(); noteTcRef.current.enabled = false; }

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
  }, [selectedId, selectedIds, lockedIds, hiddenIds, tool, ready, selectSource, getObject3D, getRoomObject, transformMode, selectedPanelId, room, selectedNoteKey, editor.roomAsWorldAnchor]);

  // ── 变换模式切换 ──
  useEffect(() => {
    const tc = tcRef.current;
    if (!tc || !transformMode) return;
    tc.setMode(transformMode);
    // ★ 2026-11-09（用户：切工具后模型手柄没跟着变）：按需渲染下 mode 变化不会自动出画，
    //   必须显式置脏一帧，否则"点了旋转，手柄还是箭头"（实测像素零变化）。
    viewerRef.current?.requestRender?.();
  }, [transformMode, viewerRef]);

  // ★ 面板 Gizmo 模式跟随工具栏（2026-10-01 用户定稿「切了旋转，模型/图片/视频都得是这个工具，别搞混」）：
  //   面板 TC 此前固定 translate——现在移动/旋转/缩放手柄一一对应；旋转/缩放的回写语义
  //   见面板 TC objectChange/onUp 分支（rotationY / size.w-h，松手一次性提交防每帧重建贴片）。
  useEffect(() => {
    const ptc = panelTcRef.current;
    if (!ptc) return;
    ptc.setMode(transformMode ?? 'translate');
    viewerRef.current?.requestRender?.();   // 同上：模式切换必须补画一帧
  }, [transformMode, ready, viewerRef]);

  // ── 编辑器偏好 → Gizmo（坐标系 / 吸附 / 步进 / 角度）──
  //   ★ 吸附由工具栏「选项栏 · 吸附」持久开关驱动（单一真源），不再依赖 Ctrl 临时按住。
  //   ★ 2026-09-23 审计修复：两套 TC 偏好收敛为**同一个 helper**——此前面板 effect 少写
  //     旋转/缩放吸附（一放开面板旋转即静默失效）；缩放步长原硬编码 0.05，现读「步进」。
  const applyEditorPrefsToTc = useCallback((tc: TransformControls | null) => {
    if (!tc) return;
    try {
      // ★ 用 setSpace 而非直接赋值 tc.space：setSpace 内部会 updateMatrixWorld，
      //   切换世界/局部时 Gizmo 手柄朝向才会即时刷新（直接赋值只改属性不重绘手柄）。
      tc.setSpace(editor.coordSpace);
      const step = parseFloat(editor.step);
      const angle = editor.snapAngle !== 'off' ? THREE.MathUtils.degToRad(parseFloat(editor.snapAngle)) : null;
      tc.setTranslationSnap(editor.snapEnabled ? step : null);
      tc.setRotationSnap(editor.snapEnabled && angle !== null ? angle : null);
      // ★ 2026-11-22 量纲根修：缩放吸附是无量纲比例，不能复用平移步进（米）。
      //   此前把 0.5m 平移步进当缩放步进 → 缩放一档 50%，等于没吸附。恢复原 0.05（5%）。
      (tc as unknown as { setScaleSnap?: (v: number | null) => void }).setScaleSnap?.(editor.snapEnabled ? 0.05 : null);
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
      // ★ P2-3：飞行模式下屏蔽所有编辑器快捷键；Esc 退出飞行
      if (flyModeRef.current) {
        if (e.key === 'Escape') { e.preventDefault(); exitFly(); }
        return;
      }
      const t = e.target as HTMLElement | null;
      // 输入框/文本域里打字时不劫持按键
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;

      // ★ T-19：撤销 / 重做 —— 此前工具栏 tooltip 已承诺 Ctrl+Z 但从未绑定（承诺≠实现）。
      //   必须放在 `tool !== 'select'` 之前：任何工具下都应能撤销；
      //   输入框场景已由上面的 early-return 放行给浏览器原生撤销，不会误伤。
      //   Ctrl/Cmd+Shift+Z 与 Ctrl+Y 都接受（macOS / Windows 两种习惯）。
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        // Ctrl+D = 复制当前选中商品。浏览器默认「添加书签」必须阻止。
        if (k === 'd' && selectedId && selectedId !== ROOM_SELECTION_ID) {
          e.preventDefault();
          duplicateInstance(selectedId);
          message.success(tf('已创建商品副本，可直接拖动摆放'));
          return;
        }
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

      // Delete/Backspace：删除当前选中对象（面板优先；底模永不删）。
      // 与左栏垃圾桶同语义——直接删、可 Ctrl+Z 撤销；输入框早退保证不会误删文本。
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedPanelId) {
          e.preventDefault();
          removePanel(selectedPanelId);
          onSelectedPanelIdChange?.(null);
          select(null);
          message.success(tf('已删除面板，可按 Ctrl+Z 撤销'));
          return;
        }
        if (selectedId && selectedId !== ROOM_SELECTION_ID) {
          e.preventDefault();
          removeInstance(selectedId);
          select(null);
          message.success(tf('已删除商品，可按 Ctrl+Z 撤销'));
          return;
        }
      }

      if (e.key === 'Escape') {
        // ★ 2026-11-09：编辑器浮层（左栏弹框/设置/全屏）打开时，Esc 归浮层处理，
        //   画布不能顺手清掉选中（否则"弹框里刚选的面板"一按 Esc 就没了）
        if (document.documentElement.dataset.spOverlay === '1') return;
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
        // ★ P1-1：X 切换世界/局部坐标系（镜像工具栏「选项栏 · 坐标系」），任意工具下可用
        if (e.key.toLowerCase() === 'x') {
          e.preventDefault();
          onEditorChange?.({ coordSpace: editor.coordSpace === 'local' ? 'world' : 'local' });
          return;
        }
      }
      if (tool !== 'select') return;
      if (e.key === '1') onTransformModeChange?.('translate');
      else if (e.key === '2') onTransformModeChange?.('rotate');
      else if (e.key === '3') onTransformModeChange?.('scale');
      // ★ 2026-11-12：W/E/R 由画布统一处理（工具条标签就是 移动(W)/旋转(E)/缩放(R)）。
      //   此前空间壳层页也绑了一份，且画布把 R 当作"旋转别名" ⇒ 按 R 出现"设置缩放又被改回旋转"
      //   的互相覆盖（实测）。现在：W/E/R 只在画布这里绑一次；Blender 别名只保留 G/S（R 让位给缩放）。
      else if (e.key === 'w' || e.key === 'W') onTransformModeChange?.('translate');
      else if (e.key === 'e' || e.key === 'E') onTransformModeChange?.('rotate');
      else if (e.key === 'r' || e.key === 'R') onTransformModeChange?.('scale');
      else if (e.key === 'g' || e.key === 'G') onTransformModeChange?.('translate');
      else if (e.key === 's' || e.key === 'S') onTransformModeChange?.('scale');
      // ★ P1-1：F 聚焦选中对象（实例/面板/卡片/航点），大场景下快速对准
      else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        const d = docRef.current;
        if (selectedId) {
          focusInstance(selectedId);
        } else if (selectedPanelId) {
          const pn = (d.panels ?? []).find((p) => p.id === selectedPanelId);
          if (pn) {
            const w = panelWorldAnchor(pn, d.instances);
            focusCameraOn(new THREE.Vector3(w[0], w[1], w[2]), Math.max((pn.size?.w ?? 0.66) * 1.6, 0.8));
          }
        } else if (selectedCardId) {
          const c = cardsOf(d.data).find((x) => x.id === selectedCardId);
          if (c) {
            const w = cardWorldAnchor(c, d.instances);
            focusCameraOn(new THREE.Vector3(w[0], w[1], w[2]), 1.6);
          }
        } else if (selectedWaypointId) {
          const wp = (d.cruise?.waypoints ?? []).find((x) => x.id === selectedWaypointId);
          if (wp) focusCameraOn(new THREE.Vector3(wp.position[0], wp.position[1], wp.position[2]), currentCamDist());
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    tool, select, onTransformModeChange, onToolChange, undo, redo, pendingDropPoint,
    onClearPlacement, onSelectedPanelIdChange, selectedId, selectedPanelId, selectedCardId, selectedWaypointId,
    duplicateInstance, removeInstance, removePanel, editor, onEditorChange,
  ]);

  // ── 属性面板：手动编辑变换后应用到实例（blur / Enter 提交，静默无 toast）──
  const applyEditedCoords = useCallback(() => {
    if (!editingCoords || !selectedId) return;
    // ★ 底模锁定为世界基准：数值写入一律拒绝（HUD 已 disabled；此处为「写屏障」，防将来新增入口绕过）
    if (selectedId === ROOM_SELECTION_ID && editor.roomAsWorldAnchor) {
      setEditingCoords(null);
      return;
    }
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
  }, [editingCoords, selectedId, commit, editor.roomAsWorldAnchor]);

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
      message.info(tf('暂无包围盒数据（模型可能仍在加载），已按落点高度粗略落地'));
    }
  }, [selectedId, doc.instances, commit]);

  /**
   * 构造「选择 / 落点」候选集：世界包围盒 + 判定中心 + 判定半径。
   * 包围盒退化（高斯 SplatMesh 常见）时退化为实例原点 + 按实高估计的半径。
   */
  const buildCandidates = useCallback((): DropCandidate[] => {
    const cands: DropCandidate[] = [];
    for (const inst of doc.instances) {
      if (hiddenSet.has(inst.instanceId)) continue;
      const obj = getObject3D(inst.instanceId);
      if (!obj) continue;
      let box: THREE.Box3 | null = null;
      let center: THREE.Vector3;
      try {
        const b = new THREE.Box3().setFromObject(obj);
        // ★ 射线∩盒判定仍要求可用盒（isUsableBox 过滤高斯退化极小盒）；
        //   但**中心永远取真实几何中心**——退化盒中心也比 transform.position 更贴近视觉商品，
        //   避免「点视觉商品却因中心偏移而选不中」（高斯商品包围盒退化时尤为明显）。
        if (!b.isEmpty()) {
          box = isUsableBox(b) ? b : null;
          center = b.getCenter(new THREE.Vector3());
        } else {
          center = new THREE.Vector3(...inst.transform.position);
        }
      } catch {
        box = null;
        center = new THREE.Vector3(...inst.transform.position);
      }
      const radius = box
        ? Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.05)
        : Math.max(0.8, (inst.fit.modelHeightM ?? TARGET_DISPLAY_HEIGHT_M) * inst.transform.scale * 1.2);
      cands.push({ id: inst.instanceId, box, center, radius });
    }
    return cands;
  }, [doc.instances, getObject3D, hiddenSet]);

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

  /** ★ 镜像 pickInstanceAt（capture 监听只注册一次，避免每次变化重绑；读最新值用 ref）。
   *   必须放在 pickInstanceAt 声明之后——否则 useRef(pickInstanceAt) 在 const 初始化前读取会触发 TDZ 崩溃。 */
  const pickInstanceAtRef = useRef(pickInstanceAt);
  pickInstanceAtRef.current = pickInstanceAt;

  // ★ DEV 期暴露 viewer 供探针/控制台调试（生产构建 import.meta.env.DEV=false，不挂载，零污染）。
  //   仅用于自动化探针 _probe_pickpoint.mjs 实测 pickPoint 坐标空间；真机验收为主、无头为辅。
  useEffect(() => {
    if (import.meta.env.DEV) (window as any).__viewer = viewerRef;
  }, []);

  /** 飞行动画令牌：用户滚轮/按下即抢占相机，动画立即失效（输入永远赢过动画） */
  const flyTokenRef = useRef(0);

  /** 平滑飞到指定位姿：轨道目标 + 相机位置同步 lerp（easeOutCubic；时长按距离自适应 clamp 250~1200ms；OrbitControls 自带 min/max 钳制） */
  const animateCameraTo = useCallback(
    (endTarget: THREE.Vector3, endPos: THREE.Vector3) => {
      const oc = viewerRef.current?.getOrbitControls?.();
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      const canvasEl = stageRef.current?.querySelector('canvas') as HTMLCanvasElement | null;
      // ★ 返回是否真的开始/已经到位：调用方（航点跳转）需要它来判断"画布还没就绪 → 稍后重试"，
      //   旧写法无条件 return true，把"点了没反应"伪装成成功（2026-11-13 注入式复现）。
      if (!oc || !cam) return false;
      // ★ 2026-11-13（注入式复现 J2 先红后绿）：程序化飞行 = 用户接管镜头，
      //   ① 本层默认机位压制补丁让位；② 告诉 viewer 别再重放 customCameraConfig（它是"平滑拉回"的另一个来源）。
      camUserTouchedRef.current = true;
      viewerRef.current?.markCameraTouched?.();

      const startTarget = oc.target.clone();
      const startPos = cam.position.clone();
      // ★ S1-9（R4）：目标未变（起点≈终点）则跳过过渡——避免选择/双击/聚焦重复触发时
      //   跑一段「起点=终点」的空动画（相机被短暂锁死）。与 Base3DViewer.applyCameraConfig 同语义。
      const flyDist = Math.max(
        startTarget.distanceTo(endTarget),
        startPos.distanceTo(endPos),
      );
      if (flyDist < 1e-3) return true;
      // ★ 2026-10-25：标记程序化动画进行中，target 钳制跳过（避免与平滑过渡抢写）
      isCamAnimatingRef.current = true;

      flyTokenRef.current += 1;
      const token = flyTokenRef.current;
      // ★ 2026-11-09（用户报「点航点 / 触发镜头没反应」）：本动画用自己的 rAF 改相机，
      //   而 editor 档主循环空闲即自停 —— 不按住渲染循环，相机在动但**画面一帧不重绘**
      //   （实测 Δframe=0，肉眼就是"点了没反应"）。按住到动画结束 / 被抢占为止。
      //   键带 token：新旧动画交替时，旧动画收尾不会把新动画的按住状态摘掉。
      const holdKey = `cam-anim-${token}`;
      const vr = viewerRef.current;
      vr?.setContinuousRender?.(holdKey, true);
      // ★ 滚轮/按下 = 用户接管：立刻终止动画并移除监听（这就是「飞过去后缩放被锁死」的解药）
      const seize = () => { flyTokenRef.current += 1; };
      canvasEl?.addEventListener('wheel', seize, { capture: true, once: true });
      canvasEl?.addEventListener('pointerdown', seize, { capture: true, once: true });
      const detach = () => {
        canvasEl?.removeEventListener('wheel', seize, { capture: true });
        canvasEl?.removeEventListener('pointerdown', seize, { capture: true });
        isCamAnimatingRef.current = false; // ★ 2026-10-25：动画结束/被抢占均解除标记
        vr?.setContinuousRender?.(holdKey, false); // 归还渲染循环（幂等，重复调用无害）
        vr?.requestRender?.(); // 收尾那一帧必须画出来
      };

      const t0 = performance.now();
      // ★ D4（2026-10-16）：飞行时长按距离自适应——旧值硬编码 350ms，在 800m 场景
      //   双击远处冲刺极其突兀，近距离又显拖沓。距离取「target 位移」与「相机位移」
      //   的较大者（哪个动得多按哪个算），clamp 到 250~1200ms。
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
      return true;
    },
    [viewerRef],
  );

  /** ★ 机位跳转（平滑）——供 RoomPanel「回到机位」/ CanvasToolbar「回到默认机位」调用。
   *   旧实现直接 loadCameraConfig **瞬移**：在巨石阵(828m)这类大场景跨几百米瞬时切画面，
   *   作者完全失去空间感（用户报「点击镜头很混乱」）。此处复用 animateCameraTo（与双击聚焦 /
   *   F 键聚焦同一套单一真源：easeOutCubic + 时长按距离自适应 + 用户滚轮/按下可抢占）。
   *   ★ 飞行中点机位 = 作者要离开飞行：先退出飞行，否则自管 rAF 会逐帧把这次跳转覆盖掉
   *   （表现为「点了没反应 / 视角抽搐」）。 */
  const smoothGotoCameraPose = useCallback(
    (pos: [number, number, number], target: [number, number, number]) => {
      if (flyModeRef.current) exitFly(); // 交还相机控制权
      return animateCameraTo(
        new THREE.Vector3(target[0], target[1], target[2]),
        new THREE.Vector3(pos[0], pos[1], pos[2]),
      );
    },
    [animateCameraTo, exitFly],
  );

  // 注册到页面层 ref（RoomPanel / CanvasToolbar 消费），卸载时清空
  useEffect(() => {
    if (!gotoCameraPoseRef) return;
    gotoCameraPoseRef.current = smoothGotoCameraPose;
    return () => {
      if (gotoCameraPoseRef) gotoCameraPoseRef.current = null;
    };
  }, [gotoCameraPoseRef, smoothGotoCameraPose]);

  // 注册退出飞行：外部相机操作（如「重置视角」）调用前先交还控制权，
  // 否则自管 rAF 会逐帧覆盖外部写入（表现为点了没反应 / 视角抽搐）
  useEffect(() => {
    if (!exitFlyRef) return;
    exitFlyRef.current = exitFly;
    return () => {
      if (exitFlyRef) exitFlyRef.current = null;
    };
  }, [exitFlyRef, exitFly]);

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
    /**
     * @param surfaceOnly true = 只认「真实表面命中」（GPU 深度拾取 或 视线∩底模盒），
     *   两者都失败（如点天空/底模之外）返回 null —— 供右键快捷落点使用：
     *   点天空不该凭空落点，应放行给 OrbitControls 右键平移。
     *   默认 false 保留原语义（最后沿视线取相机距离处的点，保证落点模式下总能落）。
     */
    (clientX: number, clientY: number, surfaceOnly = false): Vec3 | null => {
      // ① GPU 深度拾取（命中底模表面 → 真实表面世界坐标，点屋顶即屋顶）
      /**
       * ★ 2026-11-10 性能：`pickPoint` 会**整场重绘一次 + 9 次同步读深度**（实测 200~300ms），
       *   而 3DGS 底模本来就不写深度 ⇒ 对高斯底模它 100% 白跑（旧逻辑拿到 null 再走点云）。
       *   所以高斯底模直接跳过它，走「点云射线步进 + 邻域网格」——实测落位从 260~310ms 降到 10~30ms。
       */
      const roomModel = viewerRef.current?.getModel?.() as THREE.Object3D | null;
      const roomIsGaussian = !!roomModel && isGaussianObject(roomModel);
      const picked = roomIsGaussian ? null : viewerRef.current?.pickPoint(clientX, clientY);
      if (picked) {
        if (SC_DIAG) {
          console.log('[wb:drop-diag] mode=depth',
            '| point=', [picked.position.x, picked.position.y, picked.position.z].map((v) => v.toFixed(2)),
            '| normal=', picked.normal ? 'yes' : 'no');
        }
        return [picked.position.x, picked.position.y, picked.position.z];
      }
      // ② ★ 邻域容错深度拾取（2026-10-27）：3DGS 稀疏半透明 ⇒ 点击点常落在透明空洞上
      //    （实测底模中心/主体区 pickPoint 恒 null）。一次渲染 + 十字外扩采样，取最近有效表面点。
      //    ★ 绝不使用「分位数盒求交」兜底：实测该盒与真实表面严重错位
      //    （真实地面 Y≈2，盒 Y∈[-39,43]，射线在触盒前早已掉到 Y≈-94 ⇒ 落点埋地）。
      const near = roomIsGaussian ? null : viewerRef.current?.pickPointNear?.(clientX, clientY, 24);
      if (near) {
        if (SC_DIAG) {
          console.log('[wb:drop-diag] mode=depth-near',
            '| point=', [near.position.x, near.position.y, near.position.z].map((v) => v.toFixed(2)));
        }
        return [near.position.x, near.position.y, near.position.z];
      }
      // ③ ★ 底模点云射线求交（高斯底模的真源）：深度不可用是 3DGS 的固有特性，
      //    这里用「采样 centers 体素索引 + 射线步进」取第一个被占用体素 ⇒ 近似表面点。
      //    点屋顶即屋顶（体素边长≈场景最大边/512，大场景约 1~2m）。
      const rayEarly = rayFromScreen(clientX, clientY);
      if (rayEarly) {
        const sp = raycastRoomSplat(rayEarly.raycaster.ray);
        if (sp) {
          if (SC_DIAG) {
            console.log('[wb:drop-diag] mode=splat-cloud',
              '| point=', sp.toArray().map((v) => v.toFixed(2)));
          }
          return [sp.x, sp.y, sp.z];
        }
      }
      // ④ 全路径落空（无底模点云 / 点天空）：surfaceOnly ⇒ 不落点，放行给右键平移；
      //    否则退回「沿视线取相机距离处」的点（与旧行为一致，至少不会埋地/乱飞）。
      const ray = rayEarly ?? rayFromScreen(clientX, clientY);
      if (!ray) return null;
      if (surfaceOnly) {
        if (SC_DIAG) {
          console.log('[wb:drop-diag] mode=MISS(no depth anywhere)',
            '| rayOrigin=', ray.raycaster.ray.origin.toArray().map((v) => v.toFixed(1)),
            '| rayDir=', ray.raycaster.ray.direction.toArray().map((v) => v.toFixed(3)));
        }
        return null;
      }
      const d = currentCamDist();
      const p = ray.raycaster.ray.at(d, new THREE.Vector3());
      return [p.x, p.y, p.z];
      // ★ raycastRoomSplat 必须进依赖：它捕获 room.model.url（缓存 key）与 viewerRef，
      //   漏进依赖 ⇒ computeDropWorld 永久持有「room 还是空」时的旧闭包（底模 url 恒空）。
    },
    [viewerRef, rayFromScreen, currentCamDist, raycastRoomSplat],
  );

  /**
   * ★ 面板放置（S3.6 贴墙融入）：拾取命中点 + 表面法线 → 贴面 anchor 与朝向。
   * ★ 2026-11-10 重做（用户：「还是没有贴墙吸附上」）：
   *   高斯底模**不写深度缓冲** ⇒ `pickPoint` 恒返回 null、深度邻域法线永远拿不到 ——
   *   旧实现在高斯场景一律走「相机距离/包围盒」兜底，法线=null ⇒ 永远面向相机，
   *   所以无论怎么点都不会贴墙。现在贴墙证据链改为：
   *     ① pickPoint（网格底模/GLB：三角面精确法线）
   *     ② 点云射线步进 raycastRoomSplat → 真实表面点（墙面/地面/屋顶）
   *     ③ splatSurfaceNormal → 邻域主成分平面法线（薄壳=墙面），翻向观察者一侧
   *   全部落空才退回「面向相机」（旧行为零回归）。
   */
  const computePanelPlacement = useCallback(
    (clientX: number, clientY: number): PanelPlacement | null => {
      const now = () => (typeof performance !== 'undefined' ? performance.now() : 0);
      const cam = viewerRef.current?.getCamera();
      const camPos: Vec3 = cam ? [cam.position.x, cam.position.y, cam.position.z] : [0, 1.6, 5];
      const roomModel = viewerRef.current?.getModel?.() as THREE.Object3D | null;
      const roomIsGaussian = !!roomModel && isGaussianObject(roomModel);
      const ray = rayFromScreen(clientX, clientY);
      if (!ray) return null;
      /**
       * ★ 2026-11-12（实测取舍）：**网格底模**仍走 `pickPoint`（GPU 深度 + 邻域法线）。
       *   直接 `intersectObject` 在百万面底模上要 194ms（无 BVH 全量三角形），
       *   而 `pickPoint` 同场景 72ms —— 网格底模不写"透明混合"，深度可用，所以走它更快。
       *   高斯底模则相反（见上：不写深度，pickPoint 100% 白跑）→ 直接跳过。
       */
      const t0 = now();
      const picked = roomIsGaussian ? null : viewerRef.current?.pickPoint(clientX, clientY);
      pickTimingRef.current.pick = now() - t0;
      if (picked) {
        pickViaRef.current = 'mesh';
        let pos: Vec3 = [picked.position.x, picked.position.y, picked.position.z];
        let n: Vec3 | null = picked.normal ? [picked.normal.x, picked.normal.y, picked.normal.z] : null;
        if (!n) {
          const plane = splatSurfaceNormal(picked.position);
          if (plane) {
            n = faceToward(plane.normal, pos, camPos);
            const d = (pos[0] - plane.point.x) * n[0] + (pos[1] - plane.point.y) * n[1] + (pos[2] - plane.point.z) * n[2];
            pos = [pos[0] - n[0] * d, pos[1] - n[1] * d, pos[2] - n[2] * d];
          }
        }
        return panelPlacementFromHit({ position: pos, normal: n }, camPos);
      }
      // ★ ② 点云表面点（3DGS 的唯一可信命中）：点墙即墙、点地即地
      const t1 = now();
      let surf = raycastRoomSplat(ray.raycaster.ray);
      // ★ 2026-11-12 实测（点云稀疏的底模，如「恐龙骨架」486k 细杆件）：中心射线常从点云缝隙穿过去
      //   ⇒ 落点退化成"面向相机"的空中点。这里按屏幕邻域（十字+对角，±10/±20px）再试几枪，
      //   取第一处真实表面 —— 与「点哪贴哪」的直觉一致，代价只有几毫秒。
      if (!surf) {
        for (const [dx, dy] of [[10, 0], [-10, 0], [0, 10], [0, -10], [14, 14], [-14, 14], [14, -14], [-14, -14], [24, 0], [-24, 0], [0, 24], [0, -24]]) {
          const r2 = rayFromScreen(clientX + dx, clientY + dy);
          if (!r2) continue;
          const hit2 = raycastRoomSplat(r2.raycaster.ray);
          if (hit2) { surf = hit2; break; }
        }
      }
      pickTimingRef.current.ray = now() - t1;
      if (surf) {
        pickViaRef.current = 'cloud';
        // ★ ③ 邻域平面拟合 → 法线；翻向相机一侧（面板正面朝向房间内部）
        let pos: Vec3 = [surf.x, surf.y, surf.z];
        const t2 = now();
        const plane = splatSurfaceNormal(surf);
        pickTimingRef.current.nrm = now() - t2;
        let n: Vec3 | null = null;
        if (plane) {
          n = faceToward(plane.normal, pos, camPos);
          const d = (pos[0] - plane.point.x) * n[0] + (pos[1] - plane.point.y) * n[1] + (pos[2] - plane.point.z) * n[2];
          pos = [pos[0] - n[0] * d, pos[1] - n[1] * d, pos[2] - n[2] * d];
        }
        return panelPlacementFromHit({ position: pos, normal: n }, camPos);
      }
      // 兜底：点云索引缺席（尚未建好/非高斯）时沿视线取相机距离处的点，朝向相机
      pickViaRef.current = 'fallback';
      const d = currentCamDist();
      const p = ray.raycaster.ray.at(d, new THREE.Vector3());
      return panelPlacementFromHit({ position: [p.x, p.y, p.z], normal: null }, camPos);
    },
    [viewerRef, rayFromScreen, currentCamDist, raycastRoomSplat, splatSurfaceNormal],
  );

  /**
   * ★ 2026-11-10（用户："尤其贴墙很不合理，模型作品那就无缝贴合到模型上做好标签展示"）
   *   根因：落位只认**底模/房间**（pickPoint 对房间、raycastRoomSplat 找房间表面）——
   *   点在商品模型上时，标签会飞到它**身后的墙**上，这就是"贴墙不合理"。
   *
   *   本函数做「先看点到谁」：命中商品实例 → 贴该实例真实表面，并返回 instanceId；
   *   调用方把锚点折成**实例局部坐标**后落库 ⇒ 模型一移动/旋转，标签跟着走。
   *   网格族用三角面法线（精确贴面）；高斯族无三角面时用包围盒交点 + 面向观察者。
   *
   *   命中门槛：射线**穿过包围盒**（via='box'，可信）或屏幕内 ≤24px（点在模型本体上）；
   *   只是"附近"（旧选中用 40px 容差）不算，避免点空白处误挂到旁边的模型。
   */
  const computeAttachPlacement = useCallback(
    (clientX: number, clientY: number): { instanceId: string; anchorWorld: THREE.Vector3; rotationY: number; snapped: PanelPlacement['snapped'] } | null => {
      const ray = rayFromScreen(clientX, clientY);
      if (!ray) return null;
      const picked = pickDropTarget({
        raycaster: ray.raycaster,
        camera: ray.camera,
        width: ray.rect.width,
        height: ray.rect.height,
        px: clientX - ray.rect.left,
        py: clientY - ray.rect.top,
        candidates: buildCandidates(),
        minAllowPx: 40,
        radiusScale: 1.2,
      });
      if (!picked.id || !picked.world) return null;
      if (picked.via === 'screen') {
        const d = picked.diag.find((r) => r.id === picked.id)?.screenDistPx ?? Infinity;
        if (!(d <= 24)) return null; // 只是"在附近"，不是点在模型上
      }
      const obj = getObject3D(picked.id);
      const cam = viewerRef.current?.getCamera();
      const camPos: Vec3 = cam ? [cam.position.x, cam.position.y, cam.position.z] : [0, 1.6, 5];
      let hits: THREE.Intersection[] = [];
      try {
        if (obj) hits = ray.raycaster.intersectObject(obj, true);
      } catch {
        /* 高斯族不支持射线求交 → 走包围盒交点 */
      }
      const h = hits[0];
      const pos = h?.point ?? picked.world;
      let normal: Vec3 | null = null;
      if (h?.face) {
        const n = h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize();
        // ★ 必须翻向观察者：GLB 面法线可能朝模型内部（双面材质/绕序）——
        //   不翻的话面板法线指向模型里，FrontSide 贴片直接看不见（实测"放了没反应"）。
        normal = faceToward([n.x, n.y, n.z], [pos.x, pos.y, pos.z], camPos);
      }
      const pl = panelPlacementFromHit({ position: [pos.x, pos.y, pos.z], normal }, camPos);
      return {
        instanceId: picked.id,
        anchorWorld: new THREE.Vector3(pl.anchor[0], pl.anchor[1], pl.anchor[2]),
        rotationY: pl.rotationY,
        snapped: pl.snapped,
      };
    },
    [rayFromScreen, buildCandidates, getObject3D, viewerRef],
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

  /**
   * 实例世界中心：包围盒中心；高斯退化盒回退「底面中心 + 视觉半高」。
   * focusInstance 与「环绕选中对象」共用，避免两套中心算法。
   */
  const instanceWorldCenter = useCallback(
    (instanceId: string): { center: THREE.Vector3; radius: number } | null => {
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
      if (!center) {
        const inst = docRef.current.instances.find((it) => it.instanceId === instanceId);
        const base = new THREE.Vector3();
        if (obj) obj.getWorldPosition(base);
        else if (m) base.setFromMatrixPosition(m);
        else base.set(0, 0, 0);
        if (inst?.fit && typeof inst.fit.modelHeightM === 'number') {
          const h = inst.fit.modelHeightM * Math.max(0.01, inst.transform.scale);
          center = base.clone().add(new THREE.Vector3(0, h / 2, 0));
          radius = Math.max(0.15, h / 2);
        } else {
          center = base;
        }
      }
      return center ? { center, radius } : null;
    },
    [getObject3D, getMatrix],
  );

  /** 双击聚焦到某个商品实例：目标 = 包围盒中心（高斯退化盒则用实例原点），距离按半径取 */
  const focusInstance = useCallback(
    (instanceId: string) => {
      const hit = instanceWorldCenter(instanceId);
      if (!hit) return;
      focusCameraOn(hit.center, Math.max(1.0, hit.radius * 2.4));
    },
    [instanceWorldCenter, focusCameraOn],
  );

  /**
   * 把 OrbitControls 的旋转中心贴到选中对象（相机与 target 同量平移）：
   * 当前画面保持不动，但后续左键旋转会围绕小模型，而不是围绕大厅原点。
   * 左栏选择已经走 focusInstance 动画，这里只处理画布点选 / 编号 pin 选择。
   */
  const retargetOrbitToInstance = useCallback(
    (instanceId: string) => {
      const oc = viewerRef.current?.getOrbitControls?.();
      const cam = viewerRef.current?.getCamera();
      const hit = instanceWorldCenter(instanceId);
      if (!oc || !cam || !hit) return;
      // 若上一次“回到机位/聚焦”动画还在跑，先抢占令牌：否则旧动画下一帧会把
      // 刚平移的 camera/target 覆盖回去，表现为“环绕中心刚贴好又漂走”。
      flyTokenRef.current += 1;
      isCamAnimatingRef.current = false;
      const delta = hit.center.clone().sub(oc.target);
      if (delta.lengthSq() < 1e-8) return;
      oc.target.add(delta);
      cam.position.add(delta);
      oc.update();
    },
    [instanceWorldCenter, viewerRef],
  );

  useEffect(() => {
    if (!ready || !editor.orbitSelected || !selectedId || selectedId === ROOM_SELECTION_ID) return;
    if (selectSource !== 'canvas' && selectSource !== 'idle') return;
    retargetOrbitToInstance(selectedId);
    // ★ 2026-10-29 依赖改为「选择发生」这一事件（与 4282 行定位 effect 同一口径）：
    //   旧写法把 retargetOrbitToInstance 放进依赖，而它经 instanceWorldCenter ← getMatrix
    //   拿到的正是「每次渲染新身份」的闭包 ⇒ 本 effect 在**每一次** Provider 重渲染都重跑，
    //   商品一移动就把相机+目标瞬移过去（拖拽松手提交时最明显）。
    //   语义本注释早就写死了：「这里只处理画布点选 / 编号 pin 选择」= 只在选中动作时贴一次中心。
  }, [ready, selectSeq, editor.orbitSelected, retargetOrbitToInstance]);

  /**
   * 面板编辑期间镜头冻结：选中面板就取消在途“聚焦/回到机位”等相机动画。
   * 面板 Gizmo 本身已有 S3.8/S3.21 相机守卫，这里补上“选中面板前动画还在跑”的入口。
   */
  useEffect(() => {
    if (!selectedPanelId) return;
    flyTokenRef.current += 1;
    isCamAnimatingRef.current = false;
  }, [selectedPanelId]);

  // ── ★ 跟随选中商品（2026-10-25 用户诉求）──
  //   商品世界位置变化 → 把「轨道目标 + 相机位置」同向平移同样位移，使商品留在原视野位置
  //   （解决「移动商品后跑出视野、镜头还停在底模空旷处」）。
  //   ★ 拖拽过程中刻意不跟随：TransformControls / Alt 直拖的拖拽数学基于相机射线，
  //     拖拽中同步移相机会与射线求交互相反馈（抖动/跑飞）。松手也不补账——见下方基准粘连。
  const followPrevRef = useRef<THREE.Vector3 | null>(null);
  const followSelRef = useRef<string | null>(null);
  useEffect(() => {
    // 换选中对象 → 重置基准，避免把 A 的位移当成 B 的位移导致镜头瞬移
    if (followSelRef.current !== selectedId) {
      followSelRef.current = selectedId;
      followPrevRef.current = null;
    }
    if (!editor.followSelected || !selectedId || selectedId === ROOM_SELECTION_ID) {
      followPrevRef.current = null;
      return;
    }
    const obj = getObject3D(selectedId);
    if (!obj) { followPrevRef.current = null; return; }
    const cur = new THREE.Vector3();
    obj.getWorldPosition(cur);
    // ★ 拖拽进行中：把基准一路贴著对象走 ⇒ 松手时 delta≈0 ⇒ 镜头不追。
    //   本 effect 只在对象**真的跑出视野**（见下方 NDC 闸）才动镜头，所以拖拽期不粘基准的话，
    //   一次拖出画面就会在松手那刻被补成「相机按对象位移同量平移」= 对象在屏幕上纹丝不动。
    //   注：2026-10-29 逐帧取证（tests/_drag_cam_trace.mjs）另查出一条**与本源无关**的同类位移
    //   ——retargetOrbitToInstance 因 getMatrix 引用不稳而每帧重跑，已在该 effect 处修掉；
    //   这里只负责「跟随」这一路。非拖拽位移（数值输入/列表）照旧跟随。
    if (draggingRef.current || bodyDragRef.current) { followPrevRef.current = cur.clone(); return; }
    const prev = followPrevRef.current;
    followPrevRef.current = cur.clone();
    if (!prev) return;
    const dx = cur.x - prev.x, dy = cur.y - prev.y, dz = cur.z - prev.z;
    if (dx * dx + dy * dy + dz * dz < 1e-10) return;
    const oc = viewerRef.current?.getOrbitControls?.();
    const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
    if (!oc || !cam) return;
    // ★★ 2026-10-25 语义修正（用户实测「拖 XYZ 镜头跟着跑 / 一拽就托很远」）：
    //   旧写法把 camera 与 target **同量平移对象位移** ⇒ 对象在屏幕上纹丝不动、相机反被拖着跑；
    //   拖拽多次后镜头累积漂到荒地（实测俯视水面）。编辑器正确反馈 = 对象在动、相机不动。
    //   新语义：**只在对象真的跑出视野时才平滑带回**——把对象投影到 NDC，
    //   超出安全边界（|x|>0.85 / |y|>0.85）或跑到相机背后才动镜头，正常小幅移动一律不动。
    const ndc = cur.clone().project(cam);
    const outside =
      ndc.z < -1 || ndc.z > 1 ||                                  // 相机背后 / 超出远裁剪
      Math.abs(ndc.x) > 0.85 || Math.abs(ndc.y) > 0.85;           // 贴边或出画
    if (!outside) return;   // 还在视野内 ⇒ 相机纹丝不动（这是本次修复的关键一行）
    // 带回：保持当前视线方向与距离，只把轨道目标移到对象上（平滑、可打断）
    const offset = cam.position.clone().sub(oc.target);
    animateCameraTo(cur.clone(), cur.clone().add(offset));
  }, [selectedId, editor.followSelected, doc.instances, getObject3D, viewerRef, animateCameraTo]);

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
      // ★ 2026-11-09（用户：Shift+拖航点没反应）：数字牌只有 18px，raycast 常落空。
      //   兜底按**屏幕距离**拾取：投影所有数字牌，取离光标最近且 ≤22px 的那个。
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      const canvasEl = stageRef.current?.querySelector('canvas') as HTMLCanvasElement | null;
      if (cam && canvasEl) {
        const r = canvasEl.getBoundingClientRect();
        let best: string | null = null;
        let bestD = 22;
        for (const o of objs) {
          const v = o.position.clone().project(cam);
          if (v.z >= 1) continue;
          const sx = r.left + (v.x * 0.5 + 0.5) * r.width;
          const sy = r.top + (-v.y * 0.5 + 0.5) * r.height;
          const d = Math.hypot(sx - clientX, sy - clientY);
          if (d < bestD) { bestD = d; best = (o.userData.wpId as string) ?? null; }
        }
        return best;
      }
      return null;
    },
    [rayFromScreen, viewerRef],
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
      // ★ 2026-11-27 框选：select 工具 + Shift + 空白处起拖 → 拉框；起点命中对象时仍走 Shift+点击
      if (tool === 'select' && e.shiftKey && e.button === 0) {
        const ray = rayFromScreen(e.clientX, e.clientY);
        const onPanel = ray ? pickPanel(ray.raycaster) : null;
        const onInst = pickInstanceAt(e.clientX, e.clientY);
        const onWp = pickWaypointAt(e.clientX, e.clientY);
        if (!onPanel && !onInst && !onWp && Date.now() - gizmoHitAtRef.current > 300) {
          const box = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY };
          boxSelRef.current = box;
          setBoxSel(box);
          const oc = viewerRef.current?.getOrbitControls?.();
          if (oc) { boxSelPrevEnabledRef.current = oc.enabled; oc.enabled = false; }
          stageRef.current?.classList.add('is-boxsel');
          try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
          e.stopPropagation();
          return;
        }
      }
      // ★ P2-4 本体直拖的发起已迁到「捕获阶段 pointerdown 监听」（见下方 useEffect）：
      //   在 OrbitControls 之前抢先禁用控制器，彻底杜绝「拖拽前几像素先旋转相机」。
      //   此处不再处理 Alt 直拖，仅保留航点拖拽（轨道编辑态）。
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
    [tool, pickWaypointAt, rayFromScreen, viewerRef, pickPanel, pickInstanceAt],
  );

  /** 航点拖拽：移动（实时移动标记 + 更新管道预览；不改文档） */
  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent) => {
      // ★ 框选：更新屏幕矩形（不触发相机/HUD 其它逻辑）
      if (boxSelRef.current) {
        const next = { ...boxSelRef.current, x1: e.clientX, y1: e.clientY };
        boxSelRef.current = next;
        setBoxSel(next);
        return;
      }
      // ★ P2-4 本体直拖：Alt + 拖商品本体 → 沿拖拽平面移动该实例
      const bd = bodyDragRef.current;
      if (bd) {
        if (e.pointerId !== bd.pointerId) return;
        if (!bd.moved) {
          // 位移阈值 4px：阈值内算「点击选中」，不启动拖拽（不与点选/OrbitControls 抢输入）
          if (Math.hypot(e.clientX - bd.startX, e.clientY - bd.startY) < 4) return;
          bd.moved = true;
          const oc0 = viewerRef.current?.getOrbitControls?.();
          if (oc0) oc0.enabled = false; // 视角控制权交给拖拽（捕获监听已在按下时禁用，此处双保险）
          setEngineSortFrozen(viewerRef.current, true);
          stageRef.current?.classList.add('is-alt-drag');
        }
        const ray = rayFromScreen(e.clientX, e.clientY);
        const hit = new THREE.Vector3();
        if (ray && ray.raycaster.ray.intersectPlane(bd.plane, hit) && Number.isFinite(hit.x)) {
          // 世界位移 → 每个成员按各自父级落到新世界坐标（以按下瞬间为基准，避免逐帧累加漂移）
          const deltaWorld = hit.clone().sub(bd.startHit);
          for (const g of bd.group) {
            const world = g.startWorld.clone().add(deltaWorld);
            const parent = g.obj.parent;
            if (parent) g.obj.position.copy(parent.worldToLocal(world));
            else g.obj.position.copy(world);
          }
          // ★ 拖中预览写回 store（silent，不进撤销栈）。
          //   原实现在**每个 pointermove 事件**里 setState：鼠标可达 120Hz ⇒ 每秒上百次
          //   Provider 全页重渲染（实测 Alt 直拖 1.97s 里 15 次渲染 + 最大画面空洞 868ms）。
          //   现与 Gizmo 同节奏按 33ms 合帧，落库前**重读对象当前位姿**，并且整段写库标成
          //   可打断过渡（任务#5）；React 回灌 applyTransform 那一跳则由 isTransformOwner
          //   在拖拽期直接跳过（对象此刻就是唯一真源）。
          const now = performance.now();
          if (!bd.writeRaf && now - bd.lastWriteAt >= DRAG_WRITE_INTERVAL_MS) {
            bd.lastWriteAt = now;
            bd.writeRaf = requestAnimationFrame(() => {
              bd.writeRaf = 0;
              const live = bodyDragRef.current;
              if (!live) return;
              const entries = live.group.map((g) => {
                const t = readInstanceTransform(g.obj, getBasis(g.id));
                const pos = clampSceneAnchor([t.x, t.y, t.z], sceneBoundsRef.current);
                return { id: g.id, pos };
              });
              startTransition(() => silent((d) => (bodyDragRef.current !== live ? d : ({
                ...d,
                instances: d.instances.map((it) => {
                  const entry = entries.find((x) => x.id === it.instanceId);
                  return entry ? { ...it, transform: { ...it.transform, position: entry.pos } } : it;
                }),
              }))));
            });
          }
        }
        return;
      }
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
  /**
   * ★ P2-4 本体直拖收尾（捕获监听与 React pointerup 共用的单一真源）：交还视角控制权 + 落库（进撤销栈）。
   * 拖拽期间 OrbitControls 已被捕获监听禁用，此处统一还原；松手提交一次 commit（撤销友好）。
   */
  const endBodyDrag = useCallback(() => {
    const bd = bodyDragRef.current;
    if (!bd) return;
    bodyDragRef.current = null;
    if (bd.writeRaf) cancelAnimationFrame(bd.writeRaf);   // 合帧预览作废：以下面的 commit 为准
    setEngineSortFrozen(viewerRef.current, false);
    stageRef.current?.classList.remove('is-alt-drag');
    if (dragBadgeRef.current) dragBadgeRef.current.style.display = 'none';
    const oc0 = viewerRef.current?.getOrbitControls?.();
    if (oc0) oc0.enabled = true; // ★ 还原视角控制权（捕获监听在按下时已禁用）
    try {
      const c = stageRef.current?.querySelector('canvas');
      if (c && bd.pointerId != null) (c as HTMLElement).releasePointerCapture?.(bd.pointerId);
    } catch { /* ignore */ }
    if (!bd.moved) return; // 没移动 = 点击，交给 click 去选中
    bodyDragEndAtRef.current = Date.now(); // 吞掉随后的 click
    const entries = bd.group.map((g) => {
      const t = readInstanceTransform(g.obj, getBasis(g.id));
      const pos = clampSceneAnchor([t.x, t.y, t.z], sceneBoundsRef.current);
      return { id: g.id, pos };
    });
    commit((d) => ({
      ...d,
      instances: d.instances.map((it) => {
        const entry = entries.find((x) => x.id === it.instanceId);
        return entry ? { ...it, transform: { ...it.transform, position: entry.pos } } : it;
      }),
    }), bd.baseDoc);
  }, [commit, clampSceneAnchor, readInstanceTransform, getBasis, viewerRef, bodyDragEndAtRef, sceneBoundsRef, setEngineSortFrozen]);

  /**
   * ★ P2-4 增强（借鉴 Blender / DeepSeek 展品标注 demo 的「Alt 拖拽移动」手感）：
   *   在「捕获阶段」抢在 OrbitControls 之前处理 Alt+左键 命中商品本体 → 立即禁用 OrbitControls，
   *   彻底杜绝「拖拽前几像素先触发相机旋转」；沿「屏幕平面(纯 Alt) / 地面 XZ(Shift+Alt)」移动模型，
   *   并记录偏移避免"跳到鼠标处"。普通左键仍交给 OrbitControls 旋转视角（零现有行为破坏）。
   *   注册在 stageRef 捕获阶段：原生事件在到达 canvas（OrbitControls 监听所在）之前先经过祖先捕获，
   *   故本监听稳定先于 OrbitControls 执行。所有变化项读 ref，effect 仅注册一次。
   */
  useEffect(() => {
    // ★ P2-4 增强（借鉴 Blender / DeepSeek 展品标注 demo 的「Alt 拖拽移动」手感）。
    // 注意：监听全部挂 window（捕获阶段），不在 effect 顶部对 stage 做早返回——
    // 否则「stage 尚未挂载 → 监听未注册」会让 Alt/Shift 提示与 Alt 直拖全部失效。
    // stage 仅用于 contains 守卫与 setPointerCapture 目标，缺失时各操作以 ?. 安全跳过。

    const onAltPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !e.altKey) return;
      if (flyModeRef.current) return;
      if (toolRef.current !== 'select') return;
      if (!stageRef.current || !stageRef.current.contains(e.target as Node)) return; // 仅在画布内
      const hitId = pickInstanceAtRef.current(e.clientX, e.clientY);
      if (!hitId) return;
      if (lockedIdsRef.current.includes(hitId)) return; // 锁定对象不允许 Alt 直拖
      const obj = getObject3D(hitId);
      if (!obj) return;
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      const camDir = new THREE.Vector3();
      if (cam) cam.getWorldDirection(camDir); else camDir.set(0, 0, -1);
      const startWorld = new THREE.Vector3();
      obj.getWorldPosition(startWorld);
      const ground = e.shiftKey;
      const plane = new THREE.Plane();
      if (ground) plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), startWorld);
      else plane.setFromNormalAndCoplanarPoint(camDir.clone().negate(), startWorld); // ★ Blender 式屏幕平面（法线朝相机）
      const ray0 = rayFromScreen(e.clientX, e.clientY);
      const startHit = new THREE.Vector3();
      const ok = !!ray0 && !!ray0.raycaster.ray.intersectPlane(plane, startHit) && Number.isFinite(startHit.x);
      if (!ok) startHit.copy(startWorld);
      // ★ 2026-11-27 整组拖拽：按下对象属于多选集 → 整组一起动（同一位移）
      const groupIds = (selectedIdsRef.current.includes(hitId) && selectedIdsRef.current.length > 1
        ? selectedIdsRef.current
        : [hitId]).filter((id) => !lockedIdsRef.current.includes(id) && !hiddenIdsRef.current.includes(id));
      const group: Array<{ id: string; obj: THREE.Object3D; startWorld: THREE.Vector3; startLocal: THREE.Vector3 }> = [];
      for (const gid of groupIds) {
        const gObj = gid === hitId ? obj : getObject3D(gid);
        if (!gObj) continue;
        const sw = new THREE.Vector3();
        gObj.getWorldPosition(sw);
        group.push({ id: gid, obj: gObj, startWorld: sw, startLocal: gObj.position.clone() });
      }
      bodyDragRef.current = {
        id: hitId, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
        plane, startHit, obj, startLocal: obj.position.clone(), group, moved: false, ground,
        writeRaf: 0, lastWriteAt: 0,
        baseDoc: docRef.current,
      };
      const oc = viewerRef.current?.getOrbitControls?.();
      if (oc) oc.enabled = false; // ★ 关键：在 OrbitControls 的 pointerdown 之前禁用，杜绝拖拽初段相机旋转
      try { (e.target as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
      // 注：不 preventDefault —— 否则可能抑制随后的 click，使 Alt+单击（无拖动）无法选中商品
      stageRef.current?.classList.add('is-alt-drag');
      if (dragBadgeRef.current) {
        dragBadgeRef.current.style.display = 'block';
        dragBadgeRef.current.textContent = group.length > 1
          ? `✥ 整组移动（${group.length}）`
          : ground ? '✥ 沿地面移动' : '✥ 屏幕平面移动';
      }
    };
    // ★ 捕获挂 window：保证早于 OrbitControls（canvas 上的原生监听），且不受 stage 挂载时序影响
    window.addEventListener('pointerdown', onAltPointerDown, true);

    // ★ Alt/Shift 状态：光标提示 + 拖拽中切换地面/屏幕模式时同步角标文案
    const onAltKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        if (!e.repeat && !bodyDragRef.current) stageRef.current?.classList.add('is-alt-held');
      }
      // 注：地面/屏幕模式在「按下瞬间」读取（e.shiftKey，见 onAltPointerDown），与 Blender/demo 一致。
      // 拖拽中切换 Shift 不重算拖拽平面 → 若此处只改标签/标志会让"角标说地面、物体却按屏幕平面移动"，
      // 属误导性假象，故不处理 Shift 中途切换。要地面模式请在按下 Alt 前/同时按住 Shift。
    };
    const onAltKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') stageRef.current?.classList.remove('is-alt-held');
    };
    const onAltBlur = () => {
      stageRef.current?.classList.remove('is-alt-held');
      if (bodyDragRef.current) endBodyDrag(); // ★ 失焦兜底：避免拖拽卡在"已接管"态（窗口切走后 pointerup 可能丢失）
    };
    window.addEventListener('keydown', onAltKeyDown);
    window.addEventListener('keyup', onAltKeyUp);
    window.addEventListener('blur', onAltBlur);

    return () => {
      window.removeEventListener('pointerdown', onAltPointerDown, true);
      window.removeEventListener('keydown', onAltKeyDown);
      window.removeEventListener('keyup', onAltKeyUp);
      window.removeEventListener('blur', onAltBlur);
    };
  }, [getObject3D, rayFromScreen, viewerRef, endBodyDrag]);

  const handleStagePointerUp = useCallback(
    (e: React.PointerEvent) => {
      // ★ 框选收尾：按实例世界中心投影是否落在矩形内 → setSelection（一次选中，进 Gizmo 互斥闸）
      if (boxSelRef.current) {
        const b = boxSelRef.current;
        boxSelRef.current = null;
        setBoxSel(null);
        stageRef.current?.classList.remove('is-boxsel');
        const oc = viewerRef.current?.getOrbitControls?.();
        if (oc) oc.enabled = boxSelPrevEnabledRef.current;
        const rect = stageRef.current?.getBoundingClientRect();
        const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
        if (rect && cam) {
          const minX = Math.min(b.x0, b.x1);
          const maxX = Math.max(b.x0, b.x1);
          const minY = Math.min(b.y0, b.y1);
          const maxY = Math.max(b.y0, b.y1);
          const v = new THREE.Vector3();
          const ids: string[] = [];
          for (const it of docRef.current.instances) {
            if (hiddenIdsRef.current.includes(it.instanceId)) continue;
            const obj = getObject3D(it.instanceId);
            if (!obj) continue;
            obj.getWorldPosition(v);
            v.project(cam);
            if (v.z > 1) continue;
            const px = rect.left + (v.x * 0.5 + 0.5) * rect.width;
            const py = rect.top + (-v.y * 0.5 + 0.5) * rect.height;
            if (px >= minX && px <= maxX && py >= minY && py <= maxY) ids.push(it.instanceId);
          }
          setSelection(ids);
        }
        return;
      }
      // ★ P2-4 本体直拖收尾：交还视角控制权 + 落库（进撤销栈）——统一走 endBodyDrag 单一真源
      if (bodyDragRef.current) {
        endBodyDrag();
        return;
      }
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
    [tool, viewerRef, commit, getObject3D, setSelection],
  );

  /** ★ 轨道预览：沿航点轨迹走一遍（编辑器「预览巡航」调用 RoomPanel.previewPathRef） */
  const previewPath = useCallback((speedScale?: number) => {
    const vr = viewerRef.current;
    const oc = vr?.getOrbitControls?.();
    const cam = vr?.getCamera() as THREE.PerspectiveCamera | null;
    const sampler = buildCruiseSampler(doc.cruise);
    if (!vr || !oc || !cam || !sampler) return; // 航点不足 → 不巡航

    const token = ++previewTokenRef.current;
    if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current);
    // ★ 2026-11-09：巡航也是「本函数自管 rAF 改相机」，必须按住渲染循环，
    //   否则 editor 档空闲自停后相机在走、画面不动（用户报「播放没有效果」）。
    const holdKey = `cruise-preview-${token}`;
    vr.setContinuousRender?.(holdKey, true);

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
      if (previewReleaseRef.current === releaseControls) previewReleaseRef.current = null;
      // ★ 先摘 seize 监听器（无论是否触发过），再归还控制器——两者必须成对，防监听器累积
      previewSeizeCleanupRef.current?.();
      previewSeizeCleanupRef.current = null;
      vr.setContinuousRender?.(holdKey, false); // 归还渲染循环（幂等）
      vr.requestRender?.();                     // 收尾那一帧必须画出来
      cruiseProgressRef?.current?.(null);       // 播放头归零（页面据此熄灭「播放中」）
      const prev = previewOcRestoreRef.current;
      if (!prev) return;
      previewOcRestoreRef.current = null;
      try {
        oc.autoRotate = prev.autoRotate;
        oc.enableDamping = prev.damping;
      } catch { /* ignore */ }
    };

    previewReleaseRef.current = releaseControls;   // 供「再点一次停止」
    // ★ 编辑器预览倍速（成片速度不动；只让作者用 1×/2×/4×/8× 快速看完整条线）
    const baseSpeed = effectiveCruiseSpeed(doc.cruise, sampler.length);
    const speed = baseSpeed * (typeof speedScale === 'number' && speedScale > 0 ? speedScale : 1);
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
      cruiseProgressRef?.current?.(u);   // 时间轴播放头跟随（0~1）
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
  }, [viewerRef, doc.cruise, cruiseProgressRef]);

  // ★ 把预览函数挂到页面层 ref（RoomPanel「预览巡航」调用）；卸载时清空
  useEffect(() => {
    if (previewPathRef) previewPathRef.current = previewPath;
    return () => {
      if (previewPathRef) previewPathRef.current = null;
    };
  }, [previewPath, previewPathRef]);

  /** ★ 停止巡航预览（播放按钮再点一次）：只收尾，不重启（重启会从头飞，像"按了没反应"） */
  const stopPreview = useCallback(() => {
    previewTokenRef.current += 1;
    if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current);
    previewRafRef.current = 0;
    previewReleaseRef.current?.();
    previewReleaseRef.current = null;
  }, []);

  useEffect(() => {
    if (cruiseStopRef) cruiseStopRef.current = stopPreview;
    return () => { if (cruiseStopRef) cruiseStopRef.current = null; };
  }, [stopPreview, cruiseStopRef]);

  // 卸载时确保预览 RAF 被清理 + 控制器守卫释放（2026-09-23 质量审：此前漏释放，
  // 中途卸载会把 pin 过的 autoRotate/damping 状态残留在 viewer 上）
  useEffect(
    () => () => {
      if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current);
      previewSeizeCleanupRef.current?.();
      previewSeizeCleanupRef.current = null;
      // ★ 2026-11-09：中途卸载也要归还巡航的渲染按住（否则循环被永远按住）
      viewerRef.current?.setContinuousRender?.(`cruise-preview-${previewTokenRef.current}`, false);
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
   * ★ 2026-11-14 实例高斯点云拾取：蝴蝶这类 spz 商品是 SplatMesh（无三角面），
   *   raycaster.intersectObject 恒空/抛异常 ⇒ 卡片贴墙/拖拽吸附永远吸不到实例。
   *   取实例 packedSplats 的 centers（局部坐标）做射线管最近点拾取（把射线折到局部空间，
   *   垂距与坐标系无关），与底模 raycastRoomSplat 的 tubeNearestPoint 兜底同语义（点本身在模型上）。
   */
  const pickInstanceSplatWorld = useCallback(
    (instanceId: string, clientX: number, clientY: number): Vec3 | null => {
      const obj = getObject3D(instanceId);
      if (!obj) return null;
      // 找带 packedSplats 的高斯对象（obj 本身或子孙）。spz 商品加载为带 packedSplats 的
      //   Object3D/SplatMesh，isGaussianObject 依赖 userData.kind，这里直接用 packedSplats 判定更鲁棒。
      let g: THREE.Object3D | null = null;
      if ((obj as unknown as { packedSplats?: unknown }).packedSplats) g = obj;
      else obj.traverse((c) => { if (!g && (c as unknown as { packedSplats?: unknown }).packedSplats) g = c as THREE.Object3D; });
      if (!g) return null;
      const packed = (g as unknown as {
        packedSplats?: { getNumSplats(): number; getSplat(i: number): { center: THREE.Vector3 } };
      }).packedSplats;
      const total = packed?.getNumSplats?.() ?? 0;
      if (!packed || total === 0) return null;
      const r = rayFromScreen(clientX, clientY);
      if (!r) return null;
      const ray = r.raycaster.ray;
      // 采样 centers：蝴蝶级小商品点少（数万）全量；大商品采样到 30 万避免卡点击
      const step = Math.max(1, Math.floor(total / 300000));
      const v = new THREE.Vector3();
      const flat = new Float32Array(Math.ceil(total / step) * 3);
      let n = 0;
      for (let i = 0; i < total; i += step) {
        v.copy(packed.getSplat(i).center);
        if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
          flat[n * 3] = v.x; flat[n * 3 + 1] = v.y; flat[n * 3 + 2] = v.z; n += 1;
        }
      }
      if (n === 0) return null;
      g.updateWorldMatrix(true, false);
      const inv = new THREE.Matrix4().copy(g.matrixWorld).invert();
      const lo = ray.origin.clone().applyMatrix4(inv);
      const ld = ray.direction.clone().transformDirection(inv).normalize();
      const hit = tubeNearestPoint(flat.subarray(0, n * 3), lo.x, lo.y, lo.z, ld.x, ld.y, ld.z, 0.5);
      if (!hit) return null;
      const w = new THREE.Vector3(hit.x, hit.y, hit.z).applyMatrix4(g.matrixWorld);
      return [w.x, w.y, w.z];
    },
    [getObject3D, rayFromScreen],
  );

  /**
   * P1-2：射线命中「已选中实例」的表面 → 取命中点的**模型局部坐标**作为新枢轴。
   * 复用 worldToLocal（与热点投影/落点同一矩阵链）把世界命中折回实例局部域，
   * 该域正是 fit.pivot 的存放域（与 pivotFromMeansBox 同源），直接可账。
   * 命中失败（如高斯无三角面）返回 null → 调用方回退到原有聚焦行为。
   */
  const raycastInstanceSurface = useCallback(
    (instanceId: string, clientX: number, clientY: number): [number, number, number] | null => {
      const obj = getObject3D(instanceId);
      if (!obj) return null;
      const r = rayFromScreen(clientX, clientY);
      if (!r) return null;
      let hits: THREE.Intersection[] = [];
      try {
        hits = r.raycaster.intersectObject(obj, true);
      } catch {
        return null; // 高斯族射线求交不支持
      }
      if (!hits.length || !hits[0].point) return null;
      const local = worldToLocal(instanceId, hits[0].point.clone());
      if (!local) return null;
      return [local.x, local.y, local.z];
    },
    [getObject3D, rayFromScreen, worldToLocal],
  );

  /**
   * P1-2：把已选中实例的枢轴设到指定的局部点（双击表面触发）。
   * 用 reRootPivot（= compensatePivot(t, new−old)）重补偿摆放位置，
   * 使枢轴迁移前后**视觉完全一致**；silent 更新不进撤销栈。
   * 与 S2-6 的 handlePivotFix 分流：handlePivotFix 仅处理「首次归一 + 记账」，
   * 本函数专门处理「显式重生根（old 可能≠0）」，互不污染。
   */
  const setPivotAtSurface = useCallback(
    (instanceId: string, localPivot: [number, number, number]) => {
      silent((d) => ({
        ...d,
        instances: d.instances.map((it) => {
          if (it.instanceId !== instanceId) return it;
          const oldPivot = (it.fit?.pivot as [number, number, number] | undefined) ?? [0, 0, 0];
          const newTransform = reRootPivot(it.transform, oldPivot, localPivot);
          return {
            ...it,
            transform: newTransform,
            fit: { ...it.fit, pivot: localPivot, pivotDone: true },
          };
        }),
      }));
    },
    [silent],
  );

  /**
   * 双击画布：
   * ① 双击「未选中」商品 → 选中 + 镜头凑近该商品；
   * ② 双击「已选中」商品表面 → P1-2 设原点(pivot)到命中点（命中失败回退聚焦）；
   * ③ 双击底模/空白 → 镜头对准点击点并拉近（高斯底模射线失效时，沿视线方向取等距点兜底）。
   *    解决「模型在场景另一头，找不到/看不清」——双击哪里就飞到哪里。
   */
  /**
   * ★ 2026-10-25 单击/双击「准度」核心：沿点击射线取**近似表面点**。
   *   旧实现取 `ray.at(curDist)`（相机距离处的点）——该点在你点的墙面**后方**，聚焦必然不准。
   *   现改为：视线 ∩ 底模拾取盒（网格=安全域盒 / 高斯=分位数采样盒）的**入点** ≈ 可见表面；
   *   相机在盒内时 intersectBox 返回出射点可能很远 → 钳到当前轨道距离（不劣化于旧兜底）；
   *   无盒或射线不交盒（点天空）→ 退回 ray.at(curDist) 旧兜底。
   */
  const pickRaySurfacePoint = useCallback(
    (clientX: number, clientY: number): { point: THREE.Vector3; dist: number } | null => {
      const ray = rayFromScreen(clientX, clientY);
      if (!ray) return null;
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      const oc = viewerRef.current?.getOrbitControls?.();
      const curDist = cam && oc ? cam.position.distanceTo(oc.target) : 6;
      // ★ 2026-10-27：与落点同源，优先「真实表面深度」（单点 → 邻域容错）。
      //   ★ 绝不再用高斯分位数盒求交：该盒与可见表面错位（Y 偏移数十米），
      //     正是 Base3DViewer 注释里「点击底模镜头拉到空中 / 双击乱飞」的残留路径。
      const picked = viewerRef.current?.pickPoint(clientX, clientY)
        ?? viewerRef.current?.pickPointNear?.(clientX, clientY, 24)
        ?? null;
      if (picked) {
        const p = picked.position;
        return { point: p, dist: Math.min(p.distanceTo(ray.raycaster.ray.origin), curDist) };
      }
      // 网格底模（无深度也可用三角面盒）→ 保留包围盒求交，语义正确
      const sb = sceneBoundsRef.current;
      const box = sb ? new THREE.Box3(new THREE.Vector3(...sb.min), new THREE.Vector3(...sb.max)) : null;
      if (box && !box.isEmpty()) {
        const p = new THREE.Vector3();
        if (ray.raycaster.ray.intersectBox(box, p)) {
          return { point: p, dist: Math.min(p.distanceTo(ray.raycaster.ray.origin), curDist) };
        }
      }
      return { point: ray.raycaster.ray.at(curDist, new THREE.Vector3()), dist: curDist };
    },
    [rayFromScreen, viewerRef],
  );

  // 回填松手吸附用的拾取器（两处 useCallback 刚声明完，后面不会再有变化）
  //   scene 用 computeDropWorld(surfaceOnly)：只认真实表面，点天空返回 null（不会吸到空中）
  surfacePickRef.current = {
    // 返回**世界坐标**命中点（intersectObject 自带世界空间），供 worldToInstanceAnchor 折回锚点域
    inst: (instanceId, x, y) => {
      const obj = getObject3D(instanceId);
      const r = rayFromScreen(x, y);
      if (!obj || !r) return null;
      try {
        const pt = r.raycaster.intersectObject(obj, true)[0]?.point;
        if (pt) return [pt.x, pt.y, pt.z];
      } catch { /* 高斯族射线求交不支持 → 走点云回退 */ }
      // ★ 2026-11-14 高斯实例（蝴蝶）回退：点云射线管最近点拾取
      return pickInstanceSplatWorld(instanceId, x, y);
    },
    scene: (x, y) => {
      // ★ 2026-11-21 跑偏根修：命中排序从「离相机最近」改为「**离主射线垂距最小**」。
      //   旧语义的缺陷（用户截图实测：点机器顶面却吸到正面下部）：俯视时 ±24px 邻域射线
      //   穿过顶面缝隙命中正面点，该点欧氏距离可能比顶面命中更近 ⇒ 被选中 = 跑偏。
      //   垂距最小的语义 = 最贴近「用户视线指向的那个表面」（主射线垂距 0 必然优先）。
      const rayPick = rayFromScreen(x, y)?.raycaster.ray ?? null;
      let best: Vec3 | null = null;
      let bestPerp = Infinity;
      const consider = (pt: Vec3 | null) => {
        if (!pt) return;
        if (!rayPick) { if (!best) best = pt; return; }
        const vx = pt[0] - rayPick.origin.x, vy = pt[1] - rayPick.origin.y, vz = pt[2] - rayPick.origin.z;
        const t = vx * rayPick.direction.x + vy * rayPick.direction.y + vz * rayPick.direction.z;
        if (t <= 0) return;   // 相机背后的命中直接丢弃
        const perp = Math.sqrt(Math.max(0, vx * vx + vy * vy + vz * vz - t * t));
        if (perp < bestPerp) { bestPerp = perp; best = pt; }
      };
      const m = viewerRef.current?.getModel?.() as THREE.Object3D | null;
      if (m && !isGaussianObject(m)) {
        // 网格底模：pickPoint 单枪已含 ±24px 邻域，命中即用户指向的表面
        return computeDropWorld(x, y, true);
      }
      // ★ 2026-11-26 操控性能：**主射线命中即返回**——它的垂距恒为 0，邻域 8 枪不可能更优。
      //   旧实现固定打 9 枪；每条落空的枪在点云缝隙里还会走 tubeNearestPoint 全量兜底，
      //   实测卡片松手一次 36ms、贴墙按钮 80+ 候选更久。缝隙场景仍由下面 8 枪兜底。
      const centerHit = computeDropWorld(x, y, true);
      if (centerHit) return centerHit;
      // 高斯底模：单枪从缝隙穿过时，近邻 8 枪容错（垂距最小者胜）
      for (const [dx, dy] of [[12, 0], [-12, 0], [0, 12], [0, -12], [24, 24], [-24, 24], [24, -24], [-24, -24]]) {
        consider(computeDropWorld(x + dx, y + dy, true));
      }
      // 底模点云索引不含实例（彩虹蝴蝶被显式排除以免误当底模）⇒ 场景级卡片贴墙也要能吸实例表面
      for (const inst of docRef.current.instances) {
        for (const [dx, dy] of [[0, 0], [12, 0], [-12, 0], [0, 12], [0, -12]]) {
          consider(pickInstanceSplatWorld(inst.instanceId, x + dx, y + dy));
        }
      }
      return best;
    },
  };
  // ★ 仅 DEV：探针直接量「屏幕点 → 表面命中」（诊断"圆点吸不住"用）
  if (import.meta.env.DEV) {
    (window as unknown as { __spPickScene?: (x: number, y: number) => Vec3 | null }).__spPickScene = (x, y) => surfacePickRef.current?.scene(x, y) ?? null;
    (window as unknown as { __spSplatIdx?: () => unknown }).__spSplatIdx = () => {
      const idx = roomSplatIndexRef.current;
      const cam = viewerRef.current?.getCamera?.();
      let wbox: unknown = null;
      try {
        const m = viewerRef.current?.getModel?.() as THREE.Object3D | null;
        if (m) {
          m.updateWorldMatrix(true, false);
          const b = new THREE.Box3().setFromObject(m);
          if (!b.isEmpty()) {
            wbox = {
              min: b.min.toArray().map((v) => +v.toFixed(2)),
              max: b.max.toArray().map((v) => +v.toFixed(2)),
            };
          }
        }
      } catch { /* ignore */ }
      return {
        idx: idx ? { pts: Math.round(idx.pts.length / 3), cell: idx.cell, dims: idx.dims, total: idx.total, min: idx.min.toArray().map((v) => +v.toFixed(2)) } : null,
        wbox,
        cam: cam ? cam.position.toArray().map((v) => +v.toFixed(2)) : null,
        roomT: room?.transform ?? null,
      };
    };
  }

  /**
   * 一键贴墙：把卡的锚点吸到「卡盒中心」视线下的真实表面（近邻 13 枪容错），
   * 卡片的屏幕位置保持不变（锚点换位后用 offsetPx 补回来）。
   * 返回 false = 卡中心附近确实没有表面（例如卡被拖到天空里）。
   */
  const snapCardToSurface = useCallback((id: string): boolean => {
    const d = docRef.current;
    const card = cardsOf(d.data).find((c) => c.id === id);
    const pickers = surfacePickRef.current;
    const el = stageRef.current;
    if (!card || !pickers || !el) return false;
    const node = document.querySelector(`[data-ov-id="${id}"]`);
    const r = node?.getBoundingClientRect();
    const sr = el.getBoundingClientRect();
    const cx = r ? r.left + r.width / 2 : sr.left + sr.width / 2;
    const cy = r ? r.top + r.height / 2 : sr.top + sr.height / 2;
    const inst = card.instanceId ? d.instances.find((i) => i.instanceId === card.instanceId) : undefined;
    /**
     * 候选射线：① 先试**圆点自己的投影**（老卡的锚点往往就在模型附近，差一点点而已）；
     * ② 再试卡中心；③ 高斯底模再向下/向四周外扩（悬空卡通常浮在模型上方）。
     *    网格底模的 pickPoint 单枪 70~300ms，只留前两枪（pickPointNear 自带 ±24px 邻域）。
     */
    const cands: Array<[number, number]> = [];
    const aScreen = projectWorldToStage(cardWorldAnchor(card, d.instances));
    if (aScreen) cands.push([sr.left + aScreen[0], sr.top + aScreen[1]]);
    cands.push([cx, cy]);
    // ★ 2026-11-14 蝴蝶等小商品实例：把实例世界位置的屏幕投影加入候选（优先于底模网格），
    //   贴墙才能吸到实例表面 —— 底模点云索引不含实例，光扫底模网格永远命中地面/墙。
    for (const it of d.instances) {
      const obj = getObject3D(it.instanceId);
      if (!obj) continue;
      const wp = new THREE.Vector3();
      obj.getWorldPosition(wp);
      const q = projectWorldToStage([wp.x, wp.y, wp.z]);
      if (q) cands.push([sr.left + q[0], sr.top + q[1]]);
    }
    // 卡常常浮在模型上方 ⇒ 直接把**底模盒在屏幕上的范围**铺成 4×4 网格，
    // 按"离卡中心由近到远"排序去打（悬空再远也能找到模型，且圆点落在卡附近的一侧）
    const b = roomBoundsRef?.current?.();
    if (b) {
      const pts: Array<[number, number]> = [];
      for (const dx of [-0.5, 0.5]) {
        for (const dy of [-0.5, 0.5]) {
          for (const dz of [-0.5, 0.5]) {
            const q = projectWorldToStage([
              b.center[0] + dx * b.size[0], b.center[1] + dy * b.size[1], b.center[2] + dz * b.size[2],
            ]);
            if (q) pts.push([sr.left + q[0], sr.top + q[1]]);
          }
        }
      }
      if (pts.length) {
        const minX = Math.max(sr.left + 4, Math.min(...pts.map((q) => q[0])));
        const maxX = Math.min(sr.right - 4, Math.max(...pts.map((q) => q[0])));
        const minY = Math.max(sr.top + 4, Math.min(...pts.map((q) => q[1])));
        const maxY = Math.min(sr.bottom - 4, Math.max(...pts.map((q) => q[1])));
        const grid: Array<[number, number]> = [];
        for (let i = 1; i <= 4; i++) {
          for (let j = 1; j <= 4; j++) {
            grid.push([minX + ((maxX - minX) * i) / 5, minY + ((maxY - minY) * j) / 5]);
          }
        }
        grid.sort((p, q) => Math.hypot(p[0] - cx, p[1] - cy) - Math.hypot(q[0] - cx, q[1] - cy));
        cands.push(...grid);
      }
    }
    let hit: Vec3 | null = null;
    const t0 = performance.now();
    const anchorWorld0 = cardWorldAnchor(card, d.instances);
    for (const [x, y] of cands) {
      if (x < sr.left + 4 || x > sr.right - 4 || y < sr.top + 4 || y > sr.bottom - 4) continue;
      const h = inst ? pickers.inst(inst.instanceId, x, y) : pickers.scene(x, y);
      if (h) {
        // ★ 2026-11-14 守卫：射线管兜底会命中远处点云（实测离卡 26m），吸过去=圆点乱跑。
        //   只接受离卡片当前锚点 8m 内的表面，远的跳过继续试近处候选。
        const dHit = Math.hypot(h[0] - anchorWorld0[0], h[1] - anchorWorld0[1], h[2] - anchorWorld0[2]);
        if (dHit <= 8) { hit = h; break; }
      }
      if (performance.now() - t0 > 1200) break;   // 网格底模 pickPoint 单枪较贵：给 1.2s 预算
    }
    if (!hit) return false;
    const newAnchor = inst ? worldToInstanceAnchor(hit, inst) : hit;
    // ★ 2026-11-26：卡片中心（锚点+世界偏移）保持不变；只把锚点吸到表面 ——
    //   旧实现用「屏幕 ppm 补偿」，镜头倾斜/深度变化时会算错 ⇒ 松手回弹。
    const offNow = cardOffsetWorldOf(card);
    const center: Vec3 = [anchorWorld0[0] + offNow[0], anchorWorld0[1] + offNow[1], anchorWorld0[2] + offNow[2]];
    const off: Vec3 = [
      Math.max(-40, Math.min(40, center[0] - newAnchor[0])),
      Math.max(-40, Math.min(40, center[1] - newAnchor[1])),
      Math.max(-40, Math.min(40, center[2] - newAnchor[2])),
    ];
    commit((dd) => ({
      ...dd,
      data: {
        ...dd.data,
        cards: cardsOf(dd.data).map((c) => (c.id === id
          ? { ...c, anchor: newAnchor, offsetWorld: off, offsetPx: [0, 0] as [number, number] }
          : c)),
      },
    }));
    viewerRef.current?.requestRender?.();
    return true;
  }, [commit, viewerRef, cardOffsetWorldOf]);

  useEffect(() => {
    if (!snapCardRef) return;
    snapCardRef.current = snapCardToSurface;
    return () => { snapCardRef.current = null; };
  }, [snapCardRef, snapCardToSurface]);

  const handleStageDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      // ★ P2-3 守卫：飞行中双击会误设原点/误聚焦——飞行只看不编辑
      if (flyModeRef.current) return;
      if (tool !== 'select') return;
      const target = e.target as HTMLElement;
      if (target?.closest('.sc-transform-panel')) return;
      // ★ 2026-11-13：双击内容（面板/展签）是"改内容"，不是"聚焦商品"。
      //   不做这道闸，双击展签会同时选中背后的商品并飞镜头（实测右栏直接串到商品、镜头被拉走）。
      const rayContent = rayFromScreen(e.clientX, e.clientY);
      if (rayContent && pickPanel(rayContent.raycaster)) return;

      const pickedId = pickInstanceAt(e.clientX, e.clientY);
      if (pickedId) {
        // ★ P1-2：已选中实例 → 双击其表面 = 设原点(pivot)到命中点；命中失败回退聚焦
        if (pickedId === selectedId) {
          const localPivot = raycastInstanceSurface(pickedId, e.clientX, e.clientY);
          if (localPivot) {
            setPivotAtSurface(pickedId, localPivot);
            return;
          }
        }
        // ★ 即使是同一实例也要重选：把来源升级为 canvas → 挂上 Gizmo 进入编辑态
        select(pickedId, 'canvas');
        focusInstance(pickedId);
        return;
      }

      const curDist = currentCamDist();
      // ★★ 2026-10-25 修复「底模双击失效」（有实测证据）：旧实现走 computeDropWorld，其无表面兜底
      //   是 `ray.at(curDist)`——**正中点击时该点≈当前 target** ⇒ focusCameraOn 退化成「只沿原轴微推」，
      //   既不改变方位、也几乎不拉近（实测 dist 4.045→4.029 ≈ 无效；偏上点击才 4.045→2.215 生效）。
      //   现改为两条明确分支：
      //   ① 有真实表面命中（Spark 原生 SplatMesh.raycast 或深度回读）→ 对准命中点、拉近到 45%；
      //   ② 无表面（高斯 + 深度回读不可用）→ 沿点击射线取「当前距离 60%」处作为目标（目标前移 ⇒ 换方位），
      //      再拉近到 35%（比旧 55% 更明显，双击一定看得见拉近）。
      const picked = viewerRef.current?.pickPoint(e.clientX, e.clientY);
      if (picked) {
        const hit = new THREE.Vector3(picked.position.x, picked.position.y, picked.position.z);
        const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
        const hitDist = cam ? cam.position.distanceTo(hit) : curDist;
        focusCameraOn(hit, Math.max(0.8, hitDist * 0.5)); // 真实表面：对准命中点、拉近到该距离一半
      } else {
        // ★★「双击 = 只拉近」+ 准度修复：目标=「视线∩底模拾取盒入点」≈ 你点的表面
        //   （旧取 ray.at(curDist) 在墙面后方 ⇒ 对不准）；拉近到该点距离一半（≥0.6m）。
        const surf = pickRaySurfacePoint(e.clientX, e.clientY);
        if (surf) focusCameraOn(surf.point, Math.max(0.6, surf.dist * 0.5));
      }
    },
    [tool, pickInstanceAt, selectedId, select, focusInstance, raycastInstanceSurface, setPivotAtSurface, rayFromScreen, pickPanel, viewerRef, focusCameraOn, currentCamDist, pickRaySurfacePoint],
  );

  /** ★ 落点类工具（2026-10-25）：这四种工具下右键 = 该工具的快速落点动作。
   *   2026-10-29 起相机在这四把工具里也能导航（转头/推拉），但落点类工具显式关掉 pan
   *   （见 JSX 的 enablePan={!isDropTool}），右键因此不与任何相机手势抢。 */
  const isDropTool =
    tool === 'drop-instance' || tool === 'drop-hotspot' || tool === 'drop-note' || tool === 'drop-panel' || tool === 'drop-card';

  const handleStageClick = useCallback(
    (e: React.MouseEvent) => {
      // ★ P2-3 守卫：飞行中左键点击会误选中/误落点（drop-* 工具下更是连续落点）
      //   ——飞行只看不编辑；右键看向与 WASD 由 fly 监听独立处理，不受影响
      if (flyModeRef.current) return;
      // ★ 刚结束航点拖拽 → 吞掉这次 click（浏览器在 pointerup 后仍会补发 click，
      //   不吞会先「拖到新位置」又「飞回旧位置」，看起来像拖拽失效）
      if (Date.now() - wpDragEndAtRef.current < 350) return;
      // ★ P2-4：本体直拖刚结束 → 吞掉浏览器补发的 click（否则拖完又触发一次选中/落点）
      if (Date.now() - bodyDragEndAtRef.current < 350) return;

      // ★ 2026-10-29 位移守卫：按下一段距离后的收尾 click **不是点击**。
      //   环绕/平移视角的拖拽同样会补发 click；此前这记 click 被 Gizmo 豁免戳顺手吃掉，
      //   戳改到「真实拖动才打」之后，拖视角的收尾 click 就露出来了 —— 会把商品取消选中
      //   并触发单击改方位（取证 tests/_drag_perf_probe.mjs：一轮环绕后 Gizmo 直接掉线）。
      //   现在由本函数自己判位移：>6px 视为拖视角，什么都不做。
      const downPt = stagePointerDownRef.current;
      if (downPt && Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y) > 6) return;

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
        if (target?.closest('.sc-transform-panel')) return;

        // ★ 2026-11-09（用户报「点航点编号镜头没切过去」）：航行标记是**导航件**，
        //   任何工具下点它都应飞过去并选中；旧实现只在 track 工具里认，select 工具点了就落空。
        const wpHitSel = pickWaypointAt(e.clientX, e.clientY);
        if (wpHitSel) {
          const wp = (doc.cruise.waypoints ?? []).find((w) => w.id === wpHitSel);
          if (wp) { flyToWaypoint(wp); setSelectedWaypointId(wpHitSel); return; }
        }

        // ★ 先拾取数据面板（S2）：真 3D 贴片可能挡在商品前；命中即选中面板并结束本次点选
        const rayStage = rayFromScreen(e.clientX, e.clientY);
        const panelHit = rayStage ? pickPanel(rayStage.raycaster) : null;
        if (panelHit) {
          // 面板选中时清掉商品/底模选中（不递增 selectSeq），并取消任何在途相机动画；
          // 拖/输入面板 XYZ 只改面板 anchor，绝不让镜头跟着跑。
          clearSelection();
          onSelectedPanelIdChange?.(panelHit.id);
          // ★ 双击展签贴片 = 就地改标题/正文（其余面板内容来自数据源/媒体，不做文本框编辑）
          if (e.detail >= 2) {
            const pn = (doc.panels ?? []).find((x) => x.id === panelHit.id);
            if (pn?.component === 'sign') onSignEdit?.(panelHit.id, { x: e.clientX, y: e.clientY });
          }
          return;
        }
        onSelectedPanelIdChange?.(null);   // 未命中面板（点实例/空白）→ 清空面板选中
        onSelectedCardIdChange?.(null);    // ★ 卡片同样清空：否则点空白后方向键仍会微调"看不见的选中卡"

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
          // ★ 2026-11-27 多选：Shift+点击加入/移出选中集；普通点击仍是单选
          if (e.shiftKey) toggleSelected(pickedId, 'canvas');
          else select(pickedId, 'canvas');
        } else {
          // ★ D7（2026-10-16）：点空白 → 回落到「空间底模」但用 'idle' 源（非 canvas）→
          //   既在右栏保留底模信息，又不挂 Gizmo（selectSource!=='canvas' 不挂）、不飞相机
          //   （仅 'list' 源才飞）。彻底消灭"点空白就选中底模+Gizmo 弹屏中央→底模被拖飞"。
          select(ROOM_SELECTION_ID, 'idle');
          // ★★ 2026-10-25「单击 = 改镜头方位」+ 准度/丝滑双修：
          //   目标 = 「视线∩底模拾取盒入点」≈ 你点的表面（旧 ray.at(curDist) 在墙面后方 ⇒ 不准）；
          //   改方位从「瞬间跳变」改为 animateCameraTo **平滑转头**（相机位置不变、目标动画过去）⇒ 丝滑。
          const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
          // ★ 2026-11-10 划线模式：这一下点击是"取地面角点"，绝不能顺手把镜头转走——
          //   旧行为每点一个角点镜头就朝点击处平滑转头，导致后续角点是在**新视角**下取的，
          //   画出来的圈与用户以为的位置对不上（用户："操作范围镜头划线要验证真实性"）。
          if (editor.clickToOrient && cam && !orbitPickMode) {
            const surf = pickRaySurfacePoint(e.clientX, e.clientY);
            if (surf) {
              animateCameraTo(surf.point, cam.position.clone());
              // DEV 探针诊断位（生产不挂）
              if (import.meta.env.DEV) {
                (window as any).__navDbg = { kind: 'single-orient', d: +surf.dist.toFixed(3), hit: [+surf.point.x.toFixed(2), +surf.point.y.toFixed(2), +surf.point.z.toFixed(2)] };
              }
            }
          }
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
        else message.warning(tf('未能取到落点（底模可能未加载完），请稍候再点'));
        return;
      }

      // ── 落数据面板（S2 / S3.6 贴墙融入）──
      // ★ 默认落为**场景级**面板（anchor=世界坐标，instanceId=null）：点哪落哪 + **贴面朝向**——
      //   命中墙面 → 法线对齐 + 沿法线外移 2cm（贴在墙上，不再垂直于视线悬浮）；
      //   命中地面/顶面 → 竖直摆放 + 抬升半高；无表面信息 → 维持面向相机（旧行为零回归）。
      //   放置后自动选中 → 右栏检查器绑数据源/字段，画布实时预览（示意视图）。
      if (tool === 'drop-panel') {
        // ★ 先看"点到谁"：命中商品 → 贴该模型表面并挂上去（模型动，标签跟着走）
        const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
        const attached = computeAttachPlacement(e.clientX, e.clientY);
        const placement = attached ? null : computePanelPlacement(e.clientX, e.clientY);
        const pickMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
        if (!attached && !placement) {
          message.warning(tf('未能取到落点（底模可能未加载完），请稍候再点'));
          return;
        }
        /** 挂到商品时锚点必须折成**实例局部**坐标（移动模型标签保持相对位置） */
        const localAnchor: Vec3 | null = attached
          ? (() => {
            const l = worldToLocal(attached.instanceId, attached.anchorWorld.clone());
            return l ? [Number(l.x.toFixed(4)), Number(l.y.toFixed(4)), Number(l.z.toFixed(4))] : null;
          })()
          : null;
        const anchor: Vec3 = localAnchor ?? (attached ? [attached.anchorWorld.x, attached.anchorWorld.y, attached.anchorWorld.z] : placement!.anchor);
        const rotationY = attached ? attached.rotationY : placement!.rotationY;
        lastPlacementRef.current = { anchor, rotationY, snapped: attached ? attached.snapped : placement!.snapped, instanceId: attached?.instanceId ?? null, ms: Number(pickMs.toFixed(1)), via: attached ? 'object' : pickViaRef.current,
          t: { pick: Number(pickTimingRef.current.pick.toFixed(1)), ray: Number(pickTimingRef.current.ray.toFixed(1)), nrm: Number(pickTimingRef.current.nrm.toFixed(1)) } };
        // ★ 贴地钳制只对**场景级**面板成立：挂到商品时 anchor 是实例局部坐标，
        //   拿房间地板去钳局部 Y 会把标签从模型上拽下来（挂到商品时跳过）。
        if (!attached) {
          const fY = roomGaussianBoundsRef.current?.min.y
            ?? (sceneBoundsRef.current ? sceneBoundsRef.current.min[1] : null);
          if (fY != null && Number.isFinite(fY) && anchor[1] < fY + 0.05) {
            anchor[1] = +(fY + 0.05).toFixed(3);
          }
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
          title: `${PANEL_COMPONENT_LABEL[subComponent]} ${cur.length + 1}`,
          instanceId: attached?.instanceId ?? null,
          anchor,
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
          rotationY,
          component: subComponent,
          binding: { datasourceId: '', fields: [], refreshMs: 5000 },
        };
        commit((d) => ({ ...d, panels: [...(d.panels ?? []), panel] }));
        onToolChange('select');
        onSelectedPanelIdChange?.(panel.id);
        return;
      }

      // ── 落内容卡片（2026-11-07）：**点哪落哪**，与面板共用同一套表面命中/贴地钳制。
      //   区别只在渲染层：卡片是屏幕空间浮层（恒定像素、字永远清晰），不吃纹理、上限 240。
      if (tool === 'drop-card') {
        // ★ 与面板同一条"先贴商品"的判定：卡片锚在模型表面、挂到该模型（跟着模型走）
        const attachedC = computeAttachPlacement(e.clientX, e.clientY);
        const placement = attachedC ? null : computePanelPlacement(e.clientX, e.clientY);
        if (!attachedC && !placement) {
          message.warning(tf('未能取到落点（底模可能未加载完），请稍候再点'));
          return;
        }
        // ★ 用户：圆点必须贴墙。落点若只是"沿视线取相机距离"的兜底（没真命中表面），
        //   放下去就是一张漂浮卡 —— 直接拒绝并提示，改点模型表面。
        if (!attachedC && pickViaRef.current === 'fallback') {
          message.warning(tf('请点在模型表面上（引线圆点要贴住模型，不能落在空中）'));
          return;
        }
        const localCard: Vec3 | null = attachedC
          ? (() => {
            const l = worldToLocal(attachedC.instanceId, attachedC.anchorWorld.clone());
            return l ? [Number(l.x.toFixed(4)), Number(l.y.toFixed(4)), Number(l.z.toFixed(4))] : null;
          })()
          : null;
        const cardAnchor: Vec3 = localCard ?? (attachedC ? [attachedC.anchorWorld.x, attachedC.anchorWorld.y, attachedC.anchorWorld.z] : placement!.anchor);
        // 贴地钳制仅场景级（挂商品时 anchor 是局部坐标，不能拿房间地板钳）
        if (!attachedC) {
          const fY = roomGaussianBoundsRef.current?.min.y
            ?? (sceneBoundsRef.current ? sceneBoundsRef.current.min[1] : null);
          if (fY != null && Number.isFinite(fY) && cardAnchor[1] < fY + 0.05) {
            cardAnchor[1] = +(fY + 0.05).toFixed(3);
          }
        }
        const cards = cardsOf(doc.data);
        if (cards.length >= MAX_SCENE_CARDS) {
          message.warning(`卡片已达上限（${MAX_SCENE_CARDS} 张）`);
          return;
        }
        const kind = getCardSubTool();
        const size = kind === 'gauge' ? { w: 88, h: 88 } : { w: 240, h: 110 };
        const card: SceneCard = {
          id: createCardId(),
          kind,
          // 落点即锚点：挂到商品时锚点是实例局部坐标；默认固定朝向（贴住模型不跟镜头摇摆）
          instanceId: attachedC?.instanceId ?? null,
          anchor: cardAnchor,
          sizePx: size,
          priority: 50,
          placement: 'world',
          occlusion: 'dim',
          // ★ 2026-11-26：默认放到锚点右上（**世界向量**，不是屏幕右上）——
          //   落位瞬间视觉不变，之后镜头怎么转，卡片都钉在模型同一侧（不再绕圆点摆）。
          offsetWorld: (() => {
            const cam = viewerRef.current?.getCamera?.() as THREE.PerspectiveCamera | null;
            const elDrop = (stageRef.current?.querySelector('.ov') as HTMLElement | null) ?? stageRef.current;
            const awDrop: Vec3 = attachedC ? [attachedC.anchorWorld.x, attachedC.anchorWorld.y, attachedC.anchorWorld.z] : placement!.anchor;
            const ppmDrop = pxPerMeter(cam?.fov ?? 60, elDrop?.clientHeight ?? 0, viewDepthOf(awDrop));
            if (!cam || !(ppmDrop > 0)) return [0, 0, 0] as Vec3;
            const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
            const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
            const v = right.multiplyScalar(150 / ppmDrop).add(up.multiplyScalar(64 / ppmDrop));
            return [v.x, v.y, v.z] as Vec3;
          })(),
          binding: { datasourceId: '', fields: [], refreshMs: 5000 },
        };
        commit((d) => ({ ...d, data: { ...d.data, cards: [...cardsOf(d.data), card] } }));
        onToolChange('select');
        onSelectedCardIdChange?.(card.id);
        // ★ 2026-11-08：这里原先是面板的文案（"面板已贴墙放置…绑定数据源"），
        //   落的是卡片却提示面板 —— 用户以为工具点错了。文案必须说清落的是什么、下一步做什么。
        message.success(
          `已放置「${kind === 'gauge' ? '圆牌' : kind === 'table' ? '项次表' : '卡片'}」——可在右栏改内容/挂载设备`,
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
        message.warning(tf('点击位置不在任何商品本体上，请对准商品再落点'));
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
        // ★ 编号 = 左栏顺序（单一真源 resequence，store.tsx:160-168）：
        //   落号时只标记「有热点」，seq 交给 resequence 在 commit 中统一按列表序分配，
        //   序号恒等于左栏位次（上下移即改号），与「编号自动落」attachDefaultHotspot 同口径。
        //   ★ 2026-10-25：此前由「起始编号 / 自动递增」算出的 seq，会在下一次任何 commit
        //     被 resequence 无条件覆盖回 1..N → 那两个选项确为死控件，已随本改动一起移除。
        commit((d) => ({
          ...d,
          instances: d.instances.map((it) =>
            it.instanceId === targetId
              ? { ...it, hotspot: { seq: 0, anchor, offsetAlong: it.hotspot?.offsetAlong ?? 0.03 } }
              : it,
          ),
        }));
        // 提示读「提交后 resequence 会分配到的序号」= 该实例在列表中的位次 +1
        const idx = doc.instances.findIndex((it) => it.instanceId === targetId);
        const seq = idx >= 0 ? idx + 1 : 1;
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
    [tool, selectedId, viewerRef, worldToLocal, commit, pickPanel, pickNote, toggleNote, expandNote, getNoteObject3D, onSelectedPanelIdChange, onSelectedCardIdChange, onSignEdit, doc.panels, editor.noteStyle, editor.noteSize, editor.noteChain, editor.clickToOrient, orbitPickMode, doc.instances, doc.cruise.waypoints, onToolChange, select, toggleSelected, animateCameraTo, pickRaySurfacePoint, rayFromScreen, buildCandidates, pickWaypointAt, flyToWaypoint, computeDropWorld, computePanelPlacement, onPickPlacement, selectedNoteKey, setSelectedNoteKey, viewDepthOf],
  );

  // ── 当前选中的实例（供属性面板使用）──
  const displayCoords = editingCoords ?? liveCoords;
  // ★ 底模锁定为世界基准（2026-10-25）：HUD 数值只读（Gizmo 已在挂载 effect 前拦下，双闸保证）
  const roomLocked = isRoomSelected && !!editor.roomAsWorldAnchor;

  if (!room) {
    return (
      <div className="sc-stage sc-stage--empty">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span>
              还没有空间底模
              <br />
              <span style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>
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
        className={`sc-stage__viewport${isDropTool ? ' sc-stage__viewport--drop' : ''}`}
        onClick={handleStageClick}
        onDoubleClick={handleStageDoubleClick}
        onPointerDown={(e) => {
          // ★ 2026-10-29：第一件事先记下按下点 —— 收尾 click 要拿它算位移，判定「拖过 = 不是点击」。
          //   放在最前面（右键落点分支会直接调 handleStageClick），右键就地落点位移恒 0，必然放行。
          stagePointerDownRef.current = { x: e.clientX, y: e.clientY };
          // ★ 右键行为（2026-10-27 重构）：
          //   ① 落点类工具（drop-*）下右键 = 直接执行该工具的落点动作（等价于左键，省去往返）。
          //   ② 其它（非飞行）工具下右键 = 「新商品落点」快捷方式，**无需切换工具**，
          //      点中底模/任意表面即记录世界坐标（与落点工具同源 computeDropWorld）；
          //      未命中表面（天空等）则不拦截，仍交给 OrbitControls 右键平移。
          //   飞行模式右键保持「看向」，不在此处理。
          if (e.button === 2 && !flyModeRef.current) {
            if (isDropTool) {
              e.preventDefault();
              handleStageClick(e);
              return;
            }
            // ★ 快捷落点：任意（非落点类）工具下右键**命中真实表面（底模/商品）**即记录落点，
            //   省去切换「落点」工具；点天空/空白（无表面命中）则放行给 OrbitControls 右键平移。
            //   ★ 2026-10-27 修复「右键落点没反应」：此前这里直接调 pickPoint（GPU 深度回读），
            //     而 3DGS/高斯底模不写深度缓冲 ⇒ pickPoint 恒 null ⇒ 右键落点静默失效。
            //     改走 computeDropWorld(surfaceOnly=true)，与「落点」工具同源：
            //     ① GPU 深度拾取 ② 失败则「视线 ∩ 底模包围盒」取近似表面点（同一口径）。
            const w = computeDropWorld(e.clientX, e.clientY, true);
            if (w) {
              e.preventDefault();
              onPickPlacement?.(w);
              message.info(tf('已记录落点，去左侧「添加商品」即落于此（右键可重设）'));
              return;
            }
            // ★ 2026-10-28 消除「静默失败」：未命中表面时，若底模仍在加载/未就绪，
            //   明确告知「等加载完再落点」。实测：1.9GB 流式底模进度条到 95% 就消失，
            //   但真正可拾取要 ~90s —— 此期间右键落点必然拿不到表面点，用户只看到「没反应」。
            //   给一句可执行的提示，比静默放行（用户反复重试）体验好一个量级。
            const st = viewerRef.current?.getStats?.();
            if (st && (!st.loaded || st.loading)) {
              const pct = Math.round((st.progress ?? 0) * 100);
              message.warning(`底模仍在加载（${pct}%），加载完成后才能取到表面落点`);
              return;
            }
            // 未命中表面（天空等）→ 不拦截，保留右键平移
          }
          handleStagePointerDown(e);
        }}
        onContextMenu={(e) => {
          // 3D 画布右键一律屏蔽浏览器原生菜单（右键用于快捷落点 / 落点工具落点 / OrbitControls 平移，均不需要菜单）
          e.preventDefault();
        }}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        onPointerLeave={() => {
          // 未在拖拽时离开画布 → 复位「可拖拽」光标
          if (!wpDragRef.current) stageRef.current?.classList.remove('is-wp-hover');
        }}
      >
        {boxSel && (() => {
          const r = stageRef.current?.getBoundingClientRect();
          const left = Math.min(boxSel.x0, boxSel.x1) - (r?.left ?? 0);
          const top = Math.min(boxSel.y0, boxSel.y1) - (r?.top ?? 0);
          return (
            <div
              className="sc-boxsel"
              style={{ left, top, width: Math.abs(boxSel.x1 - boxSel.x0), height: Math.abs(boxSel.y1 - boxSel.y0) }}
            />
          );
        })()}
        <Base3DViewer
          key={room.model.url}
          ref={viewerRef}
          // ★ 2026-10-28 实测：编辑器静止期仍在每帧渲染 800 万高斯 ⇒ 整页 ~12fps。
          //   启用编辑器档（按需渲染 + 排序节流），只影响编辑器，前台展示保持 quality 档不变。
          // ★ 视频屏不再由这里全局强制每帧渲染（2026-10-29 修正）：旧写法
          //   `hasAnimatedContent={stablePanels.some(p => p.component === 'video')}` 只要文档里
          //   存在一块视频屏，就把 800 万高斯整场景钉在 60fps——镜头在房间另一头、屏已被 12m
          //   播放门限暂停也照烧。现由 usePanelSurfaces 按渲染层的实时播放判定开合
          //   setContinuousRender('panel-video')：真在出画才每帧重绘，远处/暂停即回到按需档。
          // ★ 用户可在设置里切「画质优先」（展示档参数），默认仍是编辑器按需档
          perfProfile={editor.renderQuality === 'quality' ? 'quality' : 'editor'}
          detailQuality={editor.detailQuality}
          // ★ 2026-11-09（用户：模型库里的模型都是调到位的，编辑器里一进来就不对）：
          //   把**文档默认机位**作为 customCameraConfig 交给引擎 —— 引擎在
          //   「自定义机位存在」时会跳过所有智能取景（含流式骨架 30% 早取景），
          //   否则加载完成/变换变更时相机会被整体飞走（实测实机与文档机位差 8m+）。
          customCameraConfig={docCameraCfg}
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
          // ★ P2-3：引擎相机模式变更回写（setCameraMode 双向同步），保证本组件 flyMode 与引擎一致
          onCameraModeChange={handleEngineCameraMode}
          cameraMode="orbit"
          backgroundColor={viewportBg || '#111425'}
          transparentBackground={!!viewportTransparent}
          // ★ D1：编辑器开启视野平移(右键/双指)。
          // ★ 2026-10-28 官方对齐：滚轮**不再朝光标**——官方 setDistance 只改距离、
          //   焦点恒定（画面朝屏幕中心推近），而 zoomToCursor 会把 target 顺带平移，
          //   滚一下画面斜着滑走 = 「不是官方效果」的直接来源。要看某处：双击对焦
          //   （handleStageDoubleClick 已有：命中表面→对准该点并拉近 50%），与官方
          //   MMB 单击 / 双击 pickFocalPoint 同义。
          // ★ 2026-10-29 落点类工具例外：右键 pointerdown 就是这两把工具的「快速落点」手势，
          //   pan 同时开着会在落点那一瞬把视角拖着平移（画面抖 + 落点偏）。落点时只需要
          //   「转头 + 推拉」导航，平移留给选择/轨道工具，故按工具显式关闭。
          enablePan={!isDropTool}
          zoomToCursor={false}
          // ★ 2026-10-25 相机手感：dampingFactor 0.05→0.12。OrbitControls 每帧把残余增量
          //   ×(1-damping)，值越大衰减越快、越「跟手」；原 0.05 衰减慢 → 松手后还继续滑一段
          //   = 用户说的「飘」。0.12 在「跟手」与「不生硬」之间（要更硬可到 0.2）。
          dampingFactor={0.12}
          // ★ D3：编辑器放宽相机远裁剪面与缩放距离——大场景(828m+)不被 200m 钳住/远处被裁，小场景仍贴近检视。
          //   注：min/maxDistance 的真正值由 `recomputeCamClamp` 按底模尺度动态推导（替代原 0.05~10000 极端值，
          //   那是「滚轮漂到很远」的根因之一），这里仅作就绪前的兜底。
          cameraFarOverride={20000}
          minDistanceOverride={0.1}
          maxDistanceOverride={4000}
          // ★ 2026-10-29 四个顶部工具全部放开相机导航（用户诉求「顶部工具操作规范达操控性能」）。
          //   旧写法 `tool === 'select' || tool === 'track'` 把「落子标注/落内容面板」整台相机冻住
          //   ⇒ 只能对着一个固定视角盲落点，转头/推拉全不可用。现在落点类工具里左键可环绕、滚轮可推拉，
          //   拖视角后的收尾 click 由 handleStageClick 的 >6px 位移守卫吃掉，不会误落点。
          enableControls
          height="100%"
          // ★ 加载期海报垫底（2026-09-25）：流式底模骨架阶段用缩略图/场景封面盖住黑底稀疏点云
          posterUrl={posterOverride || room.model.thumbnail || doc.coverUrl || undefined}
          orbitBounds={orbitBound ? {
            center: orbitBound.center,
            radius: orbitBound.radius,
            ring: orbitBound.ring,
            floorY: orbitBound.floorY,
            maxY: orbitBound.maxY,
          } : null}
          onLoadComplete={handleRoomLoadComplete}
          onError={handleRoomLoadError}
        />

        {/* ★ 相机模式切换：环绕 / 飞行（2026-10-27 自研，2026-11-06 按定稿收起）。
            默认不渲染；仅 URL 带 `?fly=1` 时用于演示 / A-B 对照。
            注意：这两个按钮不是官方开源功能——官方三模式在 /showcase 的 viewer26 引擎内；
            2026-10-28 只做了数值对齐（见 flyControls.ts 头注），并未更换引擎。 */}
        {FLY_ENABLED_IN_EDITOR && (
          <div className="sc-cammode">
            <button
              type="button"
              className={`sc-cammode__btn${!flyMode ? ' is-active' : ''}`}
              onClick={(e) => { e.stopPropagation(); if (flyMode) exitFly(); }}
              title={tf('环绕模式（自研 three OrbitControls，仅数值对齐官方）：左键拖拽绕目标旋转、滚轮朝屏幕中心推近/拉远（焦点不动）、右键拖拽平移、双击指哪看哪')}
            >
              环绕
            </button>
            <button
              type="button"
              className={`sc-cammode__btn${flyMode ? ' is-active' : ''}`}
              onClick={(e) => { e.stopPropagation(); if (!flyMode) enterFly(); }}
              title={tf('飞行模式（自研 flyControls，非官方引擎功能）：左键拖拽转头（相机原地转，不绕点）、WASD 水平漫游、Q 降 / E 升、Shift ×10 / Alt ×0.1、滚轮朝视线推进、Esc 退出')}
            >
              飞行
            </button>
          </div>
        )}
        {FLY_ENABLED_IN_EDITOR && flyMode && (
          <div
            style={{ position: 'absolute', left: '50%', bottom: 16, transform: 'translateX(-50%)', zIndex: 20, padding: '8px 14px', borderRadius: 8, background: 'rgba(20,24,40,0.9)', color: '#cdd3f0', fontSize: 13, border: '1px solid #3a3f5a', pointerEvents: 'none', whiteSpace: 'nowrap' }}
          >
            <span style={{ color: '#ffb4a2', fontWeight: 600 }}>{tf('飞行预览 · 编辑已暂停')}</span>
            {' · 左键拖拽看向 · WASD · Q/E 升降 · Shift ×10 / Alt ×0.1 · 滚轮推进'}
            {` · 基准 ${flySpeedView.toFixed(1)} m/s`} · Esc 退出返回编辑
          </div>
        )}

        {/* 编号不在编辑器模型上重复显示：左栏与发布编号保留，前台逻辑不变。 */}

        {/* ★ 清除落点（2026-10-27）：右键快捷落点主要发生在「选择」工具下，
            而本按钮原先挂在 modehint 内、只在 tool!=='select' 时渲染 ⇒ 快捷落点后看不到清除入口。
            独立渲染：任意工具下只要有落点草稿就显示（落点工具自身的 modehint 里不再重复）。 */}
        {pendingDropPoint && tool !== 'drop-instance' && (
          <button
            type="button"
            className="sc-stage__cleardrop sc-stage__cleardrop--float"
            onClick={(e) => {
              e.stopPropagation();
              onClearPlacement?.();
            }}
            title={tf('清除已记录的落点（Esc 同效）')}
          >
            清除落点
          </button>
        )}

        {tool !== 'select' && (
          <>
            {/* 落点 / 轨道模式操作提示（消除"点了没反应"的困惑） */}
            <div className="sc-stage__modehint">
              {tool === 'drop-instance'
                ? '指定落点：左键 / 右键点击画布位置（桌面/地面/任意表面）即记录为新商品落点；可重复点击刷新。之后从左侧「添加商品」选取模型即落在此处'
                : tool === 'drop-hotspot'
                  ? '落编号热点：左键 / 右键点击画布上的商品即可锚定（点空白无效果，Esc 返回选择）'
                  : tool === 'drop-note'
                    ? '落子标注：左键 / 右键点击画布上的商品即可添加，可连续落多个（Esc 返回选择）'
                    : tool === 'drop-panel'
                      // ★ 修复文案错配：此前 drop-panel 落入 else 分支，画布上却显示「落子标注」
                      ? '落内容面板：左键 / 右键点击场景即可放置，放置后自动选中，在右栏配置数据源'
                      : tool === 'track'
                        ? '轨道编辑：点航点飞过去并选中；拖拽编号标记调整线路；Shift+拖调高度'
                        : ''}
              {pendingDropPoint && (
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

        {/* ★ 屏幕空间 2D 悬浮层（卡片 + overlay 模式面板）。
             只在真有规格时挂载：空规格也挂 = 白多一条 rAF 循环，
             而"循环数不升反降"是 M1 的硬验收项，不能自己先破。 */}
        {panelActionsMounted && (
          <div
            ref={panelActionsElRef}
            className="sc-panelactions"
            style={{ display: 'none' }}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {renderPanelActions(selectedPanelId!)}
          </div>
        )}
        {/* ★ 2026-11-26：HUD 常驻但默认隐藏，拖动时由函数直接写 textContent/display（零 setState） */}
        <div ref={resizeHudRef} className="sc-carddrag-hud" role="status" style={{ display: 'none' }}>
          <b>{tf('改尺寸')}</b>
          <span ref={resizeHudValRef}>0 × 0 px</span>
          <em>{tf('Shift = 等比 · 松手即保存')}</em>
        </div>
        <div ref={dragHudRef} className="sc-carddrag-hud" role="status" style={{ display: 'none' }}>
          <b>{tf('拖动中')}</b>
          <span ref={dragHudValRef}>X —  Y —  Z —</span>
          <em>{tf('Shift = 只改高度 · 松手即保存')}</em>
        </div>

        {overlay.specs.length > 0 && (
          <OverlayLayer
            specs={overlay.specs}
            getCamera={() => viewerRef.current?.getCamera() ?? null}
            maxExpanded={doc.data?.overlay?.maxExpanded}
            onGesture={overlay.onGesture}
            loopId="editor-overlay"
            // ★ 点卡片 = 选中（编辑态要的是选中，不是播放）；双击 = 就地改内容
            onNodeActivate={onSelectedCardIdChange ? (id) => {
              // 浮层里既有卡片也有（2D 内容模式下的）面板：按 id 归属分派，避免"点展签变成选卡片"
              const isPanel = (docRef.current.panels ?? []).some((x) => x.id === id);
              if (isPanel) onSelectedPanelIdChange?.(id);
              else onSelectedCardIdChange(id);
            } : undefined}
            onNodeEdit={(id, at) => {
              const pn = (docRef.current.panels ?? []).find((x) => x.id === id);
              if (pn) { if (pn.component === 'sign') onSignEdit?.(id, at); return; }
              onCardEdit?.(id, at);
            }}
            selectedId={selectedCardId ?? selectedPanelId ?? null}
            /* 拖拽标记改由 DOM 直设（data-dragging），不再传 draggingId；maxFps 只随 resize 切 60 */
            maxFps={resizingCardId ? 60 : 30}
            dragOffsetRef={cardDragOffsetRef}
            leaderStyle={leaderStyle}
            onNodePointerDown={onSelectedCardIdChange ? cardDragBegin : undefined}
            onNodeResizeDown={onSelectedCardIdChange ? cardResizeBegin : undefined}
            resizingId={resizingCardId}
            renderNodeActions={(renderCardActions || renderPanelActions)
              ? (cid) => {
                if (resizingCardId === cid) return null;   // 拖拽时操作条由 CSS(data-dragging) 隐藏
                const isPanel = (doc.panels ?? []).some((x) => x.id === cid);
                return isPanel ? renderPanelActions?.(cid) : renderCardActions?.(cid);
              }
              : undefined}
            // 落位工具下浮层不挡点击（否则网页面板会吃掉"再放一件"的点击）
            interactive={!String(tool).startsWith('drop-')}
          />
        )}

        {/* ★ 内容面板 / 子标注：世界坐标只读回显（与实例变换 HUD 同位、互斥） */}
        {overlayAnchor && (
          <div className="sc-transform-panel" role="group" aria-label={tf('世界坐标（只读）')} onClick={(e) => e.stopPropagation()}>
            <span
              className="sc-transform-panel__glabel"
              style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis' }}
              title={tf('画布上可直接拖手柄改世界坐标；可编辑数值在右栏（面板挂实例/标注存的是实例局部锚点，这里显示世界位置）')}
            >
              {overlayAnchor.label}{overlayAnchor.attached ? ' · 跟随所属商品' : ' · 场景级'}
            </span>
            <span className="sc-transform-panel__divider" aria-hidden="true" />
            <div className="sc-transform-panel__group" data-group="position">
              <span className="sc-transform-panel__glabel">{tf('世界')}</span>
              {(['x', 'y', 'z'] as const).map((axis) => (
                <span className="sc-transform-panel__cell" key={axis}>
                  <span className={`sc-transform-panel__axis-label sc-transform-panel__axis-label--${axis}`} aria-hidden="true">
                    {axis.toUpperCase()}
                  </span>
                  <span className="sc-transform-panel__ro">{overlayAnchor[axis].toFixed(2)}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* ★ 变换 HUD（底部单行：位置 X/Y/Z · 旋转 X/Y/Z · 缩放 S · 贴地；键入/失焦即改）
            ★ 底模选中同样显示（2026-09-30 底模可操作配套）——无 fit 数据故不显示「贴地」
            ★ 选中展签标注时让位：徽章点击会连带选中所属商品，此时底部只报锚点世界坐标（上方只读条） */}
        {selectedId && displayCoords && tool === 'select' && !selectedNoteKey && (
          <div className="sc-transform-panel" role="group" aria-label={tf('变换数值')} onClick={(e) => e.stopPropagation()}>
            {/* ★ 2026-10-25 P1：锁定开关前置到画布 HUD——选中底模即可一键解锁/锁定，不必再进 ⚙️ 设置 */}
            {roomLocked && (
              <button
                type="button"
                className="sc-transform-panel__lock"
                style={{ color: '#aab0c4', fontSize: 12, marginRight: 6, whiteSpace: 'nowrap', border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
                aria-label={tf('底模已锁定为世界基准，点击解锁')}
                title={tf('底模已锁定为世界基准（不可拖动/旋转/缩放）——点击解锁后即可调整')}
                onClick={(e) => { e.stopPropagation(); onEditorChange?.({ roomAsWorldAnchor: false }); }}
              >
                🔒 世界基准（点击解锁）
              </button>
            )}
            {isRoomSelected && !editor.roomAsWorldAnchor && (
              <button
                type="button"
                style={{ color: '#faad14', fontSize: 12, marginRight: 6, whiteSpace: 'nowrap', border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
                title={tf('底模已解锁，可拖动/旋转/缩放——点击重新锁定为世界基准（推荐，防误拖漂移）')}
                onClick={(e) => { e.stopPropagation(); onEditorChange?.({ roomAsWorldAnchor: true }); }}
              >
                🔓 已解锁（点击锁定）
              </button>
            )}
            <div className="sc-transform-panel__group" data-group="position">
              <span className="sc-transform-panel__glabel">{tf('位置')}</span>
              {(['x', 'y', 'z'] as const).map((axis) => (
                <span className="sc-transform-panel__cell" key={axis}>
                  <span className={`sc-transform-panel__axis-label sc-transform-panel__axis-label--${axis}`} aria-hidden="true">
                    {axis.toUpperCase()}
                  </span>
                  <InputNumber
                    size="small"
                    controls={false}
                    disabled={roomLocked}
                    aria-label={`位置 ${axis.toUpperCase()}`}
                    value={editingCoords?.[axis] ?? displayCoords[axis]}
                    step={0.1}
                    onChange={(v) => setEditingCoords((prev) => ({ ...prev ?? displayCoords!, [axis]: v ?? 0 }))}
                    onPressEnter={applyEditedCoords}
                    onBlur={applyEditedCoords}
                  />
                </span>
              ))}
            </div>

            <span className="sc-transform-panel__divider" aria-hidden="true" />
            <div className="sc-transform-panel__group" data-group="rotation">
              <span className="sc-transform-panel__glabel">{tf('旋转')}</span>
              {([
                ['rx', 'x'],
                ['ry', 'y'],
                ['rz', 'z'],
              ] as const).map(([key, axis]) => (
                <span className="sc-transform-panel__cell" key={key}>
                  <span className={`sc-transform-panel__axis-label sc-transform-panel__axis-label--${axis}`} aria-hidden="true">
                    {axis.toUpperCase()}
                  </span>
                  <InputNumber
                    size="small"
                    controls={false}
                    disabled={roomLocked}
                    aria-label={`旋转 ${axis.toUpperCase()}`}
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
            </div>

            <span className="sc-transform-panel__divider" aria-hidden="true" />
            <div className="sc-transform-panel__group" data-group="scale">
              <span className="sc-transform-panel__glabel">{tf('缩放')}</span>
              <span className="sc-transform-panel__cell">
                <span className="sc-transform-panel__axis-label sc-transform-panel__axis-label--s" aria-hidden="true">S</span>
                <InputNumber
                  size="small"
                  controls={false}
                  disabled={roomLocked}
                  aria-label={tf('缩放')}
                  value={editingCoords?.s ?? displayCoords.s}
                  step={0.05}
                  min={0.01}
                  max={60}
                  onChange={(v) => setEditingCoords((prev) => ({ ...prev ?? displayCoords!, s: v ?? 1 }))}
                  onPressEnter={applyEditedCoords}
                  onBlur={applyEditedCoords}
                />
              </span>
            </div>

            {!isRoomSelected && (
              <div className="sc-transform-panel__group" data-group="actions">
                <button
                  type="button"
                  className="sc-transform-panel__focus"
                  title={tf('把镜头对准选中对象（快捷键 F）')}
                  onClick={() => focusInstance(selectedId)}
                >
                  聚焦
                </button>
                <button
                  type="button"
                  className="sc-transform-panel__ground"
                  title={tf('一键贴面：包围盒底部落到「接触面高度」（落点处表面；未指定落点则落世界地面 y=0）')}
                  onClick={snapSelectedToGround}
                >
                  贴地
                </button>
              </div>
            )}
          </div>
        )}

        {/* ★ Alt 直拖 HUD 角标（屏幕平面 / 沿地面）——由捕获监听控制显隐 */}
        <div ref={dragBadgeRef} className="sc-stage__drag-badge" />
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
