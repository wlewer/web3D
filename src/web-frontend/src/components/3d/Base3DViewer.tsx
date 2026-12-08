/**
 * Base3DViewer - 基础3D查看器（最终修复版）
 * 
 * 功能：纯3D渲染核心 + 可选装饰模块
 * 特点：
 * - 集成SparkRenderer（支持SplatMesh高斯泼溅模型）
 * - 完整灯光系统（环境光、方向光、补光等）
 * - 支持SPZ/GLB/PLY多种格式
 * - ✅ 新增：SceneDecoration装饰模块（粒子、展示台、标签）
 * - forwardRef支持
 * - 完整的TypeScript类型
 * - ✅ 完全对齐UniversalGaussianCardV2的实现
 * 
 * @version 2.2.0
 * @author Lingma AI Assistant
 * @date 2026-04-18
 */

import React, { useEffect, useRef, useState, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// ★ 后处理锐化（unsharp mask）：拉回 Spark 默认预模糊造成的边缘软化。
//   同 harness 控制实验（_probe-post.mjs）实测 amount=0.6 时清晰度 +67%，且无二次编码风险
//   （Spark 写 linear 进 composer RT，由 OutputPass 统一做 ACES+sRGB）。resolution 须随
//   绘制缓冲尺寸更新（见 resize），否则 kernel 尺寸错配导致锐化强度随窗口缩放漂移。
import { UnsharpShader } from './utils/unsharpShader';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FlyControls } from 'three/examples/jsm/controls/FlyControls.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';  // ✅ 对齐V2：PLY 加载
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import TWEEN, { Tween, Easing } from '@tweenjs/tween.js';  // ✅ 对齐V2：平滑过渡动画
import { SmartCenteringEngine, type FitConfig } from './engines/SmartCenteringEngine';
import { ModelLoader, isSplatFormat, isGaussianObject } from './engines/ModelLoader';
import { animateCameraTo, boxesSimilar, getProgressiveSpeed, getRevealDurationScale, loadGaussianProgressive, setProgressiveSpeed, setRevealDurationScale, type SkeletonLike } from './utils/pointCloudSkeleton';
import type { ModelTransformParams } from '../../types/render-config';
import { CameraManager, type CameraConfig } from './engines/CameraManager';
import { SceneDecoration, type DecorationConfig } from './engines/SceneDecoration';
import { globalModelCache, isCachedModelAlive } from './engines/GlobalModelCache';
import { type DecorationControlProps, buildDecorationConfig } from './types/decorations';
import { OrbitController, findPresetById } from './orbits';
// ★ 2026-09-30：变换（旋转/朝向纠正）后需广播点径重标定，否则包围盒变化会让点径失标⇒巨泡
import { setSkeletonDotTuning } from './utils/skeleton/dotTuning';
import { useTranslation } from '../../i18n';
import type { PickResult } from './annotations/types/ModelAnnotationTypes';
// ★ 2026-11-10 修复：环绕范围钳制调用的工具函数此前漏了 import（运行时会 ReferenceError）
import { clampXZToBound } from '../../utils/orbitBound';

// ★ 重试工具：模型加载失败时自动重试（指数退避）
async function withRetry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      // ★ 中止不重试（2026-10-01）：卸载/换模型/超时触发的 AbortError 是主动取消，
      //   重试 = 把刚释放的 83MB 下载 + 百万点解码整个再跑一遍（正是「卡住」的帮凶）
      if ((err as Error)?.name === 'AbortError') throw err;
      if (i === retries - 1) throw err;
      const delay = Math.min(1000 * Math.pow(2, i), 10000);
      console.warn(`\u91cd\u8bd5 ${i + 1}/${retries}，${delay}ms\u540e\u91cd\u8bd5...`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
  throw new Error('\u6240\u6709\u91cd\u8bd5\u5747\u5931\u8d25');
}

/** 判断是否为 3DGS 类格式（spz/ply/splat/ksplat），这些格式从训练管线导出时常出现坐标系倒置 */
function is3DGSFormat(format?: string): boolean {
  if (!format) return false;
  const f = format.toLowerCase().replace(/^\./, '').trim();
  return ['spz', 'ply', 'splat', 'ksplat', 'rad', 'sog'].includes(f);
}

/**
 * 默认方向 = **生产同款兜底：Z 轴 180°**。
 *
 * ★ 2026-11-09 修正（用户："模型库里是正的，编辑器里倒立"）：
 *   原始 3DGS 数据是 Y-down；viewer26 / showcase / vrlab 在**库里没有 modelTransform**时
 *   都会硬套 Z 轴 180° 转正（见 `showcase/engine/SparkEngineAdapter.ts` 的
 *   `DEFAULT_GAUSSIAN_FLIP`、`admin/modules/model/api/modelTransform.ts` 的"引擎兜底基线"）。
 *   编辑器此前用 identity 兜底 ⇒ 同一个模型"海报正、进来倒立"。这里对齐生产兜底。
 *   库里有 modelTransform 时仍以数据库为准（含用户用 X+180 扶正的记录）。
 */
const DEFAULT_3DGS_TRANSFORM: ModelTransformParams = {
  rotation: [0, 0, Math.PI],
  position: [0, 0, 0],
  scale: 1,
};

export type LayoutMode = 
  | 'featured'    // 首页：全屏展示
  | 'grid'        // 网格：卡片
  | 'list'        // 列表：单列
  | 'carousel'    // 轮播：横向滑动
  | 'gallery'     // 画廊
  | 'compact'     // 紧凑：小卡片
  | 'modal'       // 弹框：全屏
  | 'custom';     // 自定义

export interface Base3DViewerProps {
  /**
   * ★ 性能档位（2026-10-28 编辑器闭环实测引入，见 tests/_pw/21-perf-attribution.mjs）
   *   - 'quality'（默认）：现状行为，每帧渲染 + 每帧允许排序，画质优先。
   *   - 'editor'：编辑器长时间静止（用户填右栏表单/看面板），持续渲染毫无意义
   *     却把整页拖到 ~12fps。此档启用：① 按需渲染（画面无变化跳过 GPU 渲染，
   *     兜底 1s 一次防漏置脏）；② 排序节流：静止 120ms、拖拽/滚轮后 260ms 窗口内
   *     放宽到 240ms（先保手势跟手，松手自动恢复精度）；③ 编辑器提交帧率约 30fps，
   *     避免 React 全树更新与 Spark 异步排序互相挤压；④ **官方画质对齐**：ACES +
   *     sharpness 0.3（viewer26 默认），但 Spark 用默认 maxStdDev/minAlpha、
   *     blurAmount=0，不做降清晰度裁剪；展示端 quality 档保留原有增强。
   *   实测依据：缩容到 1/4 面积 FPS 不变（12.7→12.3）⇒ 非填充率瓶颈；
   *   主线程 73.8% idle ⇒ 在等 GPU；drawCall 仅 351/s ⇒ 非 draw call 瓶颈。
   *   ⇒ 静止期纯属浪费，停渲染是最安全也最直接的收益。
   */
  perfProfile?: 'quality' | 'editor';
  /**
   * ★ 3D 画质细节（2026-11-10）：默认跟随 perfProfile；编辑器可单独设 full，
   *   在"按需渲染"的同时用**与展厅一致的高斯参数**（不降画质）。
   */
  detailQuality?: 'full' | 'fast';
  /**
   * ★ 场景含「持续变化内容」（视频面板 / 动图等）——仅 perfProfile='editor' 时消费。
   *   这类内容即使相机不动画面也在变，按需渲染会把它们冻住（视频停在某一帧）。
   *   置为 true 时退化为「每帧渲染」，保正确性优先于省电。
   */
  hasAnimatedContent?: boolean;
  // ========== 核心必选 ==========
  modelUrl: string;  // 模型URL
  /** 模型格式（来自数据库，如 'spz'/'glb'/'ply'/'stl'/'obj'，优先于URL检测） */
  modelFormat?: string;
  /** 模型类型（默认 auto 自动检测） */
  modelType?: 'auto' | 'splat' | 'ply-mesh' | 'glb';
  /** ★ 数据驱动流式标识：true 表示有 stream_url/3DGS 流式模型，走 PCSOGS 流式渲染 */
  isStreaming?: boolean;
  
  // ========== 相机控制 ==========
  cameraMode?: 'orbit' | 'fly' | 'walk'; // 相机模式：orbit(环绕) fly(点击飞行) walk(步行游览)，默认 orbit
  showCameraToolbar?: boolean; // 显示相机模式切换工具栏，默认 false
  autoCenter?: boolean;     // 智能居中，默认true
  margin?: number;          // 相机距离倍数，默认2.5
  layout?: LayoutMode;      // 布局模式，默认 'featured'（影响极角限制和CSS）
  autoRotate?: boolean;     // 自动旋转，默认true
  enableControls?: boolean; // 启用控制器，默认true
  /** ★ 编辑器场景：允许右键/双指平移视野（orbit 模式）。展示卡片保持默认 false，防止把模型拖出画面（D1） */
  enablePan?: boolean;
  /** ★ 编辑器场景：滚轮缩放朝光标（zoomToCursor），无需先双击对焦再把 target 移过去（D2） */
  zoomToCursor?: boolean;
  /**
   * ★ 编辑器场景（D3）：相机远裁剪面覆盖值。展示卡片保持默认 1000；
   *   大场景（如 828m 巨石阵）需放大到 20000，否则远处的底模/商品被裁掉。
   */
  cameraFarOverride?: number;
  /** ★ 编辑器场景（D3）：最近缩放距离覆盖值。默认 0.3；编辑器放宽到 0.05 以便贴近检视小商品 */
  minDistanceOverride?: number;
  /** ★ 编辑器场景（D3）：最远缩放距离覆盖值。默认 200；大场景需放大（如 10000）否则拉远即被钳住看不到全貌 */
  maxDistanceOverride?: number;
  /** 左下角操作提示（拖拽旋转·滚轮缩放…），默认显示；嵌入编辑器等场景可关闭 */
  showControlsHint?: boolean;
  /**
   * 单击画布自动把环绕中心迁移到点击位置（"点击重焦"），默认开启。
   * ★ 编辑器场景应关闭：编排器里点画布是"选中商品"，相机不该跟着动。
   */
  enableClickFocus?: boolean;
  autoRotateSpeed?: number; // 自动旋转速度，默认1.0
  fov?: number;             // 视野角度(FOV)，默认50

  // ========== 操控参数（第 22 轮新增 · 从 ViewerParams 动态读取） ==========
  /** 轨道阻尼系数 (0-0.3, 默认 0.05) */
  dampingFactor?: number;
  /** 飞行模式 WASD 移动速度 (0.5-20, 默认 2.0) */
  flySpeed?: number;
  /** 步行模式 WASD 移动速度 (0.5-20, 默认 3.0) */
  walkSpeed?: number;
  /** 飞行/步行翻滚灵敏度 (0.001-0.02, 默认 0.005) */
  rollSpeed?: number;
  /** 鼠标旋转灵敏度 (0.2-3.0, 默认 1.0) */
  rotateSpeed?: number;
  /** 鼠标缩放灵敏度 (0.2-3.0, 默认 1.0) */
  zoomSpeed?: number;
  /** 启用键盘快捷键（1/2/3 + WASD），默认 true */
  enableKeyboard?: boolean;
  
  // ========== UI配置 ==========
  backgroundColor?: string; // 背景色，默认'#0a0a0f'
  width?: string | number;  // 宽度，默认'100%'
  height?: string | number; // 高度，默认'100%'
  showTitle?: boolean;      // ✅ 对齐V2：标题叠加层，默认true
  title?: string;           // ✅ 对齐V2：标题文本
  subtitle?: string;        // ✅ 对齐V2：副标题文本
  showStats?: boolean;      // ✅ 对齐V2：统计信息显示，默认true
  
  // ========== 场景装饰 ==========
  decorations?: DecorationConfig; // 装饰配置（粒子、展示台、标签）
  /** 统一装饰控制协议（与 decorations 二选一，优先使用 decorations） */
  decorationControls?: DecorationControlProps;

  // ========== 模型变换（方向/坐标系校正） ==========
  /** 模型级旋转/位移/缩放校正。优先于硬编码翻转，支持按模型精确修正方向 */
  modelTransform?: ModelTransformParams;
  
  // ========== 相机配置保存 ==========
  customCameraConfig?: CameraConfig | null;  // ✅ 对齐V2：自定义相机配置（优先使用）
  
  // ========== 环绕控制 ==========
  /** ★ 环绕动画开关（prop 驱动，替代直接调用 ref） */
  orbitEnabled?: boolean;
  /** ★ 环绕周期毫秒（默认 12000） */
  orbitDuration?: number;
  /** ★ 环绕模式 ID */
  orbitMode?: string;
  /** ★ 环绕模式参数 */
  orbitModeParams?: Record<string, any>;
  /** ★ 环绕速度倍率 0.5~3.0 */
  orbitSpeed?: number;
  /** ★ 环绕预设 ID */
  orbitPreset?: string;
  /** ★ 环绕状态变化回调 */
  onOrbitStateChange?: (orbiting: boolean) => void;
  /** ★ 环绕周期完成回调（用于协调模型切换等动作） */
  onOrbitCycleComplete?: () => void;
  /** ★ 环绕位置更新回调 */
  onOrbitPositionUpdate?: (pos: { position: [number, number, number]; target: [number, number, number] }) => void;
  /** ★ 环绕中心垂直偏移（Y轴方向，正=抬高，负=降低，默认0） */
  orbitCenterYOffset?: number;
  
  // ========== 事件回调 ==========
  onLoadComplete?: () => void;    // 加载完成
  onError?: (error: Error) => void; // 加载错误
  onProgress?: (progress: number) => void; // 加载进度（0-100）
  onClick?: () => void;           // ✅ 对齐V2：单击事件
  onDoubleClick?: () => void;     // ✅ 对齐V2：双击事件
  onInteraction?: () => void;     // ✅ 对齐V2：用户交互通知
  /** 保存相机配置回调 */
  onCameraConfigSave?: (config: CameraConfig) => void;
  /** 相机模式变化回调 */
  onCameraModeChange?: (mode: 'orbit' | 'fly' | 'walk') => void;
  /**
   * ★ 加载期海报 URL（2026-09-25）：渐进骨架（边下边充实）阶段画面往往还是大片黑底+稀疏点，
   * 观感差。传入封面图（场景封面/模型缩略图）后，骨架阶段以海报垫底、
   * 加载完成随 isFadingOut 淡出，露出真实 3D。不传 = 维持原行为。
   */
  posterUrl?: string;
  /**
   * ★ 环绕范围（2026-11-09）：镜头被限制在以 center 为心、radius 为半径的圆内（XZ），
   *   且相机 Y ∈ [floorY+0.4, maxY]。编辑器「环绕范围」面板写入；缺省 = 不限制（旧场景零变化）。
   */
  orbitBounds?: {
    center: [number, number];
    radius: number;
    /** 多边形边界（≥3 点优先于圆；长走廊用） */
    ring?: Array<[number, number]>;
    floorY?: number;
    maxY?: number;
  } | null;
  /** ★ 2026-11-10：透明画布（编辑器统一背景用）——scene.background=null + clearAlpha=0，
   *  底下由宿主 CSS 渐变承接；缺省 false，其它宿主行为零变化。 */
  transparentBackground?: boolean;
}

export interface Base3DViewerRef {
  /**
   * ★ 主动请求下一帧重绘（模型增删/标注变化/Gizmo 拖拽等非相机路径）。
   *   仅在 perfProfile='editor' 下有意义；默认档本就每帧渲染，调用它是无害空操作。
   */
  requestRender?: () => void;
  getModel: () => THREE.Object3D | SplatMesh | null;
  /**
   * ★ 获取 THREE 场景根（供多模型组合挂载网格族模型：GLB/GLTF/STL/OBJ）
   * 与 `getSplatHost()` 配对使用：网格挂 scene、高斯挂 sparkRenderer。
   */
  getScene: () => THREE.Scene | null;
  /** ★ 获取高斯挂载点：SparkRenderer（可用时）否则回退 Scene */
  getSplatHost: () => THREE.Object3D | null;
  /** ★ 获取相机对象（供热点标注系统投影使用） */
  getCamera: () => THREE.Camera | null;
  /** ★ 获取标准轨道控制器实例（供外部变换 Gizmo 拖拽时互斥启停，避免相机与拖拽打架）。可选：旧的手工 ref 实现可不提供 */
  getOrbitControls?: () => OrbitControls | null;
  /** ★ 获取模型当前世界缩放值（供热点标注系统 Pin 自然缩放） */
  getModelScale: () => number;
  /** ★ 世界坐标拾取：给定屏幕 clientX/clientY，返回模型表面世界坐标 + 可选表面法线（供热点标注系统复用） */
  pickPoint: (clientX: number, clientY: number) => PickResult | null;
  /**
   * ★ 邻域容错拾取（2026-10-27）：3DGS 是稀疏半透明点云，**单点深度常为清屏值**
   *   （实测底模中心/主体区 pickPoint 恒 null，而邻域点可命中）。
   *   本方法只渲染一次，随后在点击点周围按 十字+对角 逐级外扩采样深度（≤maxRadiusPx），
   *   返回第一个有效表面点（不估算法线，成本考虑）。全部落空才返回 null。
   *   用途：落点 / 单击对焦 等「必须拿到大致表面」的场景；返回点可能偏移 ≤maxRadiusPx 屏幕距离。
   */
  pickPointNear?: (clientX: number, clientY: number, maxRadiusPx?: number) => PickResult | null;
  getStats: () => {
    pointCount: number;
    loaded: boolean;
    loading: boolean;
    progress: number;
    fps: number;
    /**
     * ★ 2026-11-09（仅观测）：WebGL 真实绘制帧号（renderer.info.render.frame）。
     *   `fps` 在"按需渲染"档下空闲会掉到 0~1，用它量手势帧率会把"没在画"误读成"画得慢"。
     *   量法：记录 Δframe / Δt；只在 DEV 有值，生产不暴露内部对象。
     */
    frame?: number;
  };
  reload: () => void;
  toggleAutoRotate: () => void;
  screenshot: () => string;
  dispose: () => void;  // ✅ 对齐V2：释放资源方法
  saveCameraConfig: () => CameraConfig;
  loadCameraConfig: (config: CameraConfig) => void;
  /** ★ 2026-11-13：外部程序化飞行（如时间轴跳航点）调用 —— 视为"用户已接管镜头"，
   *   之后模型加载完成不再重放 customCameraConfig（否则飞到的机位会被平滑拉回默认机位）。 */
  markCameraTouched?: () => void;
  resetCamera: () => void;
  /** ★ 环绕/轨道动画 */
  startOrbit: (duration?: number) => void;
  stopOrbit: () => void;
  /** ★ 获取环绕控制器实例（直接操作，如切换模式、设置参数等） */
  getOrbitController: () => import('./orbits').OrbitController | null;
  /** ★ 切换相机模式（orbit / fly / walk） */
  setCameraMode: (mode: 'orbit' | 'fly' | 'walk') => void;
  /** ★ 获取当前相机模式 */
  getCameraMode: () => 'orbit' | 'fly' | 'walk';
  /** ★ P2-3（scene-composer 飞行漫游）：获取引擎 FlyControls 实例，供外部进入自管飞行时禁用其内置 WASD/鼠标看向，避免双重驱动相机 */
  getFlyControls?: () => FlyControls | null;
  /**
   * ★ 外部动画驱动（2026-09-24）：注册「持续渲染请求」。
   *
   * 背景：主循环空闲即自停（`needsNext` 判定，省 GPU），因此外部每帧改对象
   * （如实例自转 `useInstanceMotion`）若不按住主循环，改动不会被渲染出来。
   *
   * 契约：`key` 幂等（同一 key 重复 true/false 无副作用）；active=true 时唤醒主循环并保持；
   *      全部 key 置 false 后主循环恢复空闲自停。调用方必须在卸载/暂停时置 false。
   */
  setContinuousRender?: (key: string, active: boolean) => void;
  /**
   * ★ 位移手势期冻结高斯排序（编辑器 Gizmo 拖拽专用，契约见实现处 sortFrozenRef）。
   *   true=按下手柄起「每帧只画不排」；false=松手，立刻补一次排序+重画纠正终态。
   */
  setSortFrozen?: (frozen: boolean) => void;
  /**
   * ★ 3D ⇄ 2D（2026-11-09）：切换相机投影，**不重建场景**。
   *   'ortho' = 正交平面视图（禁用旋转、滚轮缩放），'persp' = 恢复透视与轨道旋转。
   *   只有「3D 空间编辑」的 2D 开关会调；前台展厅不传 ⇒ 行为零变化。
   */
  setProjection?: (mode: 'persp' | 'ortho', opts?: { front?: boolean }) => void;
  getProjection?: () => 'persp' | 'ortho';
}

/**
 * 基础3D查看器组件
 *
 * ★ 闪烁修复策略（2026-09-14）：
 *   不在 Base3DViewer 本体加 React.memo（React 18.3.1 下 memo+forwardRef 组合
 *   在某些边界条件下可能触发 "Component is not a function" 崩溃）。
 *   防闪烁靠调用方（SceneCanvas）稳定 props 引用：
 *   - stableInstances useMemo 切断「编辑运营信息 → instances 新引用」链路
 *   - onLoadComplete/onError 用 useCallback 包裹
 *   - TC 挂载 effect 去掉 doc.instances 依赖
 */
export const Base3DViewer = forwardRef<Base3DViewerRef, Base3DViewerProps>(({
  perfProfile = 'quality',  // ★ 默认与改动前完全一致，只有编辑器显式传 'editor' 才启用降载
  detailQuality,
  hasAnimatedContent = false,
  modelUrl,
  modelFormat,
  isStreaming = false,    // ★ 数据驱动流式标识：默认 false（源文件加载）
  cameraMode: cameraModeProp = 'orbit',
  showCameraToolbar = false,
  autoCenter = true,
  margin = 2.5,
  layout = 'featured' as LayoutMode,
  autoRotate = true,
  enableControls = true,
  enablePan = false,
  zoomToCursor = false,
  cameraFarOverride,
  minDistanceOverride,
  maxDistanceOverride,
  showControlsHint = true,
  enableClickFocus = true,
  autoRotateSpeed = 1,
  fov = 50,
  // ★ 操控参数（第 22 轮新增）
  dampingFactor = 0.05,
  flySpeed = 2.0,
  walkSpeed = 3.0,
  rollSpeed = 0.005,
  rotateSpeed = 1.0,
  zoomSpeed = 1.0,
  enableKeyboard = true,
  backgroundColor = '#0a0a0f',
  /** ★ 2026-11-10：透明画布（编辑器统一背景用）——scene.background=null + clearAlpha=0，
   *  底下由宿主 CSS 渐变承接；缺省 false，其它宿主行为零变化。 */
  transparentBackground = false,
  width = '100%',
  height = '100%',
  showTitle = true,
  title,
  subtitle,
  showStats = true,
  decorations,
  customCameraConfig = null,
  decorationControls,
  modelTransform,
  orbitEnabled = false,
  orbitDuration = 12000,
  orbitMode,
  orbitModeParams,
  orbitSpeed,
  orbitPreset: orbitPresetProp,
  orbitCenterYOffset = 0,
  onOrbitStateChange,
  onOrbitCycleComplete,
  onOrbitPositionUpdate,
  onLoadComplete,
  onError,
  onProgress,
  onClick,
  onDoubleClick,
  onInteraction,
  onCameraConfigSave,
  onCameraModeChange,
  /** ★ 加载期海报（2026-09-25）：渐进骨架阶段用封面图垫底、加载完成淡出，替代黑屏稀疏点云观感 */
  posterUrl,
  orbitBounds,
}, ref) => {
  const { t } = useTranslation();
  // 统一装饰控制：有效装饰配置（decorationControls 转为 DecorationConfig）

  // ★ Spark 坐标系：3DGS 类模型（spz/ply/splat）默认保持原始朝向。
  //   不同训练/转换工具导出的 3DGS 文件坐标系朝向不一致，不能一刀切翻转 180°。
  //   仅当数据库显式配置 modelTransform 时才优先使用数据库值（个别特殊姿态模型）。
  const effectiveModelTransform = useMemo<ModelTransformParams | undefined>(() => {
    if (modelTransform) {
      console.log(`[Base3DViewer] 模型 ${modelUrl} 格式为 ${modelFormat}，使用数据库 modelTransform`, modelTransform);
      return modelTransform;
    }
    if (is3DGSFormat(modelFormat)) {
      console.log(`[Base3DViewer] 模型 ${modelUrl} 格式为 ${modelFormat}，未配置 modelTransform，保持原始朝向 (0,0,0)`);
      return DEFAULT_3DGS_TRANSFORM;
    }
    return undefined;
  }, [modelTransform, modelFormat, modelUrl]);

  // 统一装饰控制：有效装饰配置（decorationControls 转为 DecorationConfig）
  const effectiveDecorations = useMemo(() => {
    return decorations || (decorationControls ? buildDecorationConfig(decorationControls, layout) : undefined);
  }, [decorations, decorationControls, layout]);

  // Refs
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  /** ★ 正交相机（2D 平面视图用）：懒创建；透视相机始终保留，作为"位姿真源" */
  const orthoCameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const perspCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const projectionRef = useRef<'persp' | 'ortho'>('persp');
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  /** 点击重焦开关镜像（上面的 click 监听 effect 依赖为空，用 ref 传递最新值避免闭包过期） */
  const enableClickFocusRef = useRef(enableClickFocus);
  enableClickFocusRef.current = enableClickFocus;
  const flyControlsRef = useRef<FlyControls | null>(null);
  /** FlyControls 帧间隔基准（毫秒时间戳）——见 animate 的 fc.update(秒) 注释 */
  const flyFramePrevMsRef = useRef(0);
  /**
   * ★ 2026-10-25 P0 修复（用户实测「拖看板/海报 XYZ，相机就变动」+「切工具后卡/漂」）：
   *   `enableControls` 原先是**场景初始化 effect 的依赖**（见文末 deps），而编辑器把它绑在
   *   `tool === 'select' || tool === 'track'` 上 ⇒ **每切一次工具，整个 scene/camera/renderer +
   *   OrbitControls 全量重建**：① 新的 OrbitControls 把 target 打回 (0,0,0)、min/maxDistance
   *   打回 props 覆盖值（把调用方的动态相机钳制一并抹掉）；② 底模要重新解码 ⇒ 卡顿；
   *   ③ 房间不在原点时绕原点转 = 观感「漂到很远」。
   *   修法：初始化只读它的**当前值**（经本 ref，不再进 deps ⇒ 不再重建），
   *   真正的「启用/禁用」改由 `oc.enabled` 响应式同步（见下方独立 effect）。
   */
  const enableControlsRef = useRef(enableControls);
  enableControlsRef.current = enableControls;
  /**
   * ★ 2026-10-25：控制器「已创建」信号。相机模式 effect 原先若早于初始化 effect 执行
   *   （声明顺序/首次挂载时序），会因 `controlsRef.current` 还是 null 而**直接 return 且永不重跑**
   *   ⇒ OrbitControls 永远停在初始化时的 `enabled=false`（探针实测 oc.enabled=false）。
   *   用这个 state 把它重新拉起来。
   */
  const [controlsReady, setControlsReady] = useState(false);
  const cameraModeRef = useRef<'orbit' | 'fly' | 'walk'>('orbit');
  /** ★ 按需渲染状态（仅 perfProfile='editor' 生效，默认档恒为「每帧渲染」，行为零变化） */
  const perfProfileRef = useRef(perfProfile);
  perfProfileRef.current = perfProfile;
  /** 是否用"与展厅一致"的高斯参数（full）——与 perfProfile 解耦 */
  const fullDetailRef = useRef(true);
  fullDetailRef.current = perfProfile !== 'editor' || (detailQuality ?? 'fast') === 'full';
  const hasAnimatedContentRef = useRef(hasAnimatedContent);
  hasAnimatedContentRef.current = hasAnimatedContent;
  const loadingRef = useRef(false);
  const lastRenderAtRef = useRef(0);
  const lastCamPoseRef = useRef<Float64Array | null>(null);
  /** 外部（编辑器）主动请求重绘：模型增删/标注变化/Gizmo 拖拽等非相机路径 */
  const forceRenderRef = useRef(false);
  const sparkRef = useRef<SparkRenderer | null>(null);
  const composerRef = useRef<EffectComposer | null>(null);
  const unsharpPassRef = useRef<ShaderPass | null>(null);
  const modelRef = useRef<THREE.Object3D | SplatMesh | null>(null);
  /** ★ 渐进加载的骨架点云（SplatMesh 就绪后交叉淡化自毁；模型切换/出错时手动清理） */
  const skeletonRef = useRef<SkeletonLike | null>(null);
  /**
   * ★ 在途加载中止器（2026-10-01 修「卡 90%」）：渐进管线（SOG/PLY，百万点级解码）
   *   此前**无任何中止通道**——StrictMode 双挂载（dev 必现）会让两条完整管线并发跑，
   *   卸载/换模型/超时后旧管线也继续烧主线程到解码结束 ⇒ 加载时长翻倍、页面卡死感。
   *   每次 loadModel 前旧控制器 abort；卸载 dispose 与 90s 超时守卫同样 abort。
   */
  const loadAbortRef = useRef<AbortController | null>(null);
  const frameIdRef = useRef<number>(0);
  /**
   * ★ 外部持续渲染请求集合（2026-09-24）：非空时主循环不得空闲自停。
   *   用途：实例自转等「外部逐帧改对象」的动效（见 setContinuousRender 契约）。
   */
  const continuousRenderKeysRef = useRef<Set<string>>(new Set());
  /**
   * ★ 拖拽冻结排序（2026-10-29）：编辑器 Gizmo 位移期间置 true。
   *   为什么需要：800 万高斯的深度排序是「拖一下画面才动一下」的唯一大头——
   *   实测一次出画 sortMs≈188ms、getBufferSubData 同步读回≈57ms，一次商品拖拽
   *   只有 18 次真实出画（11.4Hz）、最大空洞 573ms ⇒ 手在动、画面在跳。
   *   冻结 = 把手柄/物体所在帧的排序请求压到「松手后再排」，期间用上一帧的排序结果
   *   连续出画（16ms 档，≈60Hz）。视觉代价只有一处：拖拽途中被拖物件与底模的
   *   前后混合顺序短暂不准（小面积、瞬态），松手立刻被一次排序纠正。
   */
  const sortFrozenRef = useRef(false);
  /** 渲染锁世代号：每次上锁 +1；迟到的 spark.update 回调只对得上号的那次负责（防误放他人锁） */
  const lockSeqRef = useRef(0);
  // ★ 指针按下状态：拖拽期间保持动画循环运行（OrbitControls 需要每帧 update）
  const pointerDownRef = useRef(false);
  // ★ 编辑器交互窗口：滚轮/拖拽后短时降排序频率（3DGS 排序是拖拽卡顿主因）
  const interactionUntilRef = useRef(0);
  /**
   * ★ 「手势期先出画」欠下的那次精确补画（editor 档）。
   *   stalePaint 直接提交旧次序 ⇒ 画面跟手，但呈现的帧次序是过期的；这些帧本应由
   *   手势结束后的一次「排序完再画」收尾（见 sortFrozenRef 上方注释的承诺）。
   *   标记为真时循环不得自停，直到真的走了一次非 stale 出画才清 —— 否则相机一停、
   *   needsNext 转假，循环当场冻结在过期次序那一帧（真机实测：PAIR 像素差 13.7→32.4，
   *   松手后 1.2~2.3s 不再出画）。
   */
  const pendingPrecisePaintRef = useRef(false);
  // ★ 环绕未运行警告只提示一次（避免每 60 帧刷屏）
  const orbitWarnedRef = useRef(false);
  // ★ 交互唤醒监听的清理函数（组件卸载时调用）
  const wakeCleanupRef = useRef<(() => void) | null>(null);

  // ★ 动画帧计数器 & 环绕相机位置监控
  const frameCountRef = useRef(0);
  const lastOrbitCamPosRef = useRef<string>('');
  const orbitStallFrameCountRef = useRef(0);
  
  // ✅ 新增：场景装饰管理器
  const decorationRef = useRef<SceneDecoration | null>(null);
  
  // ★ 模型缓存：加速2次切换相同模型
  const modelCacheRef = useRef<Map<string, THREE.Object3D | SplatMesh>>(new Map());
  
  // ★ 存储dispose函数，用于组件卸载时自动释放资源
  const cleanupRef = useRef<(() => void) | null>(null);

  // 环绕控制器实例
  const orbitControllerRef = useRef<import('./orbits').OrbitController | null>(null);

  // State
  const [loading, setLoading] = useState(true);
  loadingRef.current = loading;   // ★ 供 animate 的按需渲染判定读取（避免闭包过期）
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [modelLoaded, setModelLoaded] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);  // ✅ 对齐V2：相机就绪状态
  const [loadingStage, setLoadingStage] = useState<'initializing' | 'loading' | 'processing' | 'rendering'>('initializing');  // ✅ 对齐V2：加载阶段
  const [isFadingOut, setIsFadingOut] = useState(false);  // ✅ 对齐V2：加载完成淡出状态
  // ★ 2026-10-26：skeletonActive 值已不再被读取（海报改为「整个模型加载期」兜底，见下方 poster 渲染），
  //   仅保留 setter 作为骨架生命周期内部记账，值绑定以下划线前缀规避未使用告警。
  const [_skeletonActive, setSkeletonActive] = useState(false);

  // ★ 关键修复：之前 Base3DViewer 只在内部 setProgress，onProgress prop 从未被调用过
  //   导致 UniversalGaussianCardV3 → GalleryPage 的 detailProgress 永远是 0，弹框进度条没数字。
  //   这里用 useEffect 监听 progress 变化，主动回调 onProgress 通知父组件。
  useEffect(() => {
    onProgress?.(progress);
  }, [progress, onProgress]);

  // ★ 相机模式 UI 状态（与 prop cameraMode 同步，供工具栏切换和动态提示）
  const [cameraUIMode, setCameraUIMode] = useState<'orbit' | 'fly' | 'walk'>('orbit');
  
  // ✅ 对齐V2：使用状态机管理加载生命周期（防止重复加载和并发问题）
  const [stateMachine, setStateMachine] = useState<{
    state: 'UNINITIALIZED' | 'INITIALIZING' | 'READY' | 'LOADING' | 'LOADED' | 'ERROR';
    currentModelUrl: string;
  }>({ 
    state: 'UNINITIALIZED',  // ✅ 对齐V2：使用UNINITIALIZED而不是IDLE
    currentModelUrl: '' 
  });

  // FPS计数器
  const fpsCounterRef = useRef<{ count: number; lastTime: number }>({
    count: 0,
    lastTime: performance.now()
  });
  const [fps, setFps] = useState(0);
  
  // ✅ 对齐V2：用户交互状态
  const isInteractingRef = useRef(false);
  
   // ✅ 对齐V2：相机配置管理引用（第1586-1587行）
  const prevConfigRef = useRef<CameraConfig | null>(null);
  const currentTweenRef = useRef<Tween | null>(null);  // 保存当前Tween动画引用

  // ★ 环绕控制器初始化（在 cameraReady 后执行一次）

  /** ★ 2026-11-13：用户/外部是否已接管镜头（指针交互或程序化飞行）——加载完成不再重放相机配置 */
  const cameraTouchedRef = useRef(false);
  // ★ 保存当前 orbitDuration（闭包安全，用于 applyCameraConfig 中恢复环绕）
  const orbitDurationRef = useRef(orbitDuration);
  useEffect(() => { orbitDurationRef.current = orbitDuration; }, [orbitDuration]);
  
  // ★ 标记模型切换前环绕是否正在运行（用于加载完成后恢复）
  const savedOrbitActiveRef = useRef(false);
  
  // ★ 标记相机配置动画停止前环绕是否在运行（用于动画完成后恢复）
  const wasOrbitActiveBeforeCameraRef = useRef(false);

  // ★ 追踪上一轮的 orbitEnabled，用于 cleanup 判断是否需要 stop
  const prevOrbitEnabledRef = useRef(orbitEnabled);

  // ★ 标记控制器已就绪，用于 prop effect 的依赖（替代不稳的 cameraReady）
  const [ctrlReady, setCtrlReady] = useState(false);

  // ★ [fix] 环绕快照的初值必须取 **prop 值**。
  //   第 22 轮曾硬编码 true（"防止 else 分支意外覆盖为 false"），但宿主显式传 `autoRotate={false}`
  //   时（如编排器 SceneCanvas），`orbitEnabled=false` 的 else 分支会把 oc.autoRotate **强制写回 true**：
  //   ⇒ OrbitControls 每帧绕 target 匀速自转（不写 target、半径恒定）——相机被"直写位置+朝向"，
  //     拖拽期间渲染循环被唤醒（每帧 objectChange），整个空间肉眼可见地"移动方位"，
  //     且与面板/商品手势无关（两者一视同仁）。这就是「拖面板底模跟着动」的真凶（S3.14 根因）。
  const savedAutoRotateRef = useRef<boolean>(autoRotate);

  useEffect(() => {
    if (!cameraReady || !cameraRef.current || !controlsRef.current || orbitControllerRef.current) return;

    const ctrl = new OrbitController(cameraRef.current, controlsRef.current);
    orbitControllerRef.current = ctrl;
    setCtrlReady(true);

    // 同步初始 prop
    if (orbitMode) ctrl.setMode(orbitMode);
    if (orbitSpeed) ctrl.setSpeed(orbitSpeed);
    if (orbitModeParams) ctrl.setParams(orbitModeParams);

    // 事件回调
    ctrl.setEvent('onCycleComplete', () => onOrbitCycleComplete?.());
    ctrl.setEvent('onPositionUpdate', (snapshot: import('./orbits').OrbitSnapshot) => {
      onOrbitPositionUpdate?.({
        position: [snapshot.position.x, snapshot.position.y, snapshot.position.z],
        target: [snapshot.target.x, snapshot.target.y, snapshot.target.z],
      });
    });

    if (orbitPresetProp) {
      const preset = findPresetById(orbitPresetProp);
      if (preset) {
        ctrl.setMode(preset.modeId);
        ctrl.setParams(preset.params);
      }
    }

    console.log('[OrbitController] 已初始化, mode:', ctrl.getCurrentMode().meta.id);
  }, [cameraReady]);

  // ★ 卸载时安全停止环绕
  useEffect(() => {
    return () => {
      orbitControllerRef.current?.stop();
    };
  }, []);

  // ★ Prop 驱动环绕启停
  useEffect(() => {
    const ctrl = orbitControllerRef.current;
    const controls = controlsRef.current;
    
    if (!ctrl || !controls) {
      if (orbitEnabled) {
        console.log('[OrbitController] 延迟启动：等待控制器初始化');
      }
      return;
    }

    if (orbitEnabled) {
      // ★ 停止平滑过渡Tween（防止两个Tween系统争夺相机控制权）
      if (currentTweenRef.current) {
        currentTweenRef.current.stop();
        currentTweenRef.current = null;
      }

      // ★ 关键修复：暂停 autoRotate 避免冲突
      savedAutoRotateRef.current = controls.autoRotate;
      controls.autoRotate = false;
      ctrl.start(orbitDuration);
    } else {
      ctrl.stop();
      // 恢复 autoRotate
      controls.autoRotate = savedAutoRotateRef.current;
    }
    onOrbitStateChange?.(orbitEnabled);

    prevOrbitEnabledRef.current = orbitEnabled;

    // ★ 安全清理：仅当 orbitEnabled 从 true→false 时才 stop，
    // 防止 cameraReady / onOrbitStateChange 等 deps 变更意外中断环绕
    return () => {
      if (prevOrbitEnabledRef.current) {
        ctrl.stop();
        controlsRef.current && (controlsRef.current.autoRotate = savedAutoRotateRef.current);
      }
    };
  }, [orbitEnabled, orbitDuration, ctrlReady]);

  // ★ Prop 驱动模式切换
  useEffect(() => {
    if (!orbitMode || !orbitControllerRef.current) return;
    orbitControllerRef.current.setMode(orbitMode);
  }, [orbitMode]);

  // ★ Prop 驱动速度设置
  useEffect(() => {
    if (!orbitSpeed || !orbitControllerRef.current) return;
    orbitControllerRef.current.setSpeed(orbitSpeed);
  }, [orbitSpeed]);

  // ★ Prop 驱动模式参数
  const prevOrbitParamsRef = useRef<string>('');
  useEffect(() => {
    if (!orbitModeParams || !orbitControllerRef.current) return;
    // ★ [fix] 序列化比较，防止对象引用变化导致 setParams → restartAnimation 无限循环
    const serialized = JSON.stringify(orbitModeParams);
    if (prevOrbitParamsRef.current === serialized) return;
    prevOrbitParamsRef.current = serialized;
    orbitControllerRef.current.setParams(orbitModeParams);
  }, [orbitModeParams]);

  // ★ Prop 驱动环绕预设切换（模型切换时重新应用预设）
  useEffect(() => {
    const ctrl = orbitControllerRef.current;
    if (!ctrl || !orbitPresetProp) return;
    const preset = findPresetById(orbitPresetProp);
    if (preset) {
      ctrl.setMode(preset.modeId);
      ctrl.setParams(preset.params);
    }
  }, [orbitPresetProp]);

  // ★ Prop 驱动中心垂直偏移（实时更新环绕轨道高度）
  useEffect(() => {
    const ctrl = orbitControllerRef.current;
    if (!ctrl) return;
    ctrl.setCenterOffset(orbitCenterYOffset);
  }, [orbitCenterYOffset]);
  
  // ★ Prop 驱动相机距离（margin变化时平滑重设相机位置，不重新加载模型）
  useEffect(() => {
    if (!modelLoaded || !cameraRef.current || !canvasRef.current || !modelRef.current) return;
    if (!autoCenter) return;
    // 环绕运行时暂停，避免Tween冲突
    if (orbitControllerRef.current?.isActive) {
      orbitControllerRef.current.stop();
    }
    smartFitCameraToObject(modelRef.current, cameraRef.current, canvasRef.current, {
      margin,
      trimThreshold: 0.05,
      preferAxis: 'auto',
      autoCenter: true
    });
    console.log(`[Orbit/MarginEffect] 🔍 margin变化: margin=${margin}, modelLoaded=${modelLoaded}, hasCtrl=${!!orbitControllerRef.current}, isActive=${orbitControllerRef.current?.isActive}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [margin]);
  
  // ★ 相机模式切换（orbit ↔ fly ↔ walk）
  // 切换时启用目标控制器，禁用另一个
  useEffect(() => {
    const prevMode = cameraModeRef.current; // ★ 先取旧值（2026-10-25 幂等修复）
    cameraModeRef.current = cameraModeProp;
    setCameraUIMode(cameraModeProp);
    const oc = controlsRef.current;
    const fc = flyControlsRef.current;
    // ★ 2026-10-25：只要求 oc——FlyControls 缺失（未创建/已销毁）不该阻塞轨道控制器启用，
    //   否则 oc 会永远停在初始化时的 enabled=false（探针实测 oc.enabled=false 即此因）。
    if (!oc) return;

    // ★ 停止所有控制器
    oc.enabled = false;
    if (fc) (fc as any).enabled = false;
    if (orbitControllerRef.current?.isActive) orbitControllerRef.current.stop();

    if (cameraModeProp === 'orbit') {
      // 轨道模式：标准 OrbitControls
      // ★ 2026-10-25 P0：`oc.enabled` 必须尊重 `enableControls`（编辑器在落点类工具下传 false）。
      //   旧写法恒 true ⇒ 调用方刚禁用、本 effect 一跑又把它打开，拖面板 Gizmo 的手势一旦漏过
      //   就变成「转相机」（用户实测「拖看板/海报 XYZ，相机就变动」的真正开关）。
      oc.enabled = enableControls;
      oc.autoRotate = autoRotate;
      // ★★ 2026-10-25 幂等修复：target 归零只在**模式真正切换**时做。
      //   此前本 effect 每次重跑都把轨道目标砸回原点——deps 里的 onCameraModeChange 若不稳定
      //   （父组件内联箭头）⇒ 父组件任意重渲染都会清掉用户的轨道目标，
      //   单击改方位/双击聚焦/平移视角全部 ~200ms 内被打回原点（运行时栈取证 served:398）。
      //   首挂 prev='orbit' 不归零：新 controls 的 target 本就是原点，行为不变。
      // ★ 2026-11-28：切回环绕不得改机位/朝向。旧实现 target 砸回原点
      //   ⇒ fly 的当前视线被强行拉向模型中心，用户看到“只是切模式，镜头动了”。
      //   这里沿当前视线取枢轴（距离沿用相机到旧 target 的半径），位置/朝向保持。
      if (prevMode !== 'orbit' && cameraRef.current) {
        const cam = cameraRef.current;
        const radius = Math.max(0.001, cam.position.distanceTo(oc.target));
        const dir = new THREE.Vector3();
        cam.getWorldDirection(dir);
        oc.target.copy(cam.position).addScaledVector(dir, radius);
      }
      oc.update();
    } else if (cameraModeProp === 'fly') {
      // 飞行模式：点击即飞 + 轻量 WASD
      oc.enabled = true;  // 保留 OrbitControls 用于 drag-to-look
      oc.autoRotate = false;
      // 禁用 pan，保留 rotate
      oc.enablePan = false;
      oc.update();
      (fc as any).enabled = true;
      if (cameraRef.current) {
        (fc as any).position0?.copy?.(cameraRef.current.position);
      }
    } else if (cameraModeProp === 'walk') {
      // 步行模式：FlyControls WASD 漫游 —— 第 22 轮：速度从 props 读取
      if (fc) {
        (fc as any).enabled = true;
        fc.movementSpeed = walkSpeed;
        fc.rollSpeed = rollSpeed;
        if (cameraRef.current) {
          (fc as any).position0?.copy?.(cameraRef.current.position);
        }
      }
    }
    onCameraModeChange?.(cameraModeProp);
    // ★ 2026-10-25：enableControls 入依赖——切工具时本 effect 重新把 oc.enabled 同步到正确值。
    //   （target 归零仍受 prevMode 幂等保护：编辑器恒 'orbit'，不会误清用户的轨道目标。）
  }, [cameraModeProp, autoRotate, onCameraModeChange, enableControls, controlsReady]);

  // ★ 2026-10-29：`enablePan` 必须**响应式**。编辑器现在按工具切换它——落点类工具（落子标注/
  //   落内容面板）右键按下即「快速落点」，pan 若同时开着，落点那一下会把视角拖着平移。
  //   而旧代码只在初始化 effect 里写过一次 controls.enablePan（见 :1092），切工具不生效，
  //   于是「工具切过去了、pan 还是开」——探针实测 enablePan 恒 true 即此因。
  //   飞行/步行的 pan 由上面的模式切换 effect 各自决定，这里不越权。
  useEffect(() => {
    const oc = controlsRef.current;
    if (!oc) return;
    if (cameraModeRef.current !== 'orbit') return;
    oc.enablePan = enablePan;
  }, [enablePan, controlsReady]);

  // ★ 键盘快捷键：1=轨道模式，2=飞行模式，3=步行模式（第 22 轮：受 enableKeyboard 控制）
  useEffect(() => {
    if (!enableKeyboard) return; // ★ 关闭时完全禁用键盘
    const handler = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') return;
      if (e.key === '1') { cameraModeRef.current = 'orbit'; setCameraUIMode('orbit'); setStateMachine(prev => ({ ...prev })); }
      if (e.key === '2') { cameraModeRef.current = 'fly'; setCameraUIMode('fly'); setStateMachine(prev => ({ ...prev })); }
      if (e.key === '3') { cameraModeRef.current = 'walk'; setCameraUIMode('walk'); setStateMachine(prev => ({ ...prev })); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // ★ 模型加载完成后：如果切换前环绕正在运行，自动重启（以新相机位置重建上下文）
  useEffect(() => {
    if (!modelLoaded) {
      console.log('[Orbit/Restore] ⏳ 模型未加载完成，跳过恢复');
      return;
    }
    console.log(`[Orbit/Restore] 🔍 检测恢复条件: savedOrbitActiveRef=${savedOrbitActiveRef.current}, ctrlExists=${!!orbitControllerRef.current}, ctrlActive=${orbitControllerRef.current?.isActive ?? 'N/A'}`);
    if (!savedOrbitActiveRef.current) return;
    
    savedOrbitActiveRef.current = false;
    
    // ★ 停止智能居中Tween，防止与环绕争夺控制权
    if (currentTweenRef.current) {
      currentTweenRef.current.stop();
      currentTweenRef.current = null;
    }
    
    console.log('[Orbit/Restore] 🟢 模型加载完成，准备恢复环绕动画');
    orbitControllerRef.current?.start(orbitDurationRef.current);
    console.log('[Orbit/Restore] ✅ 环绕动画恢复完成');
  }, [modelLoaded]);
  
  // Spark渲染状态管理
  const sparkReadyRef = useRef(false);
  const sparkFailedRef = useRef(false);
  // ★ 连续失败计数：spark.update() 偶发内部竞态（排序/读回 worker 竞态、卸载竞态）是
  //   瞬时错误，一次失败就永久移除 Spark 会让整屏 splat 没人画（黑画布）。
  //   连续 MAX_SPARK_FAIL_STREAK 次才算真挂，瞬时失败下一帧自动重试。
  const sparkFailStreakRef = useRef(0);
  const renderingLockRef = useRef(false);
  const renderingLockTimerRef = useRef(0);

  // ========== 模型变换应用（方向/坐标系校正） ==========

  const applyModelTransform = useCallback((object: THREE.Object3D | SplatMesh, transform?: ModelTransformParams) => {
    if (!transform) return;
    if (transform.rotation) {
      object.rotation.set(transform.rotation[0], transform.rotation[1], transform.rotation[2]);
    }
    if (transform.position) {
      object.position.set(transform.position[0], transform.position[1], transform.position[2]);
    }
    if (transform.scale !== undefined) {
      const s = Array.isArray(transform.scale)
        ? new THREE.Vector3(transform.scale[0], transform.scale[1], transform.scale[2])
        : new THREE.Vector3(transform.scale, transform.scale, transform.scale);
      object.scale.copy(s);
    }
    object.updateMatrixWorld(true);
  }, []);

  /**
   * ★ 变换响应式传播（2026-09-30 修复「旋转工具/朝向纠正对底模无效」）：
   *   加载时只施加一次 `applyModelTransform`，之后合成器 gizmo 旋转、实例 overrideTransform
   *   （绕 X 翻转 180° 纠正倒立）改变 `effectiveModelTransform` 时，**已上屏的对象不会重新施加**
   *   ⇒ 表现为「工具没反应」。该 effect 在变换变化时重新施加到当前模型与骨架点云。
   *   ★ 安全性：`applyModelTransform` 内部用 `.set()/.copy()` 直接赋值（非累乘），可安全重复施加。
   */
  useEffect(() => {
    if (modelRef.current) applyModelTransform(modelRef.current, effectiveModelTransform);
    if (skeletonRef.current?.points) applyModelTransform(skeletonRef.current.points, effectiveModelTransform);
    // ★ 变换变了 ⇒ 包围盒（长宽高/对角线）随之变化，而点径是按 bbox 对角线定标的
    //   （calibrateSkeletonPointSize = diag × 0.0058）⇒ 必须广播一次重标定，
    //   否则会出现「纠正朝向/旋转后点云变成巨泡」。传空 patch = 只重算、不改调参。
    try { setSkeletonDotTuning({}); } catch (e) { /* 重标定失败不影响变换 */ }
  }, [effectiveModelTransform, applyModelTransform]);

  /** 从缓存模型派生出一个带当前变换的独立实例，避免全局缓存被污染。
   *  对 GLB/OBJ/PLY 等标准网格执行 clone；对 SplatMesh 直接复用（同一模型通常在各视图使用同一校正）。 */
  const deriveModelFromCache = useCallback((cached: THREE.Object3D | SplatMesh): THREE.Object3D | SplatMesh => {
    if (isGaussianObject(cached)) {
      return cached;
    }
    try {
      const cloned = cached.clone(true) as THREE.Object3D;
      return cloned;
    } catch (err) {
      console.warn('模型 clone 失败，复用缓存实例（可能导致多视图变换共享）:', err);
      return cached;
    }
  }, []);

  // ========== 智能居中算法（使用 SmartCenteringEngine） ==========

  
  const smartFitCameraToObject = useCallback(
    (object: THREE.Object3D | SplatMesh, camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement, config: FitConfig) => {
      const result = SmartCenteringEngine.calculateFit(object, canvas, config);
      camera.up.set(0, 1, 0);
      
      // ★ 关键修复：立即设置 controls.target（不等待Tween），防止相机漂移
      if (controlsRef.current) {
        controlsRef.current.target.copy(result.modelCenter);
        controlsRef.current.update();
      }
      
      // ★ 关键修复：如果相机还在原点附近（刚初始化/切换模型），直接跳转到最终位置
      if (camera.position.length() < 1.0) {
        camera.position.copy(result.cameraPosition);
        camera.updateProjectionMatrix();
      }
      
      // ★ 平滑过渡：使用 Tween 从当前位置动画过渡到目标
      if (currentTweenRef.current) {
        currentTweenRef.current.stop();
        currentTweenRef.current.remove();
      }
      
      const startPos = camera.position.clone();
      const startTarget = controlsRef.current?.target.clone() || new THREE.Vector3(0, 0, 0);
      const endPos = result.cameraPosition;
      const endTarget = result.modelCenter;
      
      const distance = startPos.distanceTo(endPos);
      const duration = Math.min(Math.max(distance * 500, 1000), 2500);
      
      const tween = new Tween({
        px: startPos.x, py: startPos.y, pz: startPos.z,
        tx: startTarget.x, ty: startTarget.y, tz: startTarget.z,
      })
        .to({
          px: endPos.x, py: endPos.y, pz: endPos.z,
          tx: endTarget.x, ty: endTarget.y, tz: endTarget.z,
        }, duration)
        .easing(Easing.Quadratic.InOut)
        .onUpdate(({ px, py, pz, tx, ty, tz }) => {
          camera.position.set(px, py, pz);
          if (controlsRef.current) {
            controlsRef.current.target.set(tx, ty, tz);
            controlsRef.current.update();
          }
        })
        .onComplete(() => {
          // ★ 2026-10-28 真 bug 修复：tween 完成后必须清空 currentTweenRef。
          //   旧代码只更新相机、从不置空 ⇒ 该 ref 恒为真，导致：
          //   ① 环绕自愈监控（1947 行 `!currentTweenRef.current`）永远判定「有动画在跑」而失效；
          //   ② 编辑器按需渲染判定恒为「动画中」⇒ 静止期照旧每帧渲染（实测 79/79 帧渲染）。
          //   用 === tween 判定，避免清掉期间新启动的动画。
          if (currentTweenRef.current === tween) currentTweenRef.current = null;
          camera.position.copy(endPos);
          camera.lookAt(endTarget);
          camera.updateProjectionMatrix();
          if (controlsRef.current) {
            controlsRef.current.target.copy(endTarget);
            controlsRef.current.update();
          }
          console.log('✅ 智能居中平滑过渡完成');
        })
        .start();
      
      currentTweenRef.current = tween;
      
      // ★ 关键修复：将 tween 注册到全局 TWEEN 组，使每帧的 TWEEN.update() 能推进动画
      TWEEN.add(tween);
      
      const size = new THREE.Vector3();
      new THREE.Box3().setFromObject(object).getSize(size);
      return { center: result.modelCenter, distance: result.cameraPosition.distanceTo(result.modelCenter), trimmedSize: size };
    },
    []
  );

  /**
   * 初始化Three.js场景（完全对齐V2实现）
   */
  const initScene = useCallback((): boolean => {
    if (!containerRef.current || !canvasRef.current) return false;  // ✅ 对齐V2：返回false表示失败

    const container = containerRef.current;
    const width = container.clientWidth || 400;
    const height = container.clientHeight || 400;

    // 清理旧场景
    if (rendererRef.current) {
      // ★★ 2026-10-01 P0：`dispose()` 不归还 WebGL 上下文，必须 forceContextLoss()
      //   否则反复重建 ⇒ 上下文泄漏 ⇒ 浏览器「Too many active WebGL contexts」⇒ 画面不再渲染。
      //   详见 SparkEngineAdapter.unmount 同款注释。
      try { (rendererRef.current as any).forceContextLoss?.(); } catch { /* 忽略 */ }
      rendererRef.current.dispose();
    }
    composerRef.current?.dispose();
    composerRef.current = null;
    unsharpPassRef.current = null;
    if (controlsRef.current) {
      controlsRef.current.dispose();
    }

    // 创建场景
    const scene = new THREE.Scene();
    scene.background = transparentBackground ? null : new THREE.Color(backgroundColor);  // ✅ 透明档 = 交给宿主底层
    sceneRef.current = scene;

    // ✅ 修复：添加完整的灯光系统（参考UniversalGaussianCardV2）
    const ambientLight = new THREE.AmbientLight('#ffffff', 0.6);
    scene.add(ambientLight);

    const mainLight = new THREE.DirectionalLight('#ffffff', 1.2);
    mainLight.position.set(5, 8, 5);
    mainLight.castShadow = false;
    scene.add(mainLight);

    const fillLight = new THREE.DirectionalLight('#aabbff', 0.4);
    fillLight.position.set(-3, -2, -3);
    scene.add(fillLight);

    const topLight = new THREE.DirectionalLight('#ffffff', 0.3);
    topLight.position.set(0, 10, 0);
    scene.add(topLight);

    const hemisphereLight = new THREE.HemisphereLight('#667eea', '#1a1a2e', 0.3);
    scene.add(hemisphereLight);

    console.log('💡 灯光系统已初始化');

    // ✅ 修复2：创建相机（完全对齐V2配置）
    // ★ D3：编辑器大场景需放大 far，展示卡片保持 1000 默认（防远处底模/商品被裁掉）
    const camera = new THREE.PerspectiveCamera(fov, width / height, 0.01, cameraFarOverride ?? 1000);
    camera.position.set(0, 0.6, 4);  // 合理的初始位置，减少加载跳动
    camera.up.set(0, 1, 0);
    cameraRef.current = camera;
    perspCameraRef.current = camera;

    // 创建渲染器
    // ★ 移动端降配：触屏/小屏设备（coarse pointer）关闭抗锯齿、限制 DPR=1.5，
    //   显著降低 GPU 负载，避免多卡片同屏渲染掉帧（"不丝滑"主因）。
    const isCoarse = typeof window !== 'undefined' &&
      window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas: canvasRef.current,
        antialias: !isCoarse,
        // ★ 透明画布需要 alpha 通道；不透明背景时 scene.background 会盖满，视觉零变化
        alpha: true,
        powerPreference: isCoarse ? 'low-power' : 'high-performance'
      });
    } catch (err) {
      // ★ WebGL 上下文创建失败：记录诊断信息后抛出，由初始化调用方统一置 ERROR 态，
      //   避免异常逃逸导致 UI 永远停留在「初始化场景 0%」。
      let probe = '探测异常';
      try { probe = canvasRef.current!.getContext('webgl2') ? '可用' : '不可用'; } catch { probe = '探测异常'; }
      console.error('❌ WebGL 渲染器创建失败:', err, '；webgl2 直探:', probe);
      throw new Error(
        `WebGL 上下文创建失败（webgl2 直探=${probe}）。常见原因：① 浏览器 GPU 加速被禁用（地址栏打开 chrome://gpu 检查）；② 同页 WebGL 上下文过多（关闭其他 3D 标签页或重启浏览器）。原始错误：${err instanceof Error ? err.message : String(err)}`
      );
    }
    renderer.setSize(width, height);
    // ★ 透明档：清屏 alpha=0（渲染器创建后才能设置，原写法在 scene 创建处提前引用了 renderer）
    if (transparentBackground) renderer.setClearColor(0x000000, 0);
    // 手机端 DPR 封顶 1.5（Retina 手机 DPR=3，full DPR 渲染分辨率 ×9 极吃 GPU）
    // 桌面封顶 2.5（原 2 在 4K/Retina 屏低于原生像素密度导致模糊；2.5 平衡清晰度与性能）
    const maxDpr = isCoarse ? 1.5 : 2.5;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));

    // ★ 色彩管理管线（2026-09-29 深度评估，见 MEMORY §4 + _probe-post.mjs）：
    //   输出色空间恒为 SRGB（显式声明防被其它初始化路径覆盖）。
    //   toneMapping 改 ACESFilmic —— three 的 renderer.toneMapping 对 Spark ShaderMaterial
    //   本身无效（Spark 自带 encodeLinear），ACES 真正生效是在后处理 OutputPass 读取本值；
    //   直渲兜底（composer 未就绪）仍为扁平输出。曝光 1.0 配 ACES 为标准 filmic 压缩。
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // ★ 编辑器/展示统一对齐官方 viewer26：ACES + 后处理锐化。
    //   编辑器不放 blur、不裁剪 Spark 高斯核（见下方 editor 分支），避免“降清晰度”；
    //   toneMapping 仍用 ACES，保证高光层次与官方引擎观感一致。
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;

    rendererRef.current = renderer;

    // ★ 2026-11-12 显卡驱动重置（TDR）自愈：本机 Intel igfxn 近 14 天重置 12 次。
    //   驱动被系统重置时 WebGL 上下文会丢，编辑器画面直接黑掉（用户会当成"崩溃"）。
    //   preventDefault 让浏览器尝试原地恢复；恢复不了由全局 glRecovery 整页重载一次（有 autoSave）。
    try {
      const glCanvas = renderer.domElement;
      glCanvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        console.warn('[viewer] WebGL 上下文丢失（多为显卡驱动重置），等待恢复…');
        window.dispatchEvent(new CustomEvent('web3d:gl-lost'));
      });
      glCanvas.addEventListener('webglcontextrestored', () => {
        console.warn('[viewer] WebGL 上下文已恢复');
        window.dispatchEvent(new CustomEvent('web3d:gl-restored'));
      });
    } catch { /* 忽略：不影响渲染主流程 */ }

    // ✅ 修复3：完善OrbitControls配置（完全对齐V2）
    if (enableControlsRef.current) {
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = dampingFactor;
      controls.autoRotate = autoRotate;
      controls.autoRotateSpeed = autoRotateSpeed;
      // ★ 第 22 轮：鼠标灵敏度从 props 读取
      controls.rotateSpeed = rotateSpeed;
      controls.zoomSpeed = zoomSpeed;
      
      // 立即设置控制器目标点，防止加载过程中相机跳动
      controls.target.set(0, 0, 0);
      controls.update();
      
      // 加载过程中禁用控制器交互，防止相机位置被修改
      controls.enabled = false;
      
      // 仰角限制 - 根据布局模式调整
      if (layout === 'featured') {
        // featured模式：完全放开限制，允许360度自由旋转
        controls.minPolarAngle = 0;           // 最小0度（从正上方）
        controls.maxPolarAngle = Math.PI;     // 最大180度（从正下方）
      } else {
        // 其他布局模式：保留适度限制
        controls.minPolarAngle = Math.PI / 4;      // 最小45度
        controls.maxPolarAngle = Math.PI / 2.5;    // 最大72度
      }
      
      // 水平360度自由旋转
      controls.minAzimuthAngle = -Infinity;
      controls.maxAzimuthAngle = Infinity;
      
      // ★ 编辑器平移（D1）：默认 false（展示卡片保持），编辑器传 true 开启右键/双指平移
      controls.enablePan = enablePan;
      // ★ 编辑器光标缩放（D2）：滚轮朝光标，无需先双击对焦
      if (zoomToCursor) controls.zoomToCursor = true;

      // ★ 距离限制：防止相机贴脸进入 splat 体内部（导致局部剧烈噪点/模糊）
      //   D3：编辑器放宽 min/max，大场景（828m+）不被 200m 钳住、可拉远看全貌；小场景仍可贴近检视
      controls.minDistance = minDistanceOverride ?? 0.3;
      controls.maxDistance = maxDistanceOverride ?? 200;
      
      controlsRef.current = controls;
      console.log('🎮 OrbitControls已配置完成');
    }

    // ★ FlyControls：飞行模式（WASD 漫游）—— 第 22 轮：速度/灵敏度从 props 读取
    if (enableControlsRef.current) {
      const flyControls = new FlyControls(camera, renderer.domElement);
      flyControls.movementSpeed = flySpeed;
      flyControls.rollSpeed = rollSpeed;
      flyControls.dragToLook = true;
      // 初始禁用，由相机模式切换控制
      (flyControls as any).enabled = false;
      flyControlsRef.current = flyControls;
      console.log('✈️ FlyControls已初始化');
    }

    // ✅ 对齐V2：标记相机和控制器已就绪
    setCameraReady(true);
    console.log(' 相机和控制器已初始化完成');

    // 创建SparkRenderer并添加到场景
    // ★ 渲染参数调优（修复「噪点颗粒/模糊/斑秃」）：
    //   maxStdDev 高斯核 √5≈2.24（原 √3≈1.73 过紧导致 splat 欠采样产生明显颗粒/噪点）
    //   minAlpha 最小透明度 0.008（原 0.02 过高剔除薄特征导致斑秃感）
    //   premultipliedAlpha/depthWrite 保持 Spark 官方默认行为
    // ★ 清晰度铁律（2026-09-29 三栈 A/B 实测，见 _probe-ab-stack.mjs）：
    //   默认 blurAmount=0.3 是终态画面发糊的头号元凶——同模型梯度清晰度实测
    //   0.30→1.34 / 0.12→1.57 / 0.00→1.94（blur 占约 45% 模糊量；viewer26 因引擎级
    //   EWA + 后处理锐化达 6.0）。0.12 在保留 AA 抗锯齿前提下 +17%，是对标 viewer26
    //   观感的稳妥起点；若仍嫌糊且不介意边缘锯齿可继续下调至 0（但缺失 AA 会出现噪点）。
    const spark = new SparkRenderer({
      renderer,
      // ★ 编辑器原画：不做去噪式 alpha 裁剪、不加模糊。
      //   质量档继续保留原先调优值（展示端观感）。
      // ★★ 2026-10-28 画质实测改判（_sweep_pixelradius.mjs / _sweep_closerange.mjs，
      //   同 harness 负控 restore==baseline 逐位吻合）：本模型 scales.codebook 顶到
      //   ln 6.21 ⇒ 存在 500 单位尺度的离群泼溅（15 单位场景），Spark 默认
      //   maxPixelRadius=512 放任其投影成横穿全屏的白色光针（用户「画质根本不行」）。
      //   钳到 32px 后梯度清晰度 远 +9.6% / 全貌 +11.2% / 近景 +6.8%，亮度单调下降
      //   （138.4→131.5 = 奶白雾膜消失）；√8→√3 再收高斯核长尾，叠加后 远 +24.9%。
      //   16px 更锐但近景地面出现颗粒化「钳孔」，故取 32。
      maxStdDev: fullDetailRef.current ? Math.sqrt(5) : Math.sqrt(3),
      minAlpha: fullDetailRef.current ? 0.008 : 0.5 / 255,
      blurAmount: fullDetailRef.current ? 0.12 : 0,
      ...(fullDetailRef.current ? {} : { maxPixelRadius: 32 }),
      premultipliedAlpha: true,
      // ★★ 2026-10-25 回退：depthWrite 必须保持 false（Spark 官方默认）。
      //   官方 SparkRendererOptions.depthWrite 注释明确警告：开启会「undesirable results because
      //   most of the Gsplat is transparent」——高斯是半透明叠加，写深度会破坏 alpha 混合/自排序粒度
      //   → 大面积拉伸条纹、透明度错乱（用户截图「底膜画布很不灵活/乱成一团」的直接原因）。
      //   早前为「让 GPU 深度回读(pickPoint)对高斯生效」擅自改 true 属误判：牺牲画面换拾取不可接受。
      //   拾取改由下方 pickPoint 的「高斯防御（失败返回 null）」+ computeDropWorld 视线兜底，保证不埋地；
      //   要精确表面拾取，后续应走 Spark 原生 SplatMesh.raycast()（raycastable/lodRaycast），勿污染深度缓冲。
      depthWrite: false,
      depthTest: true,
      // ★ 编辑器档：排序节流。默认 minSortIntervalMs=0 ⇒ 相机一动就每帧对 800 万点
      //   做 GPU 基数排序 + 深度回读（getBufferSubData/clientWaitSync 会强制 GPU flush）。
      //   120ms ⇒ 排序 ≤8 次/秒，半透明顺序滞后 ≤120ms（肉眼不可辨），换拖拽跟手度。
      ...(perfProfileRef.current === 'editor' ? { minSortIntervalMs: 120 } : {}),
    });
    if (import.meta.env.DEV) {
      // e2e 探针读相机/控制器实态（操控手感只能靠「拖多少像素→转多少度」断言验证）
      Object.assign(window, {
        __editorSpark: spark,
        __editorCam: camera,
        // ★ 2026-11-10：画布背景真源（探针核对"后台配色盘 → 用户选择 → scene.background 实际生效"）
        __editorScene: scene,
        __editorControls: controlsRef.current,
        __editorFlyControls: flyControlsRef.current,
        __editorMode: () => cameraModeRef.current,
        // 后处理锐化强度读写（画质 A/B 取证：tests/_sharpness_ab_probe.mjs）。
        // 传数值即改档并回读，不传只回读；引用惰性读取，故本行早于 composer 建立也无妨。
        __editorSharpen: (v?: number) => {
          const p = unsharpPassRef.current;
          if (!p) return null;
          if (typeof v === 'number') p.uniforms.amount.value = v;
          return p.uniforms.amount.value as number;
        },
        // e2e 取证：「每帧 60ms 花在哪」只有拿到合成器/渲染器实态才能分档量（关某条 pass 再量
        // 出画帧率）；顺带回读循环的常驻条件（continuous/tween/lock/pointer）。惰性读取，
        // 故写在本行（composer 稍后才建立）也无妨。见 tests/_drag_cost_probe.mjs。
        __editorDbg: () => ({
          composer: composerRef.current,
          renderer: rendererRef.current,
          passes: composerRef.current?.passes?.map((p) => ({
            name: (p as any).constructor?.name ?? '?',
            enabled: (p as any).enabled,
            renderToScreen: !!(p as any).renderToScreen,
          })) ?? null,
          pixelRatio: rendererRef.current?.getPixelRatio?.() ?? null,
          drawingBufferSize: rendererRef.current?.domElement
            ? [rendererRef.current.domElement.width, rendererRef.current.domElement.height]
            : null,
          continuousKeys: [...continuousRenderKeysRef.current],
          renderingLock: renderingLockRef.current,
          // 手势期欠的那次精确补画（tests/_loop_chain_probe.mjs 用它验证「松手后确实收尾」）
          owesPreciseRepaint: pendingPrecisePaintRef.current,
          pointerDown: pointerDownRef.current,
          sortFrozen: sortFrozenRef.current,
          hasTween: !!currentTweenRef.current,
        }),
      });
    }
    sparkRef.current = spark;
    scene.add(spark);

    // ★ 后处理链（2026-09-29 深度评估，见 MEMORY §4 + _probe-post.mjs 控制实验）：
    //   RenderPass(场景) → OutputPass(ACES 色调+色彩管理) → unsharp 锐化。
    //   关键：Spark 渲染进 composer 的 RT 时按 RT 的 linear 色空间自动输出线性
    //   （spark.module.js:13828 按 currentRenderTarget.colorSpace 切换编码），OutputPass
    //   再统一做 ACES + sRGB 编码，无二次编码风险；three 的 renderer.toneMapping 对 Spark
    //   ShaderMaterial 无效，故 ACES 必须走 OutputPass（不能只设 renderer.toneMapping）。
    //   unsharp amount=0.6 在同 harness 实测清晰度 +67%（跳过 UnrealBloom：对清晰度是负贡献）。
    const composer = new EffectComposer(renderer);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(width, height);
    composer.addPass(new RenderPass(scene, camera));
    // OutputPass 保留：负责 ACES 后的 sRGB 输出。
    composer.addPass(new OutputPass());
    // 官方 viewer26 默认 sharpness=0.3；编辑器用同一强度，展示端保留原有 0.6 增强。
    {
      const unsharp = new ShaderPass(UnsharpShader);
      unsharp.uniforms.amount.value = fullDetailRef.current ? 0.6 : 0.3;
      unsharp.uniforms.resolution.value.set(renderer.domElement.width, renderer.domElement.height);
      composer.addPass(unsharp);
      unsharpPassRef.current = unsharp;
    }
    composerRef.current = composer;

    console.log('✨ SparkRenderer已创建并添加到场景');
    
    // ✅ 初始化场景装饰管理器（每次initScene都重新创建，确保绑定当前场景）
    if (decorationRef.current) {
      decorationRef.current.dispose();
      decorationRef.current = null;
    }
    decorationRef.current = new SceneDecoration(scene);
    
    // ✅ 应用装饰配置（如果提供了）
    if (effectiveDecorations) {
      decorationRef.current.apply(effectiveDecorations);
    }
    
    // ★ 2026-10-25：通知「控制器已就位」——让相机模式 effect 在 oc 存在时再跑一次，
    //   把 oc.enabled 同步成正确值（否则永远停在初始化时的 false）。
    setControlsReady(true);
    console.log('🎨 Base3DViewer场景初始化完成');
    return true;  // ✅ 对齐V2：返回true表示成功
    // ★ 2026-10-25：`enableControls` **移出依赖**（原在此 ⇒ 切工具即全量重建场景，见 enableControlsRef 注释）。
    //   它只在**初始化那一刻**决定要不要建控制器；之后的启用/禁用走 oc.enabled 响应式同步。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backgroundColor, autoRotate, effectiveDecorations]);

  /**
   * 加载SPZ模型（高斯泼溅）- 完全对齐V2第857-1006行
   */
  const loadSplatModel = useCallback(async () => {
    if (!sparkRef.current) return;
    
    // ★ 先查全局缓存，再查局部缓存
    let cachedModel = globalModelCache.get(modelUrl);
    if (cachedModel && isGaussianObject(cachedModel)) {
      console.log('📦 命中全局缓存，复用模型:', modelUrl);
      modelCacheRef.current.set(modelUrl, cachedModel); // 同步到局部缓存
    } else {
      const localCached = modelCacheRef.current.get(modelUrl);
      if (localCached && isGaussianObject(localCached)) {
        console.log('📦 命中局部缓存，复用模型:', modelUrl);
        cachedModel = localCached;
      }
    }
    // ★ 2026-10-25 活体校验：跨挂载复用时，缓存里的对象可能已被释放（旧版本卸载即 dispose、
    //   LRU 淘汰、或 WebGL 上下文丢失后数据失效）。拿到"死对象"若照旧上屏 = 黑屏/不可见，
    //   比冷加载还糟。⇒ 以点数可探测性作为最低限度的存活判据，不通过则视为未命中走冷加载。
    if (cachedModel && isGaussianObject(cachedModel) && !isCachedModelAlive(cachedModel)) {
      console.warn('⚠️ 缓存模型已失效（数据被释放），改为冷加载:', modelUrl);
      try { globalModelCache.delete(modelUrl); } catch { /* ignore */ }
      modelCacheRef.current.delete(modelUrl);
      cachedModel = undefined;
    }
    if (cachedModel && isGaussianObject(cachedModel)) {
      setError(null);
      setLoading(true);
      setModelLoaded(false);
      setProgress(10);
      setLoadingStage('initializing');

      if (controlsRef.current) {
        controlsRef.current.enabled = false;
      }

      const derivedModel = deriveModelFromCache(cachedModel) as SplatMesh;
      modelRef.current = derivedModel;
      sparkRef.current.add(derivedModel);
      applyModelTransform(derivedModel, effectiveModelTransform);
      
      // 对缓存模型执行智能居中
      if (autoCenter && cameraRef.current && canvasRef.current && !customCameraConfig) {
        console.log('🎯 缓存模型：执行智能居中...');
        smartFitCameraToObject(derivedModel, cameraRef.current, canvasRef.current, {
          margin: margin,
          trimThreshold: 0.05,
          preferAxis: 'auto',
          autoCenter: true
        });
      }
      
      if (controlsRef.current) {
        controlsRef.current.enabled = true;
      }
      
      if (effectiveDecorations?.labels?.enabled && effectiveDecorations.labels.products && effectiveDecorations.labels.products.length > 0) {
        decorationRef.current?.showLabels();
      }
      
      setProgress(100);
      setIsFadingOut(true);
      setTimeout(() => {
        setLoading(false);
        setModelLoaded(true);
        setIsFadingOut(false);
        setStateMachine(prev => ({ ...prev, state: 'LOADED' }));
        onLoadComplete?.();
      }, 200);  // 缓存加载更快，淡出时间减半
      return;
    }

    let loadingTimedOut = false;
    let progressReceived = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    // ★ 本轮加载的中止器（loadModel 已发新；捕获局部引用，防止超时 abort 误伤更新的加载轮）
    const ac = loadAbortRef.current;
    const signal = ac?.signal;

    try {
      setError(null);
      setLoading(true);
      setModelLoaded(false);
      setProgress(10);
      setLoadingStage('initializing');  // 阶段1: 初始化

      // 关键修复：加载开始时立即禁用控制器，防止相机位置被修改
      if (controlsRef.current) {
        controlsRef.current.enabled = false;
        console.log('🔒 加载开始：禁用控制器');
      }

      // 心跳进度（Vite dev server兼容）
      const heartbeatStart = Date.now();
      heartbeatTimer = setInterval(() => {
        if (loadingTimedOut) return;
        if (progressReceived) return;
        const elapsed = (Date.now() - heartbeatStart) / 1000;
        const simulated = 10 + (1 - Math.exp(-elapsed / 5)) * 65;
        setProgress(Math.min(75, Math.round(simulated)));
      }, 300);

      // 使用 ModelLoader 加载 Splat 模型
      setLoadingStage('loading');  // 阶段2: 加载中

      // ★ 高斯 PLY 走渐进骨架管线（2026-09-24）：边下边上屏 + LoD 后台建树，
      //   总耗时可能远超 25s（如 435M≈40s）但全程有画面 → 该分支超时自适应放宽到 90s。
      const plyFormat = !isStreaming && ((modelFormat || '').toLowerCase() === 'ply' || modelUrl.endsWith('.ply'));
      // ★ 2026-09-30 修复黑屏误报：SOG 流式同样走「轮廓先行 → 薄膜闭环 → 全量加密 → 高斯渐现」
      //   渐进管线（实测 2026国庆 173 万点耗时 34s），25s 绝对超时会在成功前 ~4s 开枪，把已渲染
      //   好的画面切成「加载失败」。⇒ 所有渐进链路（PLY / 流式 / meta.json）统一放宽到 90s。
      //   ★ 2026-10-05 补：.sog 单文件 bundle 直链（场景底模 ModelRef 无 streaming 标记、URL 非
      //     meta.json）同样走 loadSplatModel 渐进管线 → 必须纳入 90s，否则 25s 必误杀（郴州别墅实例）。
      const progressivePipeline = plyFormat || isStreaming === true || /\/meta\.json($|\?)/i.test(modelUrl) || /\.sog($|\?)/i.test(modelUrl);
      const loadTimeoutMs = progressivePipeline ? 90000 : 25000;

      // 超时保护（默认 25 秒；渐进管线 90 秒）
      const timeoutGuard = setTimeout(() => {
        if (!loadingTimedOut) {
          loadingTimedOut = true;
          console.warn(`⚠️ Splat模型加载超时: ${modelUrl}`);
          // ★ 超时同时中止在途管线（2026-10-01）：此前超时只是 UI 认输，百万点解码
          //   仍在后台空转到结束（结果被 `if (loadingTimedOut) return` 丢弃）——
          //   期间主线程持续满载 = 「报了失败还越来越卡」。
          try { ac?.abort(); } catch { /* ignore */ }
          setError(t.viewer.loadingTimeout);
          setLoading(false);
          setModelLoaded(false);
        }
      }, loadTimeoutMs);

      let splat: SplatMesh;
      /** ★ 骨架早取景状态：已动画取景的盒子 + 是否可跳过接管后的二次取景（盒相近则跳，避免相机跳变） */
      let earlyFitBox: THREE.Box3 | null = null;
      let skipFinalFit = false;

      /** ★ 骨架生命周期（PLY 直连与 ModelLoader .splat 渐进路径共用）：
       *  创建→同 modelTransform 挂场景；null=交叉淡化完成仅清引用；失败/切换→disposeNow */
      const handleSkeleton = (sk: SkeletonLike | null) => {
        if (skeletonRef.current && skeletonRef.current !== sk) {
          skeletonRef.current.disposeNow();
        }
        skeletonRef.current = sk;
        setSkeletonActive(!!sk);   // ★ 骨架激活 → 加载 UI 挪到底部细条（不遮挡充实过程）
        if (!sk) {
          // ★ 2026-09-30 修复「卡 90% → 最终误报加载超时」：骨架交叉淡化完成 = 真高斯已接管
          //   = 真·就绪。此前此处仅清引用，成功收尾完全依赖 ModelLoader 的 await 链 —— 该链
          //   一旦不 resolve，加载态永不退（进度停 ~90%），最终被超时守卫误报「加载失败」。
          //   现以「骨架退场」为**独立完成信号**强制收尾（安全网：只清 UI，不重复触发
          //   onLoadComplete，避免与正常成功路径重复取景）。
          if (!loadingTimedOut) {
            setProgress(100);
            setIsFadingOut(true);
            window.setTimeout(() => {
              setLoading(false);
              setModelLoaded(true);
              setSkeletonActive(false);
              setIsFadingOut(false);
            }, 300);
          }
          return;
        }   // null = 交叉淡化完成，骨架已自行移除，仅需清引用
        applyModelTransform(sk.points, effectiveModelTransform);
        sceneRef.current?.add(sk.points);
        console.log('⚡ 骨架先行：点云已上屏（边下边充实）');
        // ★ 骨架早取景：解析达 30%（或 ≥20 万）点 → 相机**动画**飞向轮廓（平滑不跳变）；
        //   盒按 matrixWorld 变换到世界系（骨架已应用 modelTransform）
        const iv = window.setInterval(() => {
          if (skeletonRef.current !== sk || sk.isDisposed) { window.clearInterval(iv); return; }
          const need = sk.totalCount > 0 ? Math.max(50000, Math.floor(sk.totalCount * 0.3)) : 200000;
          if (sk.parsedCount < need || sk.getDenseBBox().isEmpty()) return;   // ★ 密集盒：离群点不参与取景
          window.clearInterval(iv);
          const canvas = canvasRef.current;
          const cam = cameraRef.current;
          const ctl = controlsRef.current;
          // ★ 2026-11-09（用户：模型库调好的机位在编辑器里被自动取景覆盖）：
          //   骨架早取景此前只看 customCameraConfig；编辑器把文档机位当"自定义机位"传进来后
          //   这里自然跳过（不要再单独引 autoCenter：该 prop 一变会重启加载）。
          if (!canvas || !cam || !ctl || customCameraConfig) return;
          sk.points.updateMatrixWorld(true);
          const box = sk.getDenseBBox().clone().applyMatrix4(sk.points.matrixWorld);
          const fit = SmartCenteringEngine.calculateFit(new THREE.Object3D(), canvas, {
            margin, trimThreshold: 0.05, preferAxis: 'auto', autoCenter: true, boundsOverride: box,
          });
          animateCameraTo(cam, ctl, fit.cameraPosition, fit.modelCenter, 700);
          earlyFitBox = box;
          console.log('🎯 骨架早取景完成（相机动画飞向轮廓）');
          // ★★ 2026-10-29 编辑器「尽快可操作」：真机实测同一张 7,995,728 splat 底模
          //   （tests/_load_cache_probe.mjs）+1.98s 骨架已上屏、+4.16s 取景落位，但控制器
          //   原本要等全量加载完成（+9.6s）才 enabled=true ⇒ 用户对着一个已经看得见、
          //   也已经取景到位的场景干等 5.4s 不能转。现在落位即交还控制权。
          //   配套的接管标记：这一段用户真动过相机，末尾那次二次取景就不再把视角拽走
          //   （skipFinalFit 与「盒相近则跳」同一语义，只是触发原因换成「用户已接管」）。
          if (perfProfileRef.current === 'editor') {
            ctl.enabled = true;
            const takeover = () => {
              skipFinalFit = true;
              canvas.removeEventListener('pointerdown', takeover, true);
              canvas.removeEventListener('wheel', takeover, true);
            };
            canvas.addEventListener('pointerdown', takeover, { capture: true });
            canvas.addEventListener('wheel', takeover, { capture: true });
          }
        }, 250);
      };

      // ★★ 编辑器加载提速（2026-10-28 实测 70s 定案）：L1→L4 渐进编排（剪影配额加密
      //   →轮廓先行→薄膜定标→134 批写实加密→9.1s 真高斯渐现）是为**前台观赏**设计的，
      //   编辑器要的是「尽快拿到可编辑的全量泼溅」。实测 107.79MB 在 +3.0s 就已全部落地，
      //   其后 ~55s 全是主线程上的显示调度 choreography：
      //     · 写实加密 134 批 = 33s（每批 refreshDrawCap/位逆序补显/描边放行等**按批**计费）
      //     · 真高斯渐现 = 9.1s（纯时间轴，零数据工作）
      //   两个既有全局旋钮正好各自对上其一，且都只改节奏、终态 numSplats 恒 = count（不降画质）：
      //     setProgressiveSpeed(4) → BATCH 6万→24万，批数 134→34（按批开销 ÷4）
      //     setRevealDurationScale(0.25) → 渐现窗口 9.1s→2.3s
      // ★ 这两个是模块级全局 ⇒ 必须用完还原，否则 SPA 内切到前台展示页会继承粗节奏。
      const editorFast = perfProfileRef.current === 'editor';
      const withEditorPace = async <T,>(run: () => Promise<T>): Promise<T> => {
        if (!editorFast) return run();
        const pacePrev = getProgressiveSpeed();
        const durPrev = getRevealDurationScale();
        setProgressiveSpeed(4);
        setRevealDurationScale(0.25);
        try {
          return await run();
        } finally {
          setProgressiveSpeed(pacePrev);
          setRevealDurationScale(durPrev);
        }
      };
      // ★★ 编辑器不接 getViewport：那是「像素覆盖率门控 / 自适应密度上限」的实测开关源，
      //   属观赏期逻辑；接了就会在写实加密期每 4 批投影百万点（refreshDrawCap）。
      const viewportProvider = editorFast ? undefined : () => {
        const cam = cameraRef.current;
        const el = rendererRef.current?.domElement;
        const w = el?.width ?? 0;
        const h = el?.height ?? 0;
        return cam && w > 0 && h > 0 ? { camera: cam, width: w, height: h } : null;
      };

      // ★ [优先级] isStreaming 优先于 modelFormat 判断
      //   如果 isStreaming=true（有 stream_url/3DGS 标识），直接走 ModelLoader 流式路径
      //   此时 modelFormat 可能是 'ply'（源文件格式），但 URL 是 meta.json，不能按 PLY 加载
      if (plyFormat) {
        // ★ 高斯泼溅PLY → 渐进骨架管线（2026-09-24，替代原「旁路直连 SplatMesh」）：
        //   原实现对 435M 级大文件要等整包下载+解析才可见（25s 超时高发）；
        //   现在边下边解析边显示点云骨架（毫秒级轮廓），就绪后交叉淡化接管。
        // ★ 刻意不用运行时 lod:true（2026-09-24 实测）：LoD 树建树会阻塞 initialized
        //   ~20s（193 万点），用户要干等；泼溅级渐进细化走 .RAD 离线路线（方案 P2）。
        console.log('🌟 高斯PLY：渐进骨架管线（边下边上屏 → 泼溅接管）');
        const prog = await withEditorPace(() => loadGaussianProgressive(modelUrl, {
          onProgress: (p) => {
            if (loadingTimedOut) return;
            progressReceived = true;
            setProgress(Math.min(90, Math.max(10, p)));
          },
          onSkeleton: handleSkeleton,
          // ★ 中止通道（2026-10-01）：卸载/换模型/超时立即停下载停解码（不再空转到解码结束）
          signal,
          // ★★ 视口提供者（2026-09-27 统一轮廓标准）：生产链路必须接，否则覆盖率门控
          //   在生产环境退化为"不测量"（demo 接了、生产没接 = 两个环境判据不同）。
          //   编辑器档除外（见上方 withEditorPace 注：观赏期实测开销，非编辑所需）。
          getViewport: viewportProvider,
        }));
        splat = prog.model as SplatMesh;
        // ★ 骨架早取景后：完整盒与早取景盒相近 → 跳过下方二次取景（避免相机跳变）；
        //   相差大（点序空间偏斜的文件）→ 保留修正（必要时的一次校正）
        if (earlyFitBox) {
          const full = SmartCenteringEngine.sampleSplatBounds(splat);
          if (full && boxesSimilar(earlyFitBox, full)) {
            skipFinalFit = true;
            console.log('⏭️ 骨架取景已覆盖完整盒，跳过二次取景（无跳变）');
          }
        }
      } else {
        // ★ P0-2（2026-09-29 审计）：生产链路此前只透传 {isStreaming, onSkeleton} ⇒
        //   PLY/.splat/.spz 的 skelCov 门控、drawCap 密度上限、真实投影实测全部退化
        //   （「无视口→不做覆盖率实测」），SOG 分支却正常——同机不同格式判据不同。
        //   补齐 getViewport（与上方 PLY 直连分支同款）；onMeansBBox/onStage/signal
        //   属于更深接线（ModelLoader options 已支持），本波先接门控关键项。
        const loadResult = await withEditorPace(() => withRetry(() => ModelLoader.load(modelUrl, (progress) => {
          if (loadingTimedOut) return;
          setProgress(progress.progress);
          if (progress.stage === 'loading') progressReceived = true;
        }, modelFormat as any, {
          isStreaming,
          onSkeleton: handleSkeleton,
          // ★ 中止通道（2026-10-01）：StrictMode 双挂载 / 换模型 / 超时 → 旧管线立即自毁
          signal,
          getViewport: viewportProvider,
        })));

        splat = loadResult.model as SplatMesh;
      }

      // 先清除心跳，防止超时后泄漏
      if (heartbeatTimer) clearInterval(heartbeatTimer);

      clearTimeout(timeoutGuard);

      if (loadingTimedOut) return;

      setLoadingStage('processing');  // 阶段3: 处理中
      modelRef.current = splat;

      // 添加到SparkRenderer
      // ★ 2026-08-06 修复：sparkRef 可能为 null（SparkRenderer 未初始化 / initScene 提前返回 / 渲染器降级），
      //   此时降级直接加入 scene，避免 `Cannot read properties of null (reading 'add')`
      if (sparkRef.current) {
        sparkRef.current.add(splat);
      } else if (sceneRef.current) {
        sceneRef.current.add(splat);
      } else {
        console.warn('[Base3DViewer] 无 sparkRef/sceneRef，无法挂载 SplatMesh');
      }

      // 应用模型变换（方向/坐标系校正）
      applyModelTransform(splat, effectiveModelTransform);

      // ★ 加入缓存（下次切换回此模型直接复用，无需重新下载解析）
      modelCacheRef.current.set(modelUrl, splat);
      globalModelCache.set(modelUrl, splat);  // 同步到全局缓存

      // ★ 关键修复：如果有自定义相机配置，跳过智能居中
      //   （渐进骨架早取景已覆盖完整盒时也跳过——二次取景会让相机跳变，用户实测反馈）
      if (autoCenter && cameraRef.current && canvasRef.current && !customCameraConfig && !skipFinalFit) {
        console.log('🎯 开始执行智能居中...');
        smartFitCameraToObject(splat, cameraRef.current, canvasRef.current, {
          margin: margin,
          trimThreshold: 0.05,
          preferAxis: 'auto',
          autoCenter: true
        });
        console.log('✅ 智能居中完成');
      } else if (customCameraConfig) {
        console.log('⏭️ 跳过智能居中：存在自定义相机配置');
      }

      setLoadingStage('rendering');  // 阶段4: 渲染中

      // 关键优化：模型加载完成后启用控制器交互
      if (controlsRef.current) {
        // 关键修复：智能居中算法已经同步了target，这里只需启用控制器
        controlsRef.current.enabled = true;
        console.log('🎯 控制器已启用');
      }

      // ✅ 对齐V2：模型加载完成后显示产品标签
      if (effectiveDecorations?.labels?.enabled && effectiveDecorations.labels.products && effectiveDecorations.labels.products.length > 0) {
        decorationRef.current?.showLabels();
        console.log('🏷️ 产品标签已显示');
      }

      setProgress(100);
      // 关键优化：先显示淡出动画，再隐藏加载界面
      setIsFadingOut(true);
      setTimeout(() => {
        setLoading(false);
        setModelLoaded(true);
        setIsFadingOut(false);  // 重置淡出状态
        setStateMachine(prev => ({ ...prev, state: 'LOADED' }));  // ★ 状态机转换：进入LOADED状态
        onLoadComplete?.();
      }, 500);  // 淡出动画持续时间
    } catch (err) {
      console.error('❌ Splat model load error:', err);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      // ★ 主动中止（卸载/换模型/超时）不是错误（2026-10-01）：不得置 ERROR 态、不得报错 UI，
      //   更不能触发 PLY 降级重载——新一轮加载可能已在 LOADING，翻状态机会把它打断。
      if (signal?.aborted || (err as Error)?.name === 'AbortError') {
        skeletonRef.current?.disposeNow();
        skeletonRef.current = null;
        setSkeletonActive(false);
        return;
      }
      // ★ 骨架清理：加载失败时点云骨架不能残留在场景里
      skeletonRef.current?.disposeNow();
      skeletonRef.current = null;
      setSkeletonActive(false);
      setStateMachine(prev => ({ ...prev, state: 'ERROR' }));  // ★ 状态机转换：进入ERROR状态
      if (!loadingTimedOut) {
        setError((err as Error).message);
        setLoading(false);
        onError?.(err as Error);
      }
      // ★ 对于PLY文件，向上传播错误以便 loadSplatWithFallback 降级到标准PLY
      if (modelUrl.endsWith('.ply')) throw err;
    }
  }, [modelUrl, modelFormat, isStreaming, autoCenter, margin, smartFitCameraToObject, customCameraConfig, applyModelTransform, effectiveModelTransform, onLoadComplete, onError, effectiveDecorations]);

  /**
   * 加载GLB模型 - 完全对齐V2第1009-1113行
   */
  const loadGLBModel = useCallback(async () => {
    if (!sceneRef.current || !rendererRef.current) return;

    // ★ 先查局部缓存（GLB/OBJ/STL模型）
    const cachedModel = modelCacheRef.current.get(modelUrl);
    if (cachedModel && !(isGaussianObject(cachedModel))) {
      console.log('📦 命中局部缓存，复用GLB模型:', modelUrl);
      const derivedModel = deriveModelFromCache(cachedModel);
      modelRef.current = derivedModel;
      sceneRef.current.add(derivedModel);
      applyModelTransform(derivedModel, effectiveModelTransform);

      setLoadingStage('processing');
      if (autoCenter && cameraRef.current && canvasRef.current && !customCameraConfig) {
        smartFitCameraToObject(derivedModel, cameraRef.current, canvasRef.current, {
          margin, trimThreshold: 0.05, preferAxis: 'auto', autoCenter: true
        });
      } else if (customCameraConfig) {
        console.log('⏭️ 跳过智能居中：存在自定义相机配置');
      }
      setLoadingStage('rendering');
      if (controlsRef.current) controlsRef.current.enabled = true;
      if (effectiveDecorations?.labels?.enabled && effectiveDecorations.labels.products?.length) {
        decorationRef.current?.showLabels();
      }
      setProgress(100);
      setIsFadingOut(true);
      setTimeout(() => {
        setLoading(false);
        setModelLoaded(true);
        setIsFadingOut(false);
        setStateMachine(prev => ({ ...prev, state: 'LOADED' }));
        onLoadComplete?.();
      }, 500);
      return;
    }

    try {
      setError(null);
      setLoading(true);
      setModelLoaded(false);
      setProgress(50);
      setLoadingStage('loading');  // 阶段1: 加载中
      
      // 关键修复：加载开始时立即禁用控制器，防止相机位置被修改
      if (controlsRef.current) {
        controlsRef.current.enabled = false;
        console.log('🔒 加载开始：禁用控制器');
      }

      // 使用 ModelLoader 加载 GLB 模型（带重试）
      const loadResult = await withRetry(() => ModelLoader.load(modelUrl, (progress) => {
        setProgress(Math.round(progress.progress));
      }, modelFormat as any));
      const model = loadResult.model;
      modelRef.current = model;
      sceneRef.current?.add(model);
      applyModelTransform(model, effectiveModelTransform);
      // ★ 加入局部缓存（下次切换回此模型直接复用）
      modelCacheRef.current.set(modelUrl, model);

      setLoadingStage('processing');  // 阶段2: 处理中

      // ★ 关键修复：如果有自定义相机配置，跳过智能居中
      if (autoCenter && cameraRef.current && canvasRef.current && !customCameraConfig) {
        smartFitCameraToObject(model, cameraRef.current, canvasRef.current, {
          margin: margin,
          trimThreshold: 0.05,
          preferAxis: 'auto',
          autoCenter: true
        });
      } else if (customCameraConfig) {
        console.log('⏭️ 跳过智能居中：存在自定义相机配置');
      }

      setLoadingStage('rendering');  // 阶段3: 渲染中

      // 关键优化：模型加载完成后启用控制器交互
      if (controlsRef.current) {
        controlsRef.current.enabled = true;
        console.log('🎯 控制器已启用');
      }

      // ✅ 对齐V2：模型加载完成后显示产品标签
      if (effectiveDecorations?.labels?.enabled && effectiveDecorations.labels.products && effectiveDecorations.labels.products.length > 0) {
        decorationRef.current?.showLabels();
        console.log('🏷️ 产品标签已显示');
      }

      setProgress(100);
      setIsFadingOut(true);
      setTimeout(() => {
        setLoading(false);
        setModelLoaded(true);
        setIsFadingOut(false);
        setStateMachine(prev => ({ ...prev, state: 'LOADED' }));
        onLoadComplete?.();
      }, 500);
    } catch (err) {
      console.error('❌ GLB model load error:', err);
      setStateMachine(prev => ({ ...prev, state: 'ERROR' }));  // ★ 状态机转换：进入ERROR状态
      setError((err as Error).message);
      setLoading(false);
      onError?.(err as Error);
    }
  }, [modelUrl, modelFormat, autoCenter, margin, smartFitCameraToObject, customCameraConfig, applyModelTransform, effectiveModelTransform, onLoadComplete, onError, effectiveDecorations]);

  /**
   * 加载PLY模型（完全对齐V2第1116-1320行）
   * 支持网格和点云两种类型，自动检测
   */
  const loadPLYModel = useCallback(async () => {
    if (!sceneRef.current || !rendererRef.current || !cameraRef.current) return;

    const canvas = canvasRef.current;
    if (!canvas) return;

    // ★ 先查局部缓存
    const cachedModel = modelCacheRef.current.get(modelUrl);
    if (cachedModel && !(isGaussianObject(cachedModel))) {
      console.log('📦 命中局部缓存，复用PLY模型:', modelUrl);
      const derivedModel = deriveModelFromCache(cachedModel);
      modelRef.current = derivedModel;
      sceneRef.current.add(derivedModel);
      applyModelTransform(derivedModel, effectiveModelTransform);

      if (autoCenter && cameraRef.current && canvasRef.current && !customCameraConfig) {
        smartFitCameraToObject(derivedModel, cameraRef.current, canvasRef.current, {
          margin, trimThreshold: 0.05, preferAxis: 'auto', autoCenter: true
        });
      }
      setLoadingStage('rendering');
      if (controlsRef.current) controlsRef.current.enabled = true;
      if (effectiveDecorations?.labels?.enabled && effectiveDecorations.labels.products?.length) {
        decorationRef.current?.showLabels();
      }
      setProgress(100);
      setIsFadingOut(true);
      setTimeout(() => {
        setLoading(false);
        setModelLoaded(true);
        setIsFadingOut(false);
        setStateMachine(prev => ({ ...prev, state: 'LOADED' }));
        onLoadComplete?.();
      }, 500);
      return;
    }

    setStateMachine(prev => ({ ...prev, state: 'LOADING' }));
    setLoading(true);
    setProgress(0);
    setError(null);
    setLoadingStage('loading');
    
    let loadingTimedOut = false;
    let progressReceived = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    
    try {
      // 心跳进度（Vite dev server兼容）
      const heartbeatStart = Date.now();
      heartbeatTimer = setInterval(() => {
        if (loadingTimedOut) return;
        if (progressReceived) return;
        const elapsed = (Date.now() - heartbeatStart) / 1000;
        const simulated = 10 + (1 - Math.exp(-elapsed / 5)) * 65;
        setProgress(Math.min(75, Math.round(simulated)));
      }, 300);

      console.log('📦 加载PLY模型:', modelUrl);
      
      // ✅ 对齐V2：加载模型（加载开始时禁用控制器）
      if (controlsRef.current) {
        controlsRef.current.enabled = false;
      }
      
      // 超时保护：渐进 PLY 骨架管线同样放宽到 90s（25s 会在成功前误杀，见 Splat 分支同款修复）
      const timeoutGuard = setTimeout(() => {
        if (!loadingTimedOut) {
          loadingTimedOut = true;
          console.warn(`⚠️ PLY模型加载超时: ${modelUrl}`);
          setError(t.viewer.loadingTimeout);
          setLoading(false);
          setModelLoaded(false);
        }
      }, 90000);   // ★ 渐进 PLY 骨架管线：25s 会在成功前误杀（与 Splat 分支同款修复）

      const loader = new PLYLoader();
      const geometry = await new Promise<THREE.BufferGeometry>((resolve, reject) => {
        loader.load(
          modelUrl,
          (geo) => {
            console.log('✅ PLY模型加载成功');
            resolve(geo);
          },
          (progress) => {
            if (loadingTimedOut) return;
            if (progress.total > 0) {
              progressReceived = true;
              setProgress(Math.round((progress.loaded / progress.total) * 100));
            }
          },
          (error) => reject(error)
        );
      });
      // 先清除心跳，防止超时后泄漏
      if (heartbeatTimer) clearInterval(heartbeatTimer);

      clearTimeout(timeoutGuard);

      if (loadingTimedOut) return;

      setLoadingStage('processing');
      
      const vertexCount = geometry.attributes.position?.count || 0;
      const hasNormals = geometry.hasAttribute('normal');
      const hasColors = geometry.hasAttribute('color');
      
      console.log('📊 PLY几何体:', { vertexCount, hasNormals, hasColors, hasIndex: !!geometry.index });
      
      // ✅ 对齐V2：检测是点云还是网格
      let object3D: THREE.Object3D;
      
      if (!geometry.index && vertexCount > 1000) {
        // 点云
        console.log('🌟 检测到点云数据');
        const material = new THREE.PointsMaterial({
          size: 0.02,
          vertexColors: hasColors,
          color: hasColors ? undefined : 0x888888,
          sizeAttenuation: true,
        });
        object3D = new THREE.Points(geometry, material);
      } else {
        // 网格
        console.log('🔲 检测到网格数据');
        if (!hasNormals) geometry.computeVertexNormals();
        
        const material = hasColors
          ? new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.3, roughness: 0.7, side: THREE.DoubleSide })
          : new THREE.MeshStandardMaterial({ color: 0x888888, metalness: 0.3, roughness: 0.7, side: THREE.DoubleSide });
        
        object3D = new THREE.Mesh(geometry, material);
      }
      
      sceneRef.current.add(object3D);
      modelRef.current = object3D;
      applyModelTransform(object3D, effectiveModelTransform);
      // ★ 加入局部缓存（下次切换回此模型直接复用）
      modelCacheRef.current.set(modelUrl, object3D);

      // ✅ 对齐V2：智能居中
      if (autoCenter && cameraRef.current && canvasRef.current && !customCameraConfig) {
        smartFitCameraToObject(object3D, cameraRef.current, canvasRef.current, {
          margin, trimThreshold: 0.05, preferAxis: 'auto', autoCenter: true
        });
      }
      
      setLoadingStage('rendering');
      
      // 启用控制器
      if (controlsRef.current) controlsRef.current.enabled = true;
      
      // ✅ 对齐V2：产品标签
      if (effectiveDecorations?.labels?.enabled && effectiveDecorations.labels.products && effectiveDecorations.labels.products.length > 0) {
        decorationRef.current?.showLabels();
      }
      
      setProgress(100);
      setIsFadingOut(true);
      setTimeout(() => {
        setLoading(false);
        setModelLoaded(true);
        setIsFadingOut(false);
        setStateMachine(prev => ({ ...prev, state: 'LOADED' }));
        onLoadComplete?.();
      }, 500);
      
    } catch (err) {
      console.error('❌ PLY model load error:', err);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      setStateMachine(prev => ({ ...prev, state: 'ERROR' }));
      if (!loadingTimedOut) {
        setError((err as Error).message);
        setLoading(false);
        onError?.(err as Error);
      }
    }
  }, [modelUrl, modelFormat, autoCenter, margin, smartFitCameraToObject, customCameraConfig, applyModelTransform, effectiveModelTransform, onLoadComplete, onError, effectiveDecorations]);

  /**
   * ★ 加载PLY模型：先尝试高斯SplatMesh，失败后自动降级为标准PLY点云
   */
  const loadSplatWithFallback = useCallback(async () => {
    if (!sparkRef.current) return;
    // 先尝试高斯SplatMesh加载
    try {
      console.log('🌟 尝试以高斯SplatMesh加载PLY文件');
      await loadSplatModel();
      return;
    } catch (_splatErr) {
      console.warn('⚠️ 高斯SplatMesh加载失败，降级为标准PLY加载:', _splatErr);
    }
    // 降级：标准PLY加载
    console.log('⬇️ 降级为标准PLY网格/点云加载');
    // 重置错误状态后尝试标准PLY
    setStateMachine(prev => ({ ...prev, state: 'LOADING' }));
    setError(null);
    setLoading(true);
    await loadPLYModel();
  }, [loadSplatModel, loadPLYModel]);

  /**
   * 从URL检测模型格式（降级方案）
   *
   * ★ 扩展名提取必须剥离 query/hash，否则 `/a.sog?t=1712` 会落在默认分支被当成 spz。
   */
  const detectFormat = useCallback((url: string): string => {
    const clean = url.split(/[?#]/, 1)[0];
    const file = clean.slice(clean.lastIndexOf('/') + 1);
    const ext = file.includes('.') ? file.split('.').pop()!.toLowerCase() : '';

    switch (ext) {
      case 'spz':
      case 'splat':
      case 'sog':
      case 'rad':
      case 'ksplat':
      case 'ply':
      case 'glb':
      case 'gltf':
      case 'stl':
      case 'obj':
        return ext;
      default:
        return 'spz';
    }
  }, []);

  /**
   * 加载模型（根据URL后缀判断类型）- 完全对齐V2第1323-1343行
   */
  const loadModel = useCallback(() => {
    // ★ 守卫：modelUrl 为空时直接跳过，避免 detextFormat 收到 undefined 崩溃
    if (!modelUrl) {
      console.warn('⚠️ [Base3DViewer] modelUrl 为空，跳过模型加载');
      setStateMachine({ state: 'ERROR', currentModelUrl: '' });
      setError(t.viewer.urlEmpty);
      setLoading(false);
      setModelLoaded(false);
      onError?.(new Error('modelUrl is empty or undefined'));
      return;
    }

    // ★ 中止上一轮在途加载，为本轮发新控制器（下游 loadSplatModel/loadGLBModel 读 ref 取 signal）
    loadAbortRef.current?.abort();
    loadAbortRef.current = new AbortController();

    // ★ [数据驱动] 流式模型判断逻辑
    //   优先级：
    //   1. isStreaming=true（前端从 stream_url 数据字段明确传入）→ 走流式 PCSOGS
    //   2. URL 含 /meta.json（降级匹配老代码场景）→ 走流式
    //   3. 否则 → 根据 modelFormat/sourceFile 走正常加载
    const isStreamByUrl = modelUrl.includes('/meta.json') || modelUrl.match(/\.json(?:\?.*)?$/i);
    if (isStreaming || isStreamByUrl) {
      console.log(`🌊 [loadModel] 流式模式: isStreaming=${isStreaming}, isStreamByUrl=${isStreamByUrl}`);
      loadSplatModel();
      return;
    }

    const fmt = (modelFormat || '').toLowerCase().replace(/^\./, '').trim() || detectFormat(modelUrl);

    if (fmt === 'ply') {
      // ★ 修复：先尝试SplatMesh，失败自动降级标准PLY
      loadSplatWithFallback();
    } else if (isSplatFormat(fmt)) {
      // ★ 高斯族统一入口：spz / splat / sog / rad / ksplat（含 streaming 标记）
      //   注意 .sog 走这里 —— 它是 Spark 原生支持的 PCSOGSZIP，不再是"必须 iframe"的例外
      loadSplatModel();
    } else {
      // GLB/GLTF/STL/OBJ等使用Three.js场景加载
      loadGLBModel();
    }
  }, [modelUrl, modelFormat, isStreaming, loadSplatModel, loadSplatWithFallback, loadGLBModel, onError]);

  /**
   * 动画循环（集成SparkRenderer渲染）
   */
  const animate = useCallback(() => {
    try {
      const { camera, renderer, controls, spark } = {
        camera: cameraRef.current,
        renderer: rendererRef.current,
        controls: controlsRef.current,
        spark: sparkRef.current,
      };

      // ★ 未就绪：继续请求下一帧等待初始化
      if (!camera || !renderer || !sceneRef.current) {
        frameIdRef.current = requestAnimationFrame(animate);
        return;
      }

      // ★ 关键修复：更新 Tween 动画（整合到主循环，替代 applyCameraConfig 中的独立循环）
      TWEEN.update();

      // ★ 诊断：环绕未运行警告只提示一次（之前每 60 帧刷屏，造成"一直加载/有问题"的错觉）
      frameCountRef.current++;
      const isOrbitRunning = orbitControllerRef.current?.isActive ?? false;
      if (frameCountRef.current === 60 && !isOrbitRunning && orbitControllerRef.current && !orbitWarnedRef.current) {
        orbitWarnedRef.current = true;
        console.warn('[animate] ⚠️ OrbitController 存在但不在运行状态（静态卡片 autoRotate=false 属正常，仅提示一次）');
      }

      // ★ [fix] 环绕卡死检测与自动恢复：检查相机位置是否变化
      if (isOrbitRunning && camera) {
        const posKey = `${camera.position.x.toFixed(2)},${camera.position.y.toFixed(2)},${camera.position.z.toFixed(2)}`;
        if (posKey === lastOrbitCamPosRef.current) {
          orbitStallFrameCountRef.current++;
          if (orbitStallFrameCountRef.current >= 150) {  // ~2.5秒 @60fps
            console.warn('[animate] ⚠️ 环绕相机位置未变化超过150帧，尝试强制恢复...');
            const ctrl = orbitControllerRef.current;
            if (ctrl && ctrl.isActive) {
              ctrl.restartAnimation?.();
              console.log('[animate] ✅ 环绕已强制恢复');
            }
            orbitStallFrameCountRef.current = 0;
          }
        } else {
          orbitStallFrameCountRef.current = 0;
        }
        lastOrbitCamPosRef.current = posKey;
      } else {
        orbitStallFrameCountRef.current = 0;
        lastOrbitCamPosRef.current = '';
      }

      // ★ 自愈监控：环绕应该运行但未运行，且没有活跃的相机Tween时，自动恢复
      if (frameCountRef.current % 120 === 0) {
        if (!isOrbitRunning && orbitControllerRef.current && prevOrbitEnabledRef.current && !currentTweenRef.current) {
          console.warn(`[animate] 🚨 自愈监控: 环绕应运行但停止，尝试自动恢复 (帧#${frameCountRef.current})`);
          orbitControllerRef.current.start(orbitDurationRef.current);
          console.log('[animate] ✅ 自愈恢复完成');
        }
      }

      // ★ 使用 ref 获取实时环绕状态，避免闭包过期
      // （animate 的 useCallback 依赖为 []，闭包中 orbitEnabled 始终为初始值）

      // 更新控制器：根据当前相机模式切换 OrbitControls / FlyControls
      const currentMode = cameraModeRef.current;
      if (currentMode === 'fly') {
        // 飞行模式：使用引擎自带 FlyControls
        // ★ 2026-10-28 量纲修复（three r180 API 变更）：FlyControls.update(delta) 的入参是
        //   **本帧时长（秒）**（r180 源码 `moveMult = delta * movementSpeed`）。旧写法传
        //   performance.now() 是 r15x 之前「update(time) 内部自算差值」时代的用法；升级后差值
        //   没了、数值却仍是「自导航起点的毫秒」⇒ 单帧位移被放大上万倍。运行时取证：相机一帧
        //   被 translateZ 推 -30483 单位（栈见 tests/_fly_writer_probe.mjs），即「一进飞行按 W
        //   就冲到边界/黑屏」= 用户反馈的「完全不是官方效果」。首帧 prev 未播种 ⇒ 位移 0。
        const fc = flyControlsRef.current;
        if (fc) {
          const nowMs = performance.now();
          const prev = flyFramePrevMsRef.current || nowMs;
          flyFramePrevMsRef.current = nowMs;
          fc.update(Math.min(0.1, Math.max(0, (nowMs - prev) / 1000)));
        }
      } else if (controls && !isOrbitRunning) {
        // 轨道模式：使用 OrbitControls（★ 环绕进行中跳过，避免干扰）
        controls.update();
      }

      // ★ 环绕范围约束（2026-11-09）：每帧兜底 —— 轨道 / 自动环绕 / 飞行 / 补间，任何驱动
      //   都不许把镜头带出圈。旧编辑器只有 min/maxDistance（只约束"离目标多远"），
      //   平移/环绕仍可穿出房间 ⇒ 室外那团点云轮廓就露出来了（用户实测痛点）。
      {
        const ob = orbitBoundsRef.current;
        const camNow = cameraRef.current;
        const ctlNow = controlsRef.current;
        if (ob && (ob.radius > 0 || (ob.ring && ob.ring.length >= 3)) && camNow && ctlNow) {
          let moved = false;
          const clampXZ = (v: THREE.Vector3) => {
            const c = clampXZToBound(v.x, v.z, ob);
            if (c.moved) { v.x = c.x; v.z = c.z; moved = true; }
          };
          clampXZ(ctlNow.target);
          clampXZ(camNow.position);
          // ★ 高度限制（地板~天花）：只钳相机，不钳注视点 Y（允许抬头看天花/展陈）
          const minY = (ob.floorY ?? -Infinity) + 0.4;
          const maxY = ob.maxY ?? Infinity;
          if (camNow.position.y < minY) { camNow.position.y = minY; moved = true; }
          if (camNow.position.y > maxY) { camNow.position.y = maxY; moved = true; }
          if (moved) camNow.lookAt(ctlNow.target);
        }
      }

      // ★ 渲染锁看门狗（2026-10-29 全模式化）：spark.update() 的 promise 有不回来的路径
      //   （排序 worker 竞态 / 上下文丢失）。锁一旦不回，本循环每帧都判「要画但被锁挡」，
      //   画面从此彻底冻结——运行时取证：一次 Gizmo 拖拽解冻后的那次补排序挂住，
      //   紧接着的 72 个 tick 全部 reason=locked、出画 0 次，编辑器变成死屏。
      //   原保护只在「环绕运行中」生效，编辑器/飞行完全没有 ⇒ 改为无条件计时 + 超时强制放锁，
      //   并用世代号让迟到回调不得释放"别人持有的锁"。
      if (renderingLockRef.current) {
        const nowLock = performance.now();
        if (!renderingLockTimerRef.current) {
          renderingLockTimerRef.current = nowLock;
        } else if (nowLock - renderingLockTimerRef.current > 800) {
          console.warn('⚠️ 渲染锁超时(800ms)，强制释放（spark.update 未回调）');
          renderingLockRef.current = false;
          renderingLockTimerRef.current = 0;
          lockSeqRef.current += 1;   // 作废那一次还在飞的回调
          const stW = (window as any).__scRenderStat;
          if (stW) stW.lockStuck = (stW.lockStuck || 0) + 1;
        }
      } else {
        renderingLockTimerRef.current = 0;
      }

      // ★ 屏幕空间深度边缘（视角无关轮廓）：与列高判定取并集，舱内自带节流
      //   ——航拍/俯视机位也能勾出建筑体块，剪影期就能读出结构
      skeletonRef.current?.refreshDepthEdges?.(camera);

      // ★ 按需渲染判定（仅 perfProfile='editor'）：
      //   编辑器里用户大部分时间在填右侧面板/看列表，画面静止却仍每帧渲染 800 万高斯
      //   ⇒ 整页被拖到 ~12fps，输入框、下拉、拖拽面板都跟着顿。
      //   判定顺序：① 非 editor 档恒渲染（默认行为零变化）② 加载中/环绕/Tween/飞行中
      //   持续渲染 ③ 显式 requestRender ④ 相机位姿变化 ⑤ 兜底 1s 一次（防任何漏置脏死锁）。
      let needRender = true;
      let reason = 'always';
      // 「先动画面、后补次序」窗口（仅 editor 档会置真）：见下方 stalePaint 赋值处
      let stalePaint = false;
      // 本帧走「直接提交」通道（不等 spark.update 回调）：手势期 或 排序正在飞
      let directSubmit = false;
      // 相机这一帧是否还在真的挪（非 editor 档恒为 false ⇒ 循环自停行为零变化）
      let camMoved = false;
      if (perfProfileRef.current === 'editor') {
        // ★ 2026-10-29 零分配化：旧写法每帧拼一个 `${x.toFixed(3)},...${q.w.toFixed(4)}` 字符串
        //   （7 次 toFixed + 1 次拼接 = 每帧 ~8 个临时对象，rAF 60Hz 下持续喂 GC，编辑器里
        //   CDP 采样的 (garbage collector) 分片就是这么来的）。位姿比较不需要字符串，
        //   按原子段数值比即可；阈值沿用原量化精度（位置 1e-3 米 / 四元数 1e-4）。
        const cp = camera.position;
        const cq = camera.quaternion;
        const lastPose = lastCamPoseRef.current;
        camMoved = !lastPose
          || Math.abs(cp.x - lastPose[0]) > 1e-3 || Math.abs(cp.y - lastPose[1]) > 1e-3 || Math.abs(cp.z - lastPose[2]) > 1e-3
          || Math.abs(cq.x - lastPose[3]) > 1e-4 || Math.abs(cq.y - lastPose[4]) > 1e-4
          || Math.abs(cq.z - lastPose[5]) > 1e-4 || Math.abs(cq.w - lastPose[6]) > 1e-4;
        // ★ 2026-10-29 时钟统一（真机取证判定的死代码）：此处原用 Date.now()，而
        //   interactionUntilRef 写入的是 performance.now() + 260（见交互唤醒监听）。
        //   两个时钟差了「epoch vs 页面运行时长」≈1.7e12 ⇒ `nowMs < interactionUntil`
        //   恒为假，松手后的 260ms 交互窗从未生效：排序节流在松手那一刻就从 240ms
        //   掉回 120ms，尾窗反而多排一倍。tests/_gesture_sort_ab.mjs 的尾窗读数
        //   （C 臂 120ms：presentedHz 8.1 / 最长空窗 194~214ms，A 臂 240ms：14.8 / 26ms）
        //   正是这个形状。performance.now() 与本文件其余计时（渲染锁、markInteraction）同源。
        const nowMs = performance.now();
        // ★ 拖拽/滚轮后的短窗口 + 指针按下期间：把 800 万高斯的 GPU 排序从 120ms
        //   放宽到 240ms，先保“手跟得上”；松手 260ms 后自动回到 120ms 精度档。
        const interacting = pointerDownRef.current || nowMs < interactionUntilRef.current;
        // ★ 冻结档（Gizmo 位移中）：几乎不再触发排序（松手 setSortFrozen(false) 立刻恢复），
        //   让每一帧都只画不排 ⇒ 位移手势拿到 60Hz 出画。
        const frozen = sortFrozenRef.current;
        // ★★ 2026-10-29 「排队等排序」是环绕/位移最后剩下的那截顿挫：8M 高斯一次排序
        //   ≈188ms，出画必须等 spark.update() 回调 ⇒ 排序节流期间每隔 1~2 帧就白丢一帧。
        //   运行时取证：Gizmo 拖 locked 12~16/57 帧、环绕 12~25Hz。手势期改为直接提交
        //   已有缓冲（排序仍按 240ms 在后台跑，只是不再挡画面）：次序最多旧一个节流周期，
        //   换镜头/物体满帧跟手。松手后 stalePaint=false ⇒ 回到「排序完再画」精确档。
        //   指针按住即算（覆盖环绕拖、Gizmo 拖、Alt 本体拖三条路径）。
        // ★ 2026-10-29 窗口延到「松手后 260ms」：OrbitControls 阻尼在松手后仍要滑十几帧，
        //   而这一段的出画原本要走「等 spark.update() 回调」的精确档（floor 33ms + 锁），
        //   真机实测尾窗只剩 6~15Hz、最长空窗 194ms（= 用户说的「一停手画面就卡一下」）。
        //   与手势期同档处理：先出画，滑停后下一次仍走精确排序补画。
        stalePaint = frozen || interacting;
        if (spark) {
          // DEV 覆盖：仅供 A/B 取证（tests/_orbit_sort_look.mjs 用它量化「手势期完全不排序」
          // 的画面代价）。生产路径恒为 undefined ⇒ 行为与改动前完全一致。
          const devForced = import.meta.env.DEV
            ? (window as unknown as { __scForceSortMs?: number }).__scForceSortMs
            : undefined;
          spark.minSortIntervalMs = devForced ?? (frozen ? 600_000 : (interacting ? 240 : 120));
        }
        // 编辑器内限制到约 30fps 提交，避免控制器更新/React 状态和 Spark 异步排序互相挤压。
        // ★ 但「画面每帧都在变」的手势不吃这个 30fps 上限：位移/环绕拖拽/飞行 ⇒ 放到 12ms。
        //   注意别写 16：60Hz 屏 rAF 实测间隔 15.8ms，`>=16` 会稳定漏掉一半帧
        //   （出画恰好卡在 34~38Hz 就是这么来的）；12 在 60Hz 全放行，在 120Hz 仍收敛到 60。
        // ★ 唯一退让：排序在飞（锁被占）时回到 33ms。取证依据是画质 A/B
        //   （tests/_orbit_sort_look.mjs）：环绕期全速出画会把 GPU 队列堆到 1.5s 空洞
        //   ——排序收尾的 getBufferSubData 是同步等 GPU 的，队列越深等得越久。
        //   一次排序最多 240ms，按 30Hz 陪跑 = 队列里最多压 7 帧，够它追上。
        const paintFloorMs = (stalePaint || currentMode === 'fly')
          ? (renderingLockRef.current ? 33 : 12)
          : 33;
        const frameDue = nowMs - lastRenderAtRef.current >= paintFloorMs;
        const continuous =
          hasAnimatedContentRef.current ||
          loadingRef.current ||
          isOrbitRunning ||
          currentMode === 'fly' ||
          // ★ 外部逐帧改对象的动效（实例自转等，见 setContinuousRender）必须参与判定：
          //   此前它只保住了「主循环不自停」，却进不了渲染门 ⇒ 动效每帧在跑、画面按相机变化
          //   与 1s 兜底才刷新，用户看到的就是"自转不生效/一跳一跳"。
          frozen ||
          // ★ 2026-10-29 手势期欠的精确补画：相机一停就要走一次「排序完再画」收尾。
          //   不进这一项，收尾帧永远等不到 needRender（相机不动⇒camMoved 假），
          //   循环便停在过期次序那一帧上。
          pendingPrecisePaintRef.current ||
          continuousRenderKeysRef.current.size > 0;
        needRender =
          forceRenderRef.current ||
          (continuous && frameDue) ||
          (camMoved && frameDue) ||
          nowMs - lastRenderAtRef.current > 1000;
        reason = forceRenderRef.current ? 'force'
          : hasAnimatedContentRef.current ? 'anim'
          : loadingRef.current ? 'loading'
          : isOrbitRunning ? 'orbit'
          : currentMode === 'fly' ? 'fly'
          : frozen ? 'drag'
          : camMoved ? 'cammove'
          : nowMs - lastRenderAtRef.current > 1000 ? 'fallback1s'
          // ★ 2026-10-29：持续渲染事件键（视频屏真在出画 / 实例自转）单列一档。放在链尾，
          //   不抢 force/orbit/fly/drag/cammove 这些更具体的归因——否则探针日志里凡是开动画
          //   的会话一律显示 'anim'，「谁让这一帧画的」就再也读不出来了。
          : continuousRenderKeysRef.current.size > 0 ? 'anim' : 'skip';
        // ★★ 2026-10-29 拖拽 ~7Hz 跳变的根修：脏标记必须「画成了才销账」。
        //   原写法在判定成立的这一刻就清 forceRender / 更新 lastCamKey·lastRenderAt，
        //   可下面真正出画还要过 `!renderingLockRef.current` 这道闸——上一帧的
        //   spark.update() 没回来时这一帧直接不画。于是「判定说要画 + 实际没画 + 账已销」，
        //   被丢的帧把这次渲染请求吃掉了：拖商品时只有下一个 pointermove 重新置脏才会画，
        //   画面按输入事件数(≈13) 而非帧数(≈65) 前进 ⇒ 物体一顿一顿。
        // ★★ 2026-10-29 二次收敛：「不清账、下一帧再要」只解决了一半——下一帧多半还压在
        //   同一次排序上（8M 高斯一次排序 ≈190ms，33ms 档要连等 5~6 帧），被挡的那几帧
        //   仍是实打实的空窗。真机 A/B（tests/_gesture_sort_ab.mjs）：松手尾最长空窗 221ms、
        //   手势期出画 10.9Hz，而把「挡」换成「照画」的对照组是 23.8ms / 12.8Hz。
        //   现排序在飞时不再整帧作废，改走与手势期同一条直接提交通道（见下方 directSubmit）：
        //   安全性论证与手势期一致 —— Spark 是 Worker 排完才回主线程上传次序，主线程不可能
        //   把绘制插进上传中间，最坏只是多提交一帧旧次序；而作废一帧是实打实的画面冻结。
        //   实测（tests/_gate_block_ab.mjs 同构建交错对照）：这一条在本场景负载里两臂读数全等
        //   （locked 0/0）——「相机仍在挪 + 精确排序在飞 + 非交互窗」这个交集几乎不出现，
        //   所以它是**语义正确**的收敛，不是可量化的提速；真正的提速在排序单次成本（见 #21）。
        directSubmit = stalePaint
          || (!!spark && !sparkFailedRef.current && !!modelRef.current && renderingLockRef.current);
        if (needRender) {
          // ★ 模型首帧（编辑器海报撤场条件）：空场景的兜底帧不算
          if (modelRef.current && !hasModelFrameRef.current) {
            hasModelFrameRef.current = true;
            setHasModelFrame(true);
          }
          forceRenderRef.current = false;
          // ★ 「欠一次、补一次」：stale 出画挂上欠账，非 stale 出画即销账。
          pendingPrecisePaintRef.current = stalePaint && !!spark && !sparkFailedRef.current;
          // 复用同一块缓冲（只在首次分配）——「这一帧真的画了」才记为新基准
          let pose = lastCamPoseRef.current;
          if (!pose) pose = lastCamPoseRef.current = new Float64Array(7);
          pose[0] = cp.x; pose[1] = cp.y; pose[2] = cp.z;
          pose[3] = cq.x; pose[4] = cq.y; pose[5] = cq.z; pose[6] = cq.w;
          lastRenderAtRef.current = nowMs;
        }
        // ★ 诊断：按需渲染是否真的跳过了帧（tests/_pw/23 用）
        const st = (window as any).__scRenderStat;
        if (st) {
          st.total++;
          if (!needRender) st.skipped++;
          if (reason === 'locked') st.locked = (st.locked || 0) + 1;
          st.reasons[reason] = (st.reasons[reason] || 0) + 1;
          st.sortInterval = spark?.minSortIntervalMs ?? null;
          const tw = currentTweenRef.current as any;
          st.tween = tw ? { playing: !!tw.isPlaying, complete: !!tw.isComplete, dur: tw._duration ?? null, t: Math.round(tw._time ?? -1) } : null;
        }
      }

      // 使用SparkRenderer渲染SplatMesh，降级到普通Three.js渲染GLB
      // ★★ 手势期「直接出画」通道（stalePaint，见渲染门）：不排队等 spark.update() 的回调。
      //   为什么安全——Spark 排序是「Worker 排完 → 主线程 texSubImage2D 上传」，主线程不可能
      //   把绘制插进上传中间，最坏只是多提交一帧旧次序；而排队吞掉的帧是实打实的画面冻结
      //   （取证：Gizmo 拖 locked 12~16/57 帧 ⇒ 34~38Hz，环绕 locked 6~9 ⇒ 12~25Hz）。
      const gestureScene = sceneRef.current;
      if (needRender && directSubmit && spark && !sparkFailedRef.current && modelRef.current && gestureScene) {
        const startedAt = performance.now();
        const composer = composerRef.current;
        if (composer) composer.render();
        else spark.render(gestureScene, camera);
        const stF = (window as any).__scRenderStat;
        if (stF) {
          const t = performance.now();
          stF.paints = (stF.paints || 0) + 1;
          stF.sortMs = Math.round(t - startedAt);
          if (stF.lastPaint) {
            const g = Math.round(t - stF.lastPaint);
            stF.paintGaps = (stF.paintGaps || []).slice(-599);
            stF.paintGaps.push(g);
            if (g > (stF.maxPaintGap || 0)) stF.maxPaintGap = g;
          }
          stF.lastPaint = t;
        }
      } else if (needRender && spark && !sparkFailedRef.current && modelRef.current && !renderingLockRef.current) {
        renderingLockRef.current = true;
        renderingLockTimerRef.current = performance.now();
        const lockSeq = ++lockSeqRef.current;
        const currentScene = sceneRef.current;  // ✅ 保存引用，防止异步回调时变成null
        const sortStartedAt = performance.now();
        if (currentScene) {
          spark.update({ scene: currentScene, camera })
            .then(() => {
              sparkFailStreakRef.current = 0; // 成功即清零连续失败计数
              if (sceneRef.current) {  // ✅ 再次检查
                const composer = composerRef.current;
                if (composer) composer.render();
                else spark.render(sceneRef.current, camera);
              }
              if (lockSeq === lockSeqRef.current) {
                renderingLockRef.current = false;
                renderingLockTimerRef.current = 0;
              }
              // ★ 诊断：真实「出画」节拍（不是 rAF  tick 数）。拖拽丝滑的唯一硬指标 =
              //   两次画面更新的最大间隔；sortMs = 这一帧从请求到画完的耗时（含 GPU 排序读回）。
              const stP = (window as any).__scRenderStat;
              if (stP) {
                const t = performance.now();
                stP.paints = (stP.paints || 0) + 1;
                stP.sortMs = Math.round(t - sortStartedAt);
                if (stP.lastPaint) {
                  const g = Math.round(t - stP.lastPaint);
                  stP.paintGaps = (stP.paintGaps || []).slice(-599);
                  stP.paintGaps.push(g);
                  if (g > (stP.maxPaintGap || 0)) stP.maxPaintGap = g;
                }
                stP.lastPaint = t;
              }
            })
            .catch((sparkErr: unknown) => {
              if (lockSeq === lockSeqRef.current) {
                renderingLockRef.current = false;
                renderingLockTimerRef.current = 0;
              }
              sparkFailStreakRef.current += 1;
              const msg = sparkErr instanceof Error ? sparkErr.message : String(sparkErr);
              const MAX_SPARK_FAIL_STREAK = 5;
              if (sparkFailStreakRef.current >= MAX_SPARK_FAIL_STREAK) {
                // 连续多帧都失败 ⇒ 真挂了：永久降级（等新模型加载时 2634 行重置）
                sparkFailedRef.current = true;
                // 从场景中移除 Spark 网格，阻止 Three.js 回退渲染时触发 onBeforeRender
                if (sceneRef.current && spark) {
                  sceneRef.current.remove(spark);
                }
                console.error('❌ SparkRenderer连续渲染失败，已永久降级到Three.js。最后一次错误:', sparkErr);
              } else {
                // 瞬时失败：下一帧重试，不移除 Spark（移除会让 splat 整屏消失）
                console.warn(`⚠️ spark.update() 瞬时失败(${sparkFailStreakRef.current}/${MAX_SPARK_FAIL_STREAK})，下帧重试:`, msg);
              }
            });
        } else {
          renderingLockRef.current = false;
        }
        sparkReadyRef.current = true;
      } else if (needRender && sceneRef.current && camera && renderer) {
        // 降级到普通Three.js渲染（GLB模型）
        const composer = composerRef.current;
        if (composer) composer.render();
        else renderer.render(sceneRef.current, camera);
      }

      // FPS计数（对齐V2：使用精确的elapsed时间）
      fpsCounterRef.current.count++;
      const fpsNow = performance.now();
      const elapsed = fpsNow - fpsCounterRef.current.lastTime;
      if (elapsed >= 1000) {
        setFps(Math.round((fpsCounterRef.current.count * 1000) / elapsed));
        fpsCounterRef.current.count = 0;
        fpsCounterRef.current.lastTime = fpsNow;
      }

      // ★ 智能暂停：模型已加载、无环绕、无 Tween、非飞行模式、非拖拽时暂停动画循环
      //   之前 requestAnimationFrame 无条件递归 → 每张卡片(含滚出视口的)永远在跑，
      //   浪费 GPU/CPU 且看起来"一直在加载"。现在空闲即暂停，交互时由 wake 恢复。
      const hasTween = !!currentTweenRef.current;
      const isFlying = cameraModeRef.current === 'fly';
      // ★ 2026-09-24：外部有持续渲染请求（实例自转等）时不得自停，否则外部改动不会被画出来
      const hasContinuousRender = continuousRenderKeysRef.current.size > 0;
      // ★ 2026-10-29 手势期的「欠账补画」必须是保命项，否则循环当场停摆：OrbitControls 阻尼
      //   在 pointerup 之后仍要滑十几帧，这一段只有循环还在跑才画得出来；滑停后还要再走
      //   一次「排序完再画」收尾（见 pendingPrecisePaintRef）。此前这条靠 currentTweenRef
      //   泄漏（hasTween 恒真）意外兜住 —— 泄漏修掉后真机实测尾窗 0.4Hz、最长空窗 1.2~2.3s，
      //   且停在过期次序那一帧（PAIR 像素差 13.7→32.4）。非 editor 档恒为假 ⇒ 行为零变化。
      const owesPreciseRepaint = pendingPrecisePaintRef.current;
      // 相机这一帧仍在真的挪（阻尼未滑停）⇒ 还不能睡：controls.update 就在本循环里，
      // 循环一停相机连同画面一起定死在半路（editor 档外 camMoved 恒为假）。
      const needsNext = !modelRef.current || isOrbitRunning || hasTween || isFlying
        || pointerDownRef.current || hasContinuousRender || owesPreciseRepaint || camMoved;
      if (needsNext) {
        frameIdRef.current = requestAnimationFrame(animate);
      } else {
        frameIdRef.current = 0; // 暂停，等待 wakeAnimationLoop 唤醒
      }
    } catch (err) {
      console.error('[animate] 动画循环未知异常:', err);
      // 异常时保持循环，避免卡死
      frameIdRef.current = requestAnimationFrame(animate);
    }
  }, []);

  // ★ 唤醒动画循环：frameIdRef=0 表示已暂停，恢复调度
  const wakeAnimationLoop = useCallback(() => {
    if (!frameIdRef.current) {
      frameIdRef.current = requestAnimationFrame(animate);
    }
  }, [animate]);

  /**
   * 处理窗口大小变化
   */
  const handleResize = useCallback(() => {
    if (!cameraRef.current || !rendererRef.current || !canvasRef.current) return;

    const width = canvasRef.current.clientWidth;
    const height = canvasRef.current.clientHeight;

    {
      const cam = cameraRef.current as unknown as THREE.Camera & { isOrthographicCamera?: boolean; aspect?: number; top?: number; bottom?: number; left?: number; right?: number };
      if (cam.isOrthographicCamera) {
        // ★ 正交：改 aspect 无效，必须重算 left/right（保持上下可视高度不变）
        const aspect = width / Math.max(1, height);
        const h = (cam.top ?? 1) - (cam.bottom ?? -1);
        const w = h * aspect;
        cam.left = -w / 2;
        cam.right = w / 2;
      } else {
        cam.aspect = width / height;
      }
      cameraRef.current.updateProjectionMatrix();
    }
    rendererRef.current.setSize(width, height);
    const composer = composerRef.current;
    if (composer) {
      composer.setPixelRatio(rendererRef.current.getPixelRatio());
      composer.setSize(width, height);
      unsharpPassRef.current?.uniforms.resolution.value.set(
        rendererRef.current.domElement.width,
        rendererRef.current.domElement.height,
      );
    }
  }, []);

  // ✅ 窗口 resize 监听 + 组件卸载清理（不调用 initScene/animate，由状态机统一管理）
  useEffect(() => {
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      cancelAnimationFrame(frameIdRef.current);
      
      // 清理资源
      if (modelRef.current) {
        if (modelRef.current instanceof THREE.Mesh || modelRef.current instanceof THREE.Points) {
          try {
            (modelRef.current as THREE.Mesh | THREE.Points).geometry.dispose();
            const mat = (modelRef.current as THREE.Mesh | THREE.Points).material;
            if (Array.isArray(mat)) mat.forEach(m => m.dispose());
            else mat?.dispose();
          } catch (e) { /* ignore */ }
        }
        if (isGaussianObject(modelRef.current)) {
          try {
            (modelRef.current as any).dispose?.();
          } catch (e) {
            console.warn('SplatMesh清理警告:', e);
          }
        } else if (sceneRef.current) {
          sceneRef.current.remove(modelRef.current);
        }
        modelRef.current = null;
      }
      if (sparkRef.current) {
        sparkRef.current = null;
      }
      if (rendererRef.current) {
        rendererRef.current.dispose();
      }
      composerRef.current?.dispose();
      composerRef.current = null;
      unsharpPassRef.current = null;
      if (controlsRef.current) {
        controlsRef.current.dispose();
      }
      if (flyControlsRef.current) {
        (flyControlsRef.current as any).dispose?.();
        flyControlsRef.current = null;
      }
      if (sceneRef.current) {
        sceneRef.current.clear();
      }
      // ★ 骨架点云随查看器销毁（scene.clear 已摘除，这里释放 GPU 资源并阻止未完成的淡化回调）
      skeletonRef.current?.disposeNow();
      skeletonRef.current = null;
      if (decorationRef.current) {
        decorationRef.current.dispose();
        decorationRef.current = null;
      }
      
      console.log('🗑️ Base3DViewer资源已清理');
    };
  }, []);

  // ✅ 新增：监听装饰配置变化，重新应用场景装饰
  useEffect(() => {
    if (decorationRef.current) {
      decorationRef.current.apply(effectiveDecorations || {});
    }
  }, [effectiveDecorations]);

  // ✅ 新增：单独监听背景色变化，直接更新 scene.background（避免重建场景）
  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.background = transparentBackground ? null : new THREE.Color(backgroundColor);
    }
    const r = rendererRef.current;
    if (r) { if (transparentBackground) r.setClearColor(0x000000, 0); else r.setClearAlpha(1); }
    forceRenderRef.current = true;
  }, [backgroundColor, transparentBackground]);

  // ✅ 新增：单独监听自动旋转速度变化
  useEffect(() => {
    if (controlsRef.current) {
      controlsRef.current.autoRotateSpeed = autoRotateSpeed;
    }
  }, [autoRotateSpeed]);

  // ★ [fix] 单独监听自动旋转开关变化（prop 变化时同步到 controls，环绕中不生效由 prop effect 管理）
  useEffect(() => {
    if (controlsRef.current) {
      controlsRef.current.autoRotate = autoRotate;
    }
  }, [autoRotate]);

  // ★ [fix] 运行时模型变换（朝向/坐标系校正）变更后，重新应用到已加载模型
  //   根因：Base3DViewer 原本只在「加载阶段」调用 applyModelTransform；编排器「纠正倒立」通过 prop
  //   改 modelTransform 时，已挂载的 modelRef.current 不会被动更新，导致点击按钮“没反应”。
  //   这里监听 effectiveModelTransform，加载完成后立即重应用变换 + 重新智能居中，让校正所见即所得。
  useEffect(() => {
    if (!modelLoaded || !modelRef.current) return;
    applyModelTransform(modelRef.current, effectiveModelTransform);
    // 朝向变化会改变包围盒朝向 → 重新智能居中，避免模型跑出视野 / 入地
    if (autoCenter && cameraRef.current && canvasRef.current && !customCameraConfig) {
      smartFitCameraToObject(modelRef.current, cameraRef.current, canvasRef.current, {
        margin,
        trimThreshold: 0.05,
        preferAxis: 'auto',
        autoCenter: true,
      });
    }
    wakeAnimationLoop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveModelTransform, modelLoaded]);

  // ✅ 新增：单独监听视野角度变化
  useEffect(() => {
    if (cameraRef.current) {
      cameraRef.current.fov = fov;
      cameraRef.current.updateProjectionMatrix();
    }
  }, [fov]);

  // ✅ ResizeObserver：容器尺寸变化时同步渲染器
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (rendererRef.current && cameraRef.current && width > 0 && height > 0) {
          const aspect = width / height;
          cameraRef.current.aspect = aspect;
          cameraRef.current.updateProjectionMatrix();
          rendererRef.current.setSize(width, height);
        }
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // ✅ 对齐V2：用户交互检测（第1407-1447行）
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let interactionTimeout: ReturnType<typeof setTimeout>;

    const handleInteractionStart = () => {
      isInteractingRef.current = true;
      
      if (controlsRef.current) {
        controlsRef.current.autoRotate = false;
      }
      
      // ✅ 对齐V2：触发用户交互通知
      onInteraction?.();
      
      clearTimeout(interactionTimeout);
    };

    const handleInteractionEnd = () => {
      interactionTimeout = setTimeout(() => {
        isInteractingRef.current = false;
        if (controlsRef.current) {
          // ★ [fix] 环绕运行时不要恢复 autoRotate（由 prop effect 管理）
          if (!orbitControllerRef.current?.isActive) {
            controlsRef.current.autoRotate = autoRotate;
          }
        }
      }, 2000);
    };

    container.addEventListener('mousedown', handleInteractionStart);
    container.addEventListener('touchstart', handleInteractionStart);
    container.addEventListener('wheel', handleInteractionStart);
    container.addEventListener('mouseup', handleInteractionEnd);
    container.addEventListener('touchend', handleInteractionEnd);

    return () => {
      container.removeEventListener('mousedown', handleInteractionStart);
      container.removeEventListener('touchstart', handleInteractionStart);
      container.removeEventListener('wheel', handleInteractionStart);
      container.removeEventListener('mouseup', handleInteractionEnd);
      container.removeEventListener('touchend', handleInteractionEnd);
      clearTimeout(interactionTimeout);
    };
  }, [autoRotate]);

  // 注入标记动画 CSS
  useEffect(() => {
    if (document.getElementById('__gallery_marker_anim')) return;
    const s = document.createElement('style');
    s.id = '__gallery_marker_anim';
    s.textContent = `@keyframes gallery-marker-fade {
      0% { opacity:1; transform:translate(-50%,-50%) scale(0.5); }
      30% { opacity:1; transform:translate(-50%,-50%) scale(1.2); }
      60% { opacity:0.8; transform:translate(-50%,-50%) scale(1); }
      100% { opacity:0; transform:translate(-50%,-50%) scale(0.3); }
    }`;
    document.head.appendChild(s);
  }, []);

  // ★ 点击定位 + 悬浮标记：复刻官方交互
  //   [Orbit 模式] 点击 → 以点击位置为新环绕中心（Tween 平滑过渡 target）
  //   [Fly 模式]   点击 → 相机沿视线方向飞向点击点，到达后以点击点为中心
  //   高斯泼溅（SplatMesh）无三角面，无法用标准 raycaster 检测表面，
  //   改用模型包围球 + 包围盒混合检测，确保任何点击都返回有效 3D 坐标。
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    const clickMarkerRef = { el: null as HTMLDivElement | null };
    let clickTimer: ReturnType<typeof setTimeout> | null = null;

    /** 获取鼠标点击的 3D 坐标（支持 SplatMesh/GLB 两种模型类型） */
    const getClickPoint = (e: MouseEvent): THREE.Vector3 | null => {
      const rect = canvas.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      const camera = cameraRef.current;
      const model = modelRef.current;
      if (!camera || !model) return null;

      raycaster.setFromCamera(mouse, camera);

      // 方案 1：尝试标准 raycaster 检测（对 GLB/Mesh 有效）
      const hits = raycaster.intersectObject(model, true);
      if (hits.length > 0) return hits[0].point.clone();

      // 方案 2：高斯泼溅无三角面，用包围球计算点击点
      const box = new THREE.Box3().setFromObject(model);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const radius = Math.max(size.x, size.y, size.z) / 2;
      if (radius < 0.01) return null;

      const sphere = new THREE.Sphere(center, radius);
      const pt = new THREE.Vector3();
      const hit = raycaster.ray.intersectSphere(sphere, pt);
      if (hit) return pt;

      // 方案 3：包围盒表面（兜底）
      const boxPt = new THREE.Vector3();
      const boxHit = raycaster.ray.intersectBox(box, boxPt);
      if (boxHit) return boxPt;

      return null;
    };

    const removeMarker = () => {
      if (clickMarkerRef.el) {
        clickMarkerRef.el.remove();
        clickMarkerRef.el = null;
      }
    };

    const handleClick = (e: MouseEvent) => {
      // ★ 编辑器场景关闭"点击重焦"（点画布是选中商品，相机不应跟着迁移）
      if (!enableClickFocusRef.current) return;
      const point = getClickPoint(e);
      const controls = controlsRef.current;
      if (!point || !controls) return;

      // ★ 停止当前所有 Tween
      if (currentTweenRef.current) { currentTweenRef.current.stop(); currentTweenRef.current = null; }
      const wasOrbitActive = orbitControllerRef.current?.isActive ?? false;
      if (wasOrbitActive) orbitControllerRef.current?.stop();

      // ★ v2.6 用户反馈"拖动/点击模型时出现蓝色圆点标记影响体验"
      //   保留点击聚焦/相机迁移功能，但不再显示蓝色圆点视觉标记。
      //   showMarker(point);

      const mode = cameraModeRef.current;
      const camera = cameraRef.current;
      if (!camera) return;

      if (mode === 'orbit') {
        // Orbit：平滑迁移环绕中心到点击位置
        const curT = controls.target.clone();
        const dist = curT.distanceTo(point);
        const dur = Math.min(Math.max(dist * 400, 400), 1500);
        const tween = new Tween({ x: curT.x, y: curT.y, z: curT.z })
          .to({ x: point.x, y: point.y, z: point.z }, dur)
          .easing(Easing.Quadratic.InOut)
          .onUpdate(({ x, y, z }) => { controls.target.set(x, y, z); controls.update(); })
          .onComplete(() => {
            if (currentTweenRef.current === tween) currentTweenRef.current = null;   // ★ 同上：完成即置空
            controls.target.copy(point); controls.update(); if (wasOrbitActive) orbitControllerRef.current?.start();
          })
          .start();
        currentTweenRef.current = tween;
        TWEEN.add(tween);
      } else {
        // Fly：相机沿视线飞向点击点
        const cameraPos = camera.position.clone();
        const dir = new THREE.Vector3().subVectors(point, cameraPos).normalize();
        const endDist = Math.max(1.5, point.distanceTo(cameraPos) * 0.15);
        const endPos = point.clone().add(dir.clone().multiplyScalar(-endDist)).add(new THREE.Vector3(0, endDist * 0.5, 0));
        const dist = cameraPos.distanceTo(endPos);
        const dur = Math.min(Math.max(dist * 400, 600), 2500);
        const tween = new Tween({
          px: cameraPos.x, py: cameraPos.y, pz: cameraPos.z,
          tx: controls.target.x, ty: controls.target.y, tz: controls.target.z,
        })
          .to({
            px: endPos.x, py: endPos.y, pz: endPos.z,
            tx: point.x, ty: point.y, tz: point.z,
          }, dur)
          .easing(Easing.Quadratic.InOut)
          .onUpdate(({ px, py, pz, tx, ty, tz }) => {
            camera.position.set(px, py, pz);
            controls.target.set(tx, ty, tz);
            controls.update();
          })
          .onComplete(() => {
            if (currentTweenRef.current === tween) currentTweenRef.current = null;   // ★ 同上：完成即置空
            camera.position.copy(endPos);
            controls.target.copy(point);
            controls.update();
            if (wasOrbitActive) orbitControllerRef.current?.start();
          })
          .start();
        currentTweenRef.current = tween;
        TWEEN.add(tween);
      }
    };

    // 防抖单击
    // 必须配平释放：同一 container 上若有第二个 click 监听，它进来时 clickTimer 已被第一个
    // 监听设置 ⇒ 走 clearTimeout 分支直接 return，单击反而静默失效（StrictMode 双调用即如此）。
    const onClickDebounced = (e: MouseEvent) => {
      if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; return; }
      clickTimer = setTimeout(() => { handleClick(e); clickTimer = null; }, 250);
    };
    container.addEventListener('click', onClickDebounced);

    return () => {
      container.removeEventListener('click', onClickDebounced);
      if (clickTimer) clearTimeout(clickTimer);
      removeMarker();
    };
  }, []);

  // ✅ 对齐V2：相机配置应用函数（第1590-1725行）
  const applyCameraConfig = useCallback((config: CameraConfig) => {
    console.log('📹 [相机配置] 开始执行平滑过渡动画');
    console.log('📹 [相机配置] 目标配置:', JSON.stringify(config));
      
    if (!cameraRef.current || !controlsRef.current) {
      console.log('⚠️ [相机配置] 跳过：相机或控制器未初始化');
      return;
    }
    
    
    // ★ 暂停环绕动画（避免两套Tween争夺相机控制权，平滑过渡完成后恢复）
    const wasOrbitActive = orbitControllerRef.current?.isActive ?? false;
    wasOrbitActiveBeforeCameraRef.current = wasOrbitActive;  // ★ 持久化跟踪
    if (wasOrbitActive) {
      orbitControllerRef.current?.stop();
      console.log('📹 [相机配置] 已暂停环绕动画');
    }

    // ★ 关键修复：停止之前的动画（如果有的话）
    if (currentTweenRef.current) {
      currentTweenRef.current.stop();
      currentTweenRef.current.remove();
      console.log('📹 [相机配置] 已停止旧的Tween动画');
    }
    
    const camera = cameraRef.current;
    const controls = controlsRef.current;
        
    // ★ 关键修复：简化重置逻辑——仅在相机极度接近原点(未初始化)时重置
    const targetCenter = new THREE.Vector3(
      config.target[0],
      config.target[1],
      config.target[2]
    );
    const currentPos = camera.position.clone();
        
    console.log('📹 [相机配置] 当前相机位置:', {
      position: `[${currentPos.x.toFixed(2)}, ${currentPos.y.toFixed(2)}, ${currentPos.z.toFixed(2)}]`,
      distanceFromOrigin: currentPos.length().toFixed(2)
    });
        
    // 只在相机位置在原点附近时重置(刚初始化的默认位置)
    if (currentPos.length() < 0.5) {
      console.log('⚠️ [相机配置] 相机在原点附近，可能需要重置');
      const offset = new THREE.Vector3(0, 2, 6);
      camera.position.copy(targetCenter).add(offset);
      controls.target.copy(targetCenter);
      controls.update();
      console.log('✅ [相机配置] 相机已重置到默认位置:', camera.position);
    }
    
    // 目标位置
    const targetPosition = new THREE.Vector3(
      config.position[0],
      config.position[1],
      config.position[2]
    );
    const targetTarget = new THREE.Vector3(
      config.target[0],
      config.target[1],
      config.target[2]
    );
    const targetZoom = config.zoom;
    
    // 起始位置（使用重置后的位置或当前位置）
    const startPosition = camera.position.clone();
    const startTarget = controls.target.clone();
    const startZoom = camera.zoom;

    // ★ S1-9（R4）：目标未变（起点≈终点）则跳过过渡——避免 loadCameraConfig 的「立即 apply + setTimeout(400)」重复触发，
    //   以及 7 次重试中多余的那几次，在相机已就位时仍跑满 1500ms 下限时长的空动画（相机被短暂锁死 / 重复动画）。
    //   实测：同一次载入会触发两次完整过渡，第二次「起点=终点 距离 0.00」仍跑 1500ms；此短路把它消成零成本。
    const posDist = startPosition.distanceTo(targetPosition);
    const tgtDist = startTarget.distanceTo(targetTarget);
    if (posDist < 1e-3 && tgtDist < 1e-3 && Math.abs((targetZoom ?? 1) - startZoom) < 1e-3) {
      console.log('📹 [相机配置] 目标未变，跳过过渡动画');
      return;
    }

    // 计算动画参数
    const distance = Math.max(posDist, tgtDist);
    const duration = Math.min(Math.max(distance * 500, 1500), 2500);
    
    console.log(`📹 [相机配置] 开始相机过渡动画：`, {
      起点: `[${startPosition.x.toFixed(2)}, ${startPosition.y.toFixed(2)}, ${startPosition.z.toFixed(2)}]`,
      终点: `[${targetPosition.x.toFixed(2)}, ${targetPosition.y.toFixed(2)}, ${targetPosition.z.toFixed(2)}]`,
      距离: distance.toFixed(2),
      时长: `${duration}ms`
    });
    
    // ✅ 使用Tween.js实现平滑过渡（对齐V2）
    const tween = new Tween({
      progress: 0,
      pos: { x: startPosition.x, y: startPosition.y, z: startPosition.z },
      target: { x: startTarget.x, y: startTarget.y, z: startTarget.z },
      zoom: startZoom
    })
      .to({
        progress: 1,
        pos: { x: targetPosition.x, y: targetPosition.y, z: targetPosition.z },
        target: { x: targetTarget.x, y: targetTarget.y, z: targetTarget.z },
        zoom: targetZoom
      }, duration)
      .easing(Easing.Quadratic.InOut)
      .onUpdate(({ pos, target, zoom }) => {
        // ★ 用户输入抢占（2026-10-01 修「点击视频后镜头跟鼠标乱跑」）：过渡动画期间
        //   用户按下拖拽 = 想自己控制视角——立即终止动画，绝不与轨道控制抢相机
        //   （项目既定原则：输入永远赢过动画，与编排器 animateCameraTo 的 seize 同语义）。
        if (pointerDownRef.current) {
          tween.stop();
          TWEEN.remove(tween);
          // stop() 不走 onComplete ⇒ 这条「用户抢占」路径同样要清引用，否则 needsNext 又常驻
          if (currentTweenRef.current === tween) currentTweenRef.current = null;
          return;
        }
        camera.position.set(pos.x, pos.y, pos.z);
        controls.target.set(target.x, target.y, target.z);
        controls.update();
        camera.zoom = zoom;
        camera.updateProjectionMatrix();
      })
      .onComplete(() => {
        console.log('✅ [相机配置] 自定义相机配置平滑过渡完成:', config);
        prevConfigRef.current = config;
        // ★ 2026-10-29 完成即置空（与 :945 / :2688 / :2717 三处同语义）。此前这条路径漏清，
        //   currentTweenRef 永久非空 ⇒ ① 动画循环的自停条件 needsNext(:2356 hasTween) 恒真，
        //   「按需渲染」在静止期也每帧跑 controls.update()/TWEEN.update()/深度边缘回读；
        //   ② 环绕自愈监控(:2077 `!currentTweenRef.current`) 永远认为「有动画在跑」而失效。
        //   真机取证：静止 1.2s 连续 6 次回读 hasTween 全为 true（tests/_drag_cost_probe.mjs IDLCK）。
        if (currentTweenRef.current === tween) currentTweenRef.current = null;

        // ★ 恢复环绕动画：优先用持久化ref，再检查prevOrbitEnabled做强制恢复
        const shouldRestart =
          wasOrbitActiveBeforeCameraRef.current ||   // 相机动画前环绕正在运行
          (!wasOrbitActiveBeforeCameraRef.current && prevOrbitEnabledRef.current); // 或 prop 要求环绕开启
        if (shouldRestart && orbitControllerRef.current) {
          orbitControllerRef.current.start(orbitDurationRef.current);
          console.log('📹 [相机配置] 已恢复环绕动画');
        } else if (prevOrbitEnabledRef.current && orbitControllerRef.current) {
          // ★ 强制恢复：兜底，确保环绕实际运行
          orbitControllerRef.current.start(orbitDurationRef.current);
          console.log('📹 [相机配置] 强制恢复环绕动画（兜底）');
        }
      })
      .start();
    
    currentTweenRef.current = tween;
    
    // ★ 关键修复：将 tween 注册到全局 TWEEN 组，使每帧的 TWEEN.update() 能推进动画
    TWEEN.add(tween);

    // ★ 2026-11-09（用户：调机位"点了不动"）：按需渲染下主循环空闲即自停，
    //   只把 tween 放进 TWEEN 组**不会**把它推起来 —— 必须显式唤醒主循环来 tick。
    //   （此前靠"画布上先点一下"被动唤醒，从工具栏/外部调用时就会静默失效。）
    wakeAnimationLoop();
    
    // ★ 关键修复：TWEEN.update() 已整合到主 animate() 循环中，不再创建独立循环
  }, [wakeAnimationLoop]);

  // ✅ 对齐V2：customCameraConfig监听useEffect（第1727-1761行）
  useEffect(() => {
    console.log('📹 [相机配置] customCameraConfig:', customCameraConfig, 'modelLoaded:', modelLoaded, 'cameraReady:', cameraReady);
    console.log('📹 [相机配置] prevConfigRef:', prevConfigRef.current);
    
    // ★ 关键修复：必须等待相机和模型都完全就绪
    if (!customCameraConfig || !modelLoaded || !cameraReady) {
      console.log('⚠️ [相机配置] 跳过：配置、模型或相机未就绪');
      return;
    }
    
    const configStr = JSON.stringify(customCameraConfig);
    const prevStr = prevConfigRef.current ? JSON.stringify(prevConfigRef.current) : null;
    // ★ 关键修复：如果prevConfigRef为null，说明是组件刚挂载，必须应用配置
    const isConfigChanged = !prevConfigRef.current || prevStr !== configStr;
    
    console.log('📹 [相机配置] 配置变化检测:', {
      isConfigChanged,
      prevConfigIsNull: !prevConfigRef.current,
      当前配置: configStr,
      之前配置: prevStr || 'null'
    });
    
    // ★ 关键修复：移除!isConfigChanged的检查，因为modelLoaded变化时也需要应用
    // 只要customCameraConfig有值，就应该应用
    
    console.log('📹 [相机配置] 检测到自定义相机配置，准备平滑过渡...');
    console.log('📹 [相机配置] 目标配置详情:', {
      position: customCameraConfig.position,
      target: customCameraConfig.target,
      zoom: customCameraConfig.zoom
    });
    
    // ★ 2026-11-13：用户已接管镜头（拖过/飞过）→ 不再重放文档机位，否则"点航点飞过去"会被拉回
    if (cameraTouchedRef.current) {
      console.log('⏭️ 用户已接管镜头，跳过相机配置重放');
      return;
    }
    // ★ 关键修复：直接执行，不需要延迟
    applyCameraConfig(customCameraConfig);
  }, [modelLoaded, cameraReady, customCameraConfig, applyCameraConfig]);

  // 换模型（新场景）复位"已接管"，保证新模型的默认机位仍能应用
  useEffect(() => { cameraTouchedRef.current = false; }, [modelUrl]);

  // ✅ 对齐V2：独立初始化useEffect（第1470-1529行）
  useEffect(() => {
    // ★ 状态机守卫：只在UNINITIALIZED状态下执行初始化
    if (stateMachine.state !== 'UNINITIALIZED') {
      console.log('✅ 场景已初始化，跳过重复初始化', stateMachine.state);
      return;
    }

    console.log('🚀 开始初始化场景...');
    setStateMachine({ state: 'INITIALIZING', currentModelUrl: '' });

    const timer = setTimeout(() => {
      let result: boolean;
      try {
        result = initScene();
      } catch (err) {
        // ★ 初始化抛出（如 WebGL 上下文创建失败）：显示可诊断的错误信息，避免 UI 卡死
        console.error('❌ 场景初始化异常:', err);
        setError(err instanceof Error ? err.message : 'Failed to initialize 3D viewer');
        setLoading(false);
        setStateMachine(prev => ({ ...prev, state: 'ERROR' }));
        return;
      }
      if (result) {
        console.log('✅ 场景初始化成功，进入READY状态');
        setStateMachine(prev => ({ ...prev, state: 'READY' }));
        
        // ★ 关键修复：不再在此处调用 loadModel()，由 modelUrl useEffect 统一管理
        // 当 state 变为 READY 后，React 重新渲染，modelUrl useEffect 会自动触发加载
        
        animate();

        // ★ 交互唤醒：动画循环空闲时会暂停（省 GPU/CPU）。
        //   以下手势发生时唤醒循环：拖拽(pointerdown)、滚轮缩放(wheel)、触摸。
        //   pointermove 不监听，避免鼠标掠过就持续唤醒；拖拽期间靠 pointerdown/up 保持运行。
        const canvas = canvasRef.current;
        if (canvas) {
          const markInteraction = () => { interactionUntilRef.current = performance.now() + 260; };
          const onPointerDown = () => { pointerDownRef.current = true; markInteraction(); wakeAnimationLoop(); };
          const onPointerUp = () => { pointerDownRef.current = false; markInteraction(); };
          const onWheel = () => { markInteraction(); wakeAnimationLoop(); };
          const onTouchStart = () => { pointerDownRef.current = true; markInteraction(); wakeAnimationLoop(); };
          const onTouchEnd = () => { pointerDownRef.current = false; markInteraction(); };
          canvas.addEventListener('pointerdown', onPointerDown);
          canvas.addEventListener('pointerup', onPointerUp);
          canvas.addEventListener('pointercancel', onPointerUp);
          canvas.addEventListener('pointerleave', onPointerUp);
          canvas.addEventListener('wheel', onWheel);
          canvas.addEventListener('touchstart', onTouchStart);
          canvas.addEventListener('touchend', onTouchEnd);
          // 记录到 ref 供清理
          wakeCleanupRef.current = () => {
            canvas.removeEventListener('pointerdown', onPointerDown);
            canvas.removeEventListener('pointerup', onPointerUp);
            canvas.removeEventListener('pointercancel', onPointerUp);
            canvas.removeEventListener('pointerleave', onPointerUp);
            canvas.removeEventListener('wheel', onWheel);
            canvas.removeEventListener('touchstart', onTouchStart);
            canvas.removeEventListener('touchend', onTouchEnd);
          };
        }
      } else {
        console.error('❌ 场景初始化失败');
        setError('Failed to initialize 3D viewer');
        setLoading(false);
        setStateMachine(prev => ({ ...prev, state: 'ERROR' }));
      }
    }, 100);

    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frameIdRef.current);
      pointerDownRef.current = false;
      // ★ 清理交互唤醒监听
      wakeCleanupRef.current?.();
      wakeCleanupRef.current = null;

      // ★ [fix] StrictMode 双挂载时清理环绕控制器（旧控制器引用的相机/控制器已被 dispose）
      if (orbitControllerRef.current) {
        orbitControllerRef.current.stop();
        orbitControllerRef.current = null;
      }

      if (modelRef.current) {
        try {
          (modelRef.current as any).dispose?.();
        } catch (e) {
          console.warn('模型清理警告:', e);
        }
        modelRef.current = null;
      }
      if (sparkRef.current) {
        sparkRef.current = null;
      }
      if (rendererRef.current) {
        // ★ forceContextLoss：dispose() 只释放 three 资源，不会归还 WebGL 上下文槽位；
        //   不强制丢失上下文的话，SPA 反复进出 3D 页面会累积上下文直至浏览器上限（~16 个），
        //   之后所有页面都会报「WebGL context could not be created / BindToCurrentSequence failed」。
        try {
          rendererRef.current.forceContextLoss();
        } catch (e) {
          console.warn('forceContextLoss 警告:', e);
        }
        rendererRef.current.dispose();
        rendererRef.current = null;
      }
      if (controlsRef.current) {
        controlsRef.current.dispose();
        controlsRef.current = null;
      }
      if (flyControlsRef.current) {
        (flyControlsRef.current as any).dispose?.();
        flyControlsRef.current = null;
      }
      if (sceneRef.current) {
        sceneRef.current.clear();
        sceneRef.current = null;
      }
    };
  }, []);  // 空依赖，只执行一次

  // ✅ 修复4：模型切换逻辑（完全对齐V2第1533-1583行）
  useEffect(() => {
    if (!sparkRef.current || !sceneRef.current) {
      console.log(' 等待场景初始化...');
      return;
    }
  
    // ★ 状态机守卫：输出调试信息（对齐V2第1537-1542行）
    console.log('🔄 modelUrl变化:', {
      newUrl: modelUrl,
      currentState: stateMachine.state,
      currentModelUrl: stateMachine.currentModelUrl,
      modelLoaded
    });
  
    // ★ 状态机守卫：允许从ERROR状态重试（如果URL变化了）
    if (stateMachine.state === 'ERROR') {
      if (modelUrl === stateMachine.currentModelUrl) {
        console.log('⚠️ ERROR状态且URL相同，跳过（不会重试已失败的模型）');
        return;
      }
      console.log('🔄 ERROR状态 + 新URL，允许重新加载');
      // ★ 重置错误状态，允许加载新模型
      setError(null);
      sparkFailedRef.current = false;
    } else if (stateMachine.state === 'LOADING' || stateMachine.state === 'INITIALIZING') {
      // ★ 修复：正在加载中但 URL 相同时，不阻塞（Gallery 重渲染会触发相同 URL 的 effect）
      if (modelUrl === stateMachine.currentModelUrl) {
        console.log('⏳ 加载中且URL未变，继续等待');
        return;
      }
      // URL 变化了但还在加载中 → 记录日志但不立即中断（等加载完会自动检测）
      console.log('⚠️ 正在加载中但收到新URL，将在加载完成后切换:', {
        from: stateMachine.currentModelUrl,
        to: modelUrl
      });
      return;
    } else if (stateMachine.state !== 'READY' && stateMachine.state !== 'LOADED') {
      console.log('⚠️ 当前状态不允许加载模型:', stateMachine.state);
      return;
    }
  
    // ★ 状态机守卫：如果URL未变化且已加载，跳过（对齐V2第1550-1554行）
    if (modelUrl === stateMachine.currentModelUrl && modelLoaded) {
      console.log('✅ 模型已加载且URL未变化，跳过重新加载');
      return;
    }
  
    console.log('📥 开始加载新模型:', modelUrl);
  
    // ★ 关键修复：重置 spark 失败状态，允许新模型使用 SparkRenderer
    sparkFailedRef.current = false;

    // ★ 修复Spark渲染器不被场景包含的问题
    if (sparkRef.current && sceneRef.current) {
      const isInScene = sceneRef.current.children.includes(sparkRef.current);
      if (!isInScene) {
        sceneRef.current.add(sparkRef.current);
        console.log('🔄 SparkRenderer 重新添加到场景');
      }
    }
  
    // ✅ 对齐V2：模型切换时立即隐藏旧标签，防止闪烁（第1558-1562行）
    if (decorationRef.current) {
      decorationRef.current.hideLabels();
      console.log(' 模型切换：隐藏旧标签');
    }
  
    // ★ 模型切换：停止所有相机Tween动画（平滑过渡 + 环绕），保存环绕状态以便加载完成后恢复
    // ★ [fix] 不覆盖已保存的环绕状态，防止加载失败重试时丢失
    if (!savedOrbitActiveRef.current) {
      const wasActive = orbitControllerRef.current?.isActive ?? false;
      savedOrbitActiveRef.current = wasActive;
      console.log(`[Orbit/ModelLoad] 🎯 捕获模型加载前环绕状态: isActive=${wasActive}`);
    }
    if (savedOrbitActiveRef.current) {
      orbitControllerRef.current?.stop();
      console.log('[Orbit/ModelLoad] 🔴 模型加载：已停止环绕动画');
    }
    if (currentTweenRef.current) {
      currentTweenRef.current.stop();
      currentTweenRef.current = null;
    }

    // ✅ 关键修复：模型切换时禁用控制器，防止干扰新模型加载（对齐V2第1564-1568行）
    if (controlsRef.current) {
      controlsRef.current.enabled = false;
      console.log(' 模型切换：禁用控制器');
    }
  
    // 清理旧模型（对齐V2第1570-1577行）
    if (modelRef.current) {
      // ✅ 对齐V2：PLY/GLB Mesh/Points 显式释放 geometry/material
      if (modelRef.current instanceof THREE.Mesh || modelRef.current instanceof THREE.Points) {
        try {
          (modelRef.current as THREE.Mesh | THREE.Points).geometry.dispose();
          const mat = (modelRef.current as THREE.Mesh | THREE.Points).material;
          if (Array.isArray(mat)) mat.forEach(m => m.dispose());
          else mat?.dispose();
        } catch (e) { /* ignore */ }
      }
      // ★ 从SparkRenderer移除旧SplatMesh并加入缓存
      if (isGaussianObject(modelRef.current) && sparkRef.current) {
        const oldUrl = stateMachine.currentModelUrl;
        sparkRef.current.remove(modelRef.current);
        if (oldUrl) {
          modelCacheRef.current.set(oldUrl, modelRef.current as SplatMesh);
          globalModelCache.set(oldUrl, modelRef.current as SplatMesh);  // 同步到全局缓存
          // ★ LRU：缓存超过20条时淘汰最早的一条
          if (modelCacheRef.current.size >= 20) {
            const firstKey = modelCacheRef.current.keys().next().value;
            if (firstKey) {
              const evicted = modelCacheRef.current.get(firstKey);
              if (evicted) { try { (evicted as any).dispose?.(); } catch {} }
              modelCacheRef.current.delete(firstKey);
              console.log('🗑️ LRU淘汰缓存:', firstKey);
            }
          }
          console.log('📦 缓存模型:', oldUrl);
        }
      }
      // ★ 非SplatMesh → 从场景移除并缓存（保留GPU资源供复用）
      if (!(isGaussianObject(modelRef.current))) {
        const oldUrl = stateMachine.currentModelUrl;
        if (sceneRef.current) {
          sceneRef.current.remove(modelRef.current);
        }
        // ★ 缓存到局部缓存（避免重复下载）
        if (oldUrl) {
          modelCacheRef.current.set(oldUrl, modelRef.current);
          // ★ LRU：超过20条时淘汰最早的一条
          if (modelCacheRef.current.size >= 20) {
            const firstKey = modelCacheRef.current.keys().next().value;
            if (firstKey) {
              const evicted = modelCacheRef.current.get(firstKey);
              if (evicted && !isGaussianObject(evicted)) {
                try {
                  (evicted as any).traverse?.((child: any) => {
                    if (child.geometry) child.geometry.dispose();
                    if (child.material) {
                      if (Array.isArray(child.material)) child.material.forEach((m: any) => m.dispose());
                      else child.material.dispose();
                    }
                  });
                } catch (e) { /* ignore */ }
              }
              modelCacheRef.current.delete(firstKey);
              console.log('🗑️ LRU淘汰GLB/PLY缓存:', firstKey);
            }
          }
        }
      }
      modelRef.current = null;
    }
  
    // ★ 状态机转换：进入LOADING状态（对齐V2第1580行：不使prev）
    setStateMachine({ state: 'LOADING', currentModelUrl: modelUrl });

    // ★ 唤醒动画循环：新模型开始加载时必须重启循环（可能已被上一模型暂停）
    wakeAnimationLoop();

    loadModel();
  }, [modelUrl, loadModel, stateMachine.state, stateMachine.currentModelUrl, modelLoaded, wakeAnimationLoop]);  // ✅ 完全对齐V2：不删除任何依赖项

  // ★ 组件卸载时自动释放所有资源（防止GPU内存泄漏）
  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  /**
   * ★ 深度反投影（2026-10-27 抽出）：读单个屏幕点的深度缓冲 → 世界坐标。
   *   供 pickPoint / pickPointNear 复用；深度为清屏值（背景/透明空洞）时返回 null。
   *   ⚠️ 调用方需自行保证深度缓冲为最新帧（render 过）。
   */
  const readDepthWorld = useCallback((clientX: number, clientY: number): THREE.Vector3 | null => {
    const canvas = canvasRef.current;
    const camera = cameraRef.current;
    const renderer = rendererRef.current;
    if (!canvas || !camera || !renderer) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const gl = renderer.getContext();
    const dpr = renderer.getPixelRatio();
    const px = Math.floor((clientX - rect.left) * dpr);
    const py = Math.floor((rect.height - (clientY - rect.top)) * dpr); // GL 原点在左下
    if (px < 0 || py < 0 || px >= renderer.domElement.width || py >= renderer.domElement.height) return null;
    const buf = new Uint32Array(1);
    gl.readPixels(px, py, 1, 1, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, buf);
    const d = buf[0] / 0xffffffff;
    if (!(d > 0.0001 && d < 0.9999)) return null; // 背景/空洞
    return new THREE.Vector3(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
      d * 2 - 1,
    ).unproject(camera);
  }, []);

  // 暴露方法给父组件
  useImperativeHandle(ref, () => {
    // ★ 2026-11-09：置脏之外还要唤醒（主循环空闲自停时，只置脏没人消费 = 画面永不更新）
    const requestRender = () => { forceRenderRef.current = true; wakeAnimationLoop(); };
    const dispose = () => {
      // ★ 卸载先中止在途加载（2026-10-01）：StrictMode 双挂载下，旧管线若无 abort 通道
      //   会与新一轮管线并发解码百万点级模型（主线程双倍占用 = 「卡」的直接来源）
      try { loadAbortRef.current?.abort(); } catch { /* ignore */ }
      cancelAnimationFrame(frameIdRef.current);
      // ★ 停止所有Tween动画
      if (currentTweenRef.current) {
        currentTweenRef.current.stop();
        currentTweenRef.current = null;
      }
      if (orbitControllerRef.current) {
        orbitControllerRef.current.dispose();
        orbitControllerRef.current = null;
      }
      if (modelRef.current) {
        // ★★★ 2026-10-25：跨挂载复用底模 —— 卸载时**绝不能 dispose 全局缓存持有的那一份**。
        //   旧写法无条件 `dispose?.()` ⇒ 缓存里留下一个已释放 GPU 资源的死对象 ⇒
        //   离开编辑器再回来必然「重新下载 + 重新解码 + 重新上传」（用户反馈：每次加载都
        //   重新渲染画布等待）。此处只把它从 SparkRenderer 摘下，本体留给全局缓存。
        //   非缓存持有者（如 Mesh/Points 的 clone 实例）仍按原逻辑释放。
        const keptAlive = globalModelCache.hasValue(modelRef.current);
        if (keptAlive) {
          try {
            if (isGaussianObject(modelRef.current) && sparkRef.current) {
              sparkRef.current.remove(modelRef.current);
            }
          } catch (e) { /* ignore */ }
          console.log('♻️ 底模保留在全局缓存（下次进入直接复用，免重新下载/解码）');
        } else {
          // ✅ 对齐V2：PLY/GLB Mesh/Points 显式释放 geometry/material
          if (modelRef.current instanceof THREE.Mesh || modelRef.current instanceof THREE.Points) {
            try {
              (modelRef.current as THREE.Mesh | THREE.Points).geometry.dispose();
              const mat = (modelRef.current as THREE.Mesh | THREE.Points).material;
              if (Array.isArray(mat)) mat.forEach(m => m.dispose());
              else mat?.dispose();
            } catch (e) { /* ignore */ }
          }
          try {
            (modelRef.current as any).dispose?.();
          } catch (e) {
            console.warn('模型清理警告:', e);
          }
        }
      }
      if (sparkRef.current) {
        sparkRef.current = null;
      }
      if (controlsRef.current) {
        controlsRef.current.dispose();
        controlsRef.current = null;
      }
      if (flyControlsRef.current) {
        (flyControlsRef.current as any).dispose?.();
        flyControlsRef.current = null;
      }
      if (rendererRef.current) {
        rendererRef.current.dispose();
      }
      if (sceneRef.current) {
        sceneRef.current.clear();
        sceneRef.current = null;
      }
      if (decorationRef.current) {
        decorationRef.current.dispose();
        decorationRef.current = null;
      }
      // ★ 2026-10-25：局部缓存**只清引用，不 dispose、不清全局缓存**。
      //   旧写法在此逐个 dispose 并 `globalModelCache.delete(url)`，等于每次卸载把
      //   底模彻底销毁 ⇒ 重进编辑器必然冷加载（用户主诉「每次加载都重新渲染画布等待」）。
      //   现在对象本体统一由全局缓存持有，最终释放交给它的 LRU/点数预算淘汰；
      //   本实例只放弃对它们的引用（Map 随组件一起消失）。
      if (modelCacheRef.current) {
        modelCacheRef.current.clear();
      }
      console.log('🗑️ Base3DViewer资源已释放（底模已保留在全局缓存，供下次进入复用）');
    };

    cleanupRef.current = dispose;

    return {
      requestRender,
      /**
       * ★ 3D ⇄ 2D 投影切换（2026-11-09）
       *   只换"渲染用相机 + 控制器 object"，场景/模型/面板/选中态一律不动。
       *   正交视口的可视高度按当前透视相机在 target 距离处的张角换算 ⇒ 切换瞬间画面尺度连续，
       *   不会"一跳变到很远/很近"。
       */
      setProjection: (mode: 'persp' | 'ortho', opts?: { front?: boolean }) => {
        const persp = perspCameraRef.current;
        if (!persp) return;
        const controls = controlsRef.current;
        if (mode === 'ortho') {
          if (projectionRef.current === 'ortho') return;
          // ★ front=true：把相机摆到「正对 target」的位置（只改距离方向，不动 target）
          //   2D 平面视图必须是正视，否则正交出来仍是斜视，看着不像"平面大屏"。
          if (opts?.front) {
            const tgt = controls ? controls.target.clone() : new THREE.Vector3(0, 0, 0);
            const d = Math.max(0.5, persp.position.distanceTo(tgt));
            persp.position.set(tgt.x, tgt.y, tgt.z + d);
            persp.up.set(0, 1, 0);
            persp.lookAt(tgt);
            persp.updateMatrixWorld(true);
          }
          const dist = controls ? controls.target.distanceTo(persp.position) : 10;
          const h = 2 * Math.tan((persp.fov * Math.PI) / 360) * Math.max(dist, 1e-3);
          const w = h * (persp.aspect || 1);
          const o = orthoCameraRef.current ?? new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.01, persp.far);
          o.left = -w / 2; o.right = w / 2; o.top = h / 2; o.bottom = -h / 2;
          o.near = Math.max(0.01, persp.near); o.far = persp.far; o.zoom = 1;
          o.position.copy(persp.position); o.quaternion.copy(persp.quaternion);
          o.updateProjectionMatrix();
          orthoCameraRef.current = o;
          cameraRef.current = o as unknown as THREE.PerspectiveCamera;
          if (controls) {
            // ★ 正交下必须换 object，否则控制器算射线/极角用错相机 ⇒ 一转镜头就跳
            controls.object = cameraRef.current;
            controls.enableRotate = false;   // 2D 语义：只平移/缩放
            controls.update();
          }
          orbitControllerRef.current?.setCamera?.(cameraRef.current);
          projectionRef.current = 'ortho';
        } else {
          if (projectionRef.current === 'persp') return;
          const cur = cameraRef.current as unknown as THREE.OrthographicCamera;
          persp.position.copy(cur.position);
          persp.quaternion.copy(cur.quaternion);
          persp.aspect = (cur.right - cur.left) / Math.max(1e-6, cur.top - cur.bottom);
          persp.updateProjectionMatrix();
          cameraRef.current = persp;
          if (controls) {
            controls.object = persp;
            controls.enableRotate = true;
            controls.update();
          }
          orbitControllerRef.current?.setCamera?.(persp);
          projectionRef.current = 'persp';
        }
        requestRender();
      },
      getProjection: () => projectionRef.current,
      getModel: () => modelRef.current,

      // ★ 获取场景根 / 高斯挂载点（供多模型组合：网格族挂 Scene，高斯族挂 SparkRenderer）
      //   新增原因：此前外部只能靠 `getModel().parent` 猜 SparkRenderer、再 `.parent` 猜 Scene，
      //   链路脆弱（SparkRenderer 降级移除后整条链断裂）。显式暴露后挂载点稳定可预期。
      getScene: () => sceneRef.current,
      getSplatHost: () => sparkRef.current ?? sceneRef.current,

      // ★ 获取相机（供热点标注系统投影使用）
      getCamera: () => cameraRef.current,

      // ★ 获取标准轨道控制器（供 TransformControls 拖拽互斥：dragging 时 enabled=false）
      getOrbitControls: () => controlsRef.current,
      // ★ P2-3：暴露 FlyControls 供外部在自管飞行时禁用内置输入（避免与编辑器自管 WASD 双重驱动）
      getFlyControls: () => flyControlsRef.current,

      /**
       * ★ 外部持续渲染请求（2026-09-24）：实例自转等动效必须「按住」主循环，
       *   否则空闲自停后外部逐帧改动不会被渲染（用户会看到动效不生效/半途停住）。
       */
      setContinuousRender: (key: string, active: boolean) => {
        const set = continuousRenderKeysRef.current;
        const has = set.has(key);
        if (active === has) return;          // 幂等：状态未变直接返回，避免无意义唤醒
        if (active) set.add(key);
        else set.delete(key);
        if (active) wakeAnimationLoop();
      },

      /**
       * ★ Gizmo 位移期冻结排序（契约见 sortFrozenRef 注释）：按下手柄 true、松手 false。
       *   false 时立刻置脏一次，保证松手那一帧必然重排 + 重画（终态永远是对的）。
       */
      setSortFrozen: (frozen: boolean) => {
        if (sortFrozenRef.current === !!frozen) return;
        sortFrozenRef.current = !!frozen;
        if (!frozen) {
          // 解冻无需"强制补排序"：门控下一 tick 回到 120/240ms 档，而上一真实排序已是拖拽
          // 开始前 ⇒ 下一次 update() 必然重排一次，终态顺序自动纠正。这里只置脏保证立刻出画。
          forceRenderRef.current = true;
        }
        wakeAnimationLoop();
      },

      // ★ 获取模型当前世界缩放（供热点标注系统做 Pin 自然缩放）
      //   优先读取 effectiveModelTransform.scale（外部传入的缩放意图，最可靠）
      //   兜底用 model.scale
      getModelScale: () => {
        // 优先：effectiveModelTransform.scale（demo 传入的 modelTransform）
        if (effectiveModelTransform && effectiveModelTransform.scale !== undefined) {
          const s = effectiveModelTransform.scale;
          if (Array.isArray(s)) return (s[0] + s[1] + s[2]) / 3;
          return s;
        }
        // 兜底：model.scale
        const m = modelRef.current;
        if (!m || !m.scale) return 1;
        return (m.scale.x + m.scale.y + m.scale.z) / 3;
      },

      // ★ 邻域容错拾取（2026-10-27）：3DGS 稀疏半透明 ⇒ 单点深度常落空。
      //   只渲染一次后，按「中心 → 十字 → 对角」逐级外扩采样（半径 5/10/16/24/36px），
      //   取第一个有效表面点。用于落点/对焦等必须拿到大致表面的场景。
      pickPointNear: (clientX: number, clientY: number, maxRadiusPx = 24): PickResult | null => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const camera = cameraRef.current;
        if (!renderer || !scene || !camera) return null;
        try {
          renderer.render(scene, camera); // 一次渲染即可，后续 readPixels 复用同一深度缓冲
        } catch {
          return null;
        }
        const cand: Array<[number, number]> = [[0, 0]];
        for (const r of [5, 10, 16, 24, 36]) {
          if (r > maxRadiusPx) break;
          cand.push(
            [r, 0], [-r, 0], [0, r], [0, -r],
            [r, -r], [-r, -r], [r, r], [-r, r],
          );
        }
        for (const [dx, dy] of cand) {
          const p = readDepthWorld(clientX + dx, clientY + dy);
          if (p) return { position: p };
        }
        return null;
      },

      // ★ 世界坐标拾取（复用内部 getClickPoint 逻辑，供热点标注系统使用）
      //   支持 GLB/OBJ 三角面精确检测 + SplatMesh 包围球/包围盒兜底。
      //   返回世界坐标 position + 命中表面世界法线 normal（三角面命中，或深度邻域估计成功时）。
      //   normal 缺失时（深度邻域不可信/包围盒兜底）看板退化为朝向相机的 billboard。
      pickPoint: (clientX: number, clientY: number): PickResult | null => {
        const canvas = canvasRef.current;
        const camera = cameraRef.current;
        const model = modelRef.current;
        if (!canvas || !camera || !model) return null;
        const rect = canvas.getBoundingClientRect();
        const mouse = new THREE.Vector2(
          ((clientX - rect.left) / rect.width) * 2 - 1,
          -((clientY - rect.top) / rect.height) * 2 + 1
        );
        // ★ S2.1 通用 GPU 深度拾取（行业通用 WebGL depth picking）
        //   用于 3DGS/SplatMesh 等无三角面模型：读取当前帧深度缓冲→反投影得到表面世界坐标。
        //   若 spark 未写深度缓冲、或运行环境不支持深度回读，则 depthN 落在远裁剪面附近，
        //   此处主动放弃并回退到下方三角面/包围球逻辑（零回归）。
        // ★ S3.6 深度邻域法线估计（贴墙融入）：3DGS 无三角面，墙面朝向只能从**深度邻域**反推——
        //   十字+四角 9 点反投影 → 两组独立叉积互相验证（一致才可信）→ 法线朝向相机一侧。
        //   任一邻点落空（背景/深度断裂）或两组估计分歧 → 放弃法线（调用方回退 billboard，零回归）。
        try {
          const renderer = rendererRef.current;
          const scene = sceneRef.current;
          if (renderer && scene) {
            const gl = renderer.getContext();
            const dpr = renderer.getPixelRatio();
            const px = Math.floor((clientX - rect.left) * dpr);
            const py = Math.floor((rect.height - (clientY - rect.top)) * dpr); // GL 原点在左下，需翻转 Y
            if (px >= 0 && py >= 0 && px < renderer.domElement.width && py < renderer.domElement.height) {
              renderer.render(scene, camera); // 确保深度缓冲为最新帧
              const domW = renderer.domElement.width;
              const domH = renderer.domElement.height;
              const depthAt = (dx: number, dy: number): number | null => {
                const sx = px + dx;
                const sy = py + dy;
                if (sx < 0 || sy < 0 || sx >= domW || sy >= domH) return null;
                const b = new Uint32Array(1);
                gl.readPixels(sx, sy, 1, 1, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, b);
                const d = b[0] / 0xffffffff; // 归一化到 [0,1]
                return d > 0.0001 && d < 0.9999 ? d : null; // 背景像素（清屏值）→ null
              };
              const unprojectAt = (dx: number, dy: number, dN: number): THREE.Vector3 =>
                new THREE.Vector3(
                  mouse.x + (dx / domW) * 2,
                  mouse.y - (dy / domH) * 2,
                  dN * 2 - 1,
                ).unproject(camera);
              const dC = depthAt(0, 0);
              // 命中真实表面：深度介于近/远裁剪面之间（非清屏值 1.0）
              if (dC !== null) {
                const world = unprojectAt(0, 0, dC);
                // —— 深度邻域法线（3×3，步长约为短边 1%：太小噪声大、太大跨墙面断裂）——
                const STEP = Math.max(4, Math.round(Math.min(domW, domH) * 0.01));
                const at = (dx: number, dy: number): THREE.Vector3 | null => {
                  const d = depthAt(dx, dy);
                  return d === null ? null : unprojectAt(dx, dy, d);
                };
                const L = at(-STEP, 0);
                const R = at(STEP, 0);
                const U = at(0, -STEP);
                const D = at(0, STEP);
                const TL = at(-STEP, -STEP);
                const TR = at(STEP, -STEP);
                const BL = at(-STEP, STEP);
                const BR = at(STEP, STEP);
                let normal: THREE.Vector3 | undefined;
                if (L && R && U && D && TL && TR && BL && BR) {
                  const n1 = new THREE.Vector3().subVectors(R, L).cross(new THREE.Vector3().subVectors(U, D));
                  const n2 = new THREE.Vector3().subVectors(TR, BL).cross(new THREE.Vector3().subVectors(TL, BR));
                  if (n1.lengthSq() > 1e-14 && n2.lengthSq() > 1e-14) {
                    n1.normalize();
                    n2.normalize();
                    if (n1.dot(n2) > 0.9) { // 两组独立估计一致 → 平面可信（跨门洞/边缘时分歧被拒绝）
                      normal = n1.add(n2).normalize();
                      const toCam = new THREE.Vector3().subVectors(camera.position, world);
                      if (normal.dot(toCam) < 0) normal.negate(); // 法线朝向观察者一侧（FrontSide 语义）
                    }
                  }
                }
                return normal ? { position: world, normal } : { position: world };
              }
            }
          }
        } catch {
          /* 深度回读不可用（格式不支持/spark 未写深度）→ 走下方兜底 */
        }

        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(mouse, camera);
        // 方案1：标准三角面检测（可得到精确表面法线）
        const hits = raycaster.intersectObject(model, true);
        if (hits.length > 0) {
          const hit = hits[0];
          let normal: THREE.Vector3 | undefined;
          if (hit.face) {
            normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
          } else if (hit.normal) {
            normal = hit.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
          }
          return { position: hit.point.clone(), normal };
        }
        // ★ 高斯防御（2026-10-25）：方案2/方案3 的包围球/盒对高斯是采集坐标偏移盒
        //   （盒心常落 Y≈-100 附近）。一旦 S2.1 深度回读失败（透明/稀疏像素、背景、无头 swiftshader），
        //   若在此返回盒表面点会把落点/对焦拉到埋地/乱飞坐标——即用户「点击底模镜头拉到空中 /
        //   双击乱飞」的残留路径。高斯必须依赖深度回读；失败时宁可不返回（null），
        //   交由 computeDropWorld 的视线兜底处理，绝不再吐偏移盒垃圾点。
        if (isGaussianObject(model)) return null;
        // 方案2：SplatMesh 包围球
        try {
          const box = new THREE.Box3().setFromObject(model);
          const center = box.getCenter(new THREE.Vector3());
          const size = box.getSize(new THREE.Vector3());
          const radius = Math.max(size.x, size.y, size.z) / 2;
          if (radius >= 0.01) {
            const sphere = new THREE.Sphere(center, radius);
            const pt = new THREE.Vector3();
            if (raycaster.ray.intersectSphere(sphere, pt)) {
              // 包围球表面法线（指向球心外）→ 仅用于兜底贴墙近似
              const n = pt.clone().sub(center).normalize();
              return { position: pt, normal: n };
            }
          }
          // 方案3：包围盒表面兜底
          const boxPt = new THREE.Vector3();
          if (raycaster.ray.intersectBox(box, boxPt)) return { position: boxPt };
        } catch { /* ignore */ }
        return null;
      },

      getStats: () => ({
        frame: import.meta.env.DEV ? (rendererRef.current?.info.render.frame ?? -1) : undefined,
        // ★ 2026-11-12：真实点数（此前恒 0）。设置页据此给出"底模规模/预计帧率"提示，
        //   避免用户把"千万点掉帧"误判成编辑器坏了。
        pointCount: (() => {
          try {
            const m = modelRef.current as unknown as {
              packedSplats?: { getNumSplats?: () => number };
              geometry?: { getAttribute?: (n: string) => { count?: number } | undefined };
            } | null;
            const n = m?.packedSplats?.getNumSplats?.();
            if (typeof n === 'number' && n > 0) return n;
            const p = m?.geometry?.getAttribute?.('position')?.count;
            return typeof p === 'number' && p > 0 ? p : 0;
          } catch { return 0; }
        })(),
        loaded: modelLoaded,
        loading,
        progress,
        fps,
      }),
      dispose,

      reload: () => {
        if (modelRef.current) {
          const currentUrl = stateMachine.currentModelUrl;
          if (currentUrl) {
            modelCacheRef.current.delete(currentUrl);
            globalModelCache.delete(currentUrl);
          }
          if (isGaussianObject(modelRef.current) && sparkRef.current) {
            sparkRef.current.remove(modelRef.current);
            try { (modelRef.current as any).dispose?.(); } catch {}
          } else if (sceneRef.current) {
            sceneRef.current.remove(modelRef.current);
            try { (modelRef.current as any).dispose?.(); } catch {}
          }
          modelRef.current = null;
        }
        sparkFailedRef.current = false;
        setStateMachine({ state: 'READY', currentModelUrl: '' });
        setModelLoaded(false);
        if (sparkRef.current && sceneRef.current) {
          const isInScene = sceneRef.current.children.includes(sparkRef.current);
          if (!isInScene) { sceneRef.current.add(sparkRef.current); }
        }
        loadModel();
      },

      toggleAutoRotate: () => {
        if (controlsRef.current) controlsRef.current.autoRotate = !controlsRef.current.autoRotate;
      },

      screenshot: () => {
        if (rendererRef.current && sceneRef.current && cameraRef.current) {
          rendererRef.current.render(sceneRef.current, cameraRef.current);
          return rendererRef.current.domElement.toDataURL('image/png');
        }
        return '';
      },

      saveCameraConfig: (): CameraConfig => {
        if (!cameraRef.current || !controlsRef.current) throw new Error('相机或控制器未初始化');
        const config = CameraManager.saveConfig(cameraRef.current, controlsRef.current);
        onCameraConfigSave?.(config);
        return config;
      },

      markCameraTouched: () => { cameraTouchedRef.current = true; },
      loadCameraConfig: (config: CameraConfig) => {
        // ★ 七重延迟重试：适合卡片页面多个组件同时初始化场景
        const RETRIES = [100, 300, 800, 1500, 3000, 5000, 10000];
        const tryApply = (index: number) => {
          if (index >= RETRIES.length) {
            console.warn('⚠️ [相机配置] 7次重试后相机仍未就绪，配置丢弃');
            return;
          }
          setTimeout(() => {
            if (cameraRef.current) {
              applyCameraConfig(config);
            } else {
              tryApply(index + 1);
            }
          }, RETRIES[index]);
        };
        if (cameraRef.current) {
          applyCameraConfig(config);
          return;
        }
        tryApply(0);
      },

      stopOrbit: () => { orbitControllerRef.current?.stop(); },

      startOrbit: (duration) => { orbitControllerRef.current?.start(duration); },

      getOrbitController: () => orbitControllerRef.current,

      setCameraMode: (mode: 'orbit' | 'fly' | 'walk') => {
        cameraModeRef.current = mode;
        setCameraUIMode(mode);
        const oc = controlsRef.current;
        const fc = flyControlsRef.current;
        if (oc && fc) {
          // ★ 2026-10-25：同 orbit effect——尊重 enableControls，别把调用方禁用的控制器重新打开
          oc.enabled = enableControls && (mode === 'orbit' || mode === 'fly');
          oc.autoRotate = mode === 'orbit' ? autoRotate : false;
          oc.enablePan = (mode === 'orbit') && enablePan;
          (fc as any).enabled = mode === 'fly' || mode === 'walk';
          if ((mode === 'fly' || mode === 'walk') && cameraRef.current) {
            (fc as any).position0?.copy?.(cameraRef.current.position);
          }
        }
      },
      getCameraMode: () => cameraModeRef.current,

      resetCamera: () => {
        if (orbitControllerRef.current) orbitControllerRef.current.stop();
        if (!cameraRef.current || !controlsRef.current) throw new Error('相机或控制器未初始化');
        const model = modelRef.current;
        const canvas = canvasRef.current;
        if (model && canvas) {
          try {
            const result = SmartCenteringEngine.calculateFit(model, canvas, { margin, trimThreshold: 0.05, preferAxis: 'auto', autoCenter: true });
            applyCameraConfig({ position: [result.cameraPosition.x, result.cameraPosition.y, result.cameraPosition.z], target: [result.modelCenter.x, result.modelCenter.y, result.modelCenter.z], zoom: 1 });
          } catch { applyCameraConfig({ position: [0, 0, 5], target: [0, 0, 0], zoom: 1 }); }
        } else { applyCameraConfig({ position: [0, 0, 5], target: [0, 0, 0], zoom: 1 }); }
      },
    };
  });

  // 样式
  const containerStyle: React.CSSProperties = {
    width,
    height,
    backgroundColor,
    position: 'relative',
    overflow: 'hidden'
  };

  const canvasStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    display: 'block'
  };

  const loadingStep = loadingStage === 'initializing'
    ? 1
    : loadingStage === 'loading'
      ? 2
      : loadingStage === 'processing'
        ? 3
        : 4;
  const loadingStageLabel = loadingStage === 'initializing'
    ? t.viewer.loadingInit
    : loadingStage === 'loading'
      ? t.viewer.loadingLoading
      : loadingStage === 'processing'
        ? t.viewer.loadingProcessing
        : t.viewer.loadingRendering;

  /**
   * ★ 2026-10-29 编辑器档不再用「海报 + 居中四步卡」盖住画布（真机实测同一张 8M 底模：
   *   +1.9s 骨架点云已上屏、+4.1s 早取景完成、+10.0s 全量渐现完成）。
   *   观赏档那套垫图是为「首次亮相」设计的；编辑器要的是尽快拿到可编辑的画面，
   *   而海报 + 卡片从 +0s 一路盖到 +10s：这 8 秒里真正在加载的场景既看不见也点不动，
   *   用户只能对着一张静态封面等一个被 Math.min(90) 夹住、后期根本不动的假百分比。
   *   现编辑器只留顶部一条不拦交互的细进度 + 阶段小胶囊；观赏档保持原样。
   */
  const blockingLoader = perfProfile !== 'editor';
  /**
   * ★ 2026-11-09 二修（用户：海报要第一时间出来、加载模型无缝衔接别黑屏）：
   *  `hasRenderedOnce` 是"画过任意一帧"（空场景 1s 兜底帧也算），模型未出画时海报就被撤掉 ⇒ 黑屏。
   *  编辑器档改为看 **模型首帧**：modelRef 已挂上且真的画了一帧，才允许海报淡出。
   */
  const hasModelFrameRef = useRef(false);
  /** ★ 环绕范围（每帧读取，避免闭包过期；不参与渲染依赖） */
  const orbitBoundsRef = useRef(orbitBounds);
  orbitBoundsRef.current = orbitBounds;

  /**
   * ★ 环绕范围：**事件级**兜底（2026-11-09 v2）。
   *   主循环里的钳制负责"任何驱动"，但按需渲染档下静止期循环会停；OrbitControls 的
   *   `change` 事件在每次 update 后必发 —— 挂在这里，拖拽/滚轮/平移每一帧都被夹住。
   */
  /** 画质细节切换：直接改 Spark 参数 + 锐化强度，并补一帧 */
  useEffect(() => {
    const s2 = sparkRef.current as unknown as { maxStdDev?: number; minAlpha?: number; blurAmount?: number; maxPixelRadius?: number } | null;
    const full = fullDetailRef.current;
    if (s2) {
      try {
        s2.maxStdDev = full ? Math.sqrt(5) : Math.sqrt(3);
        s2.minAlpha = full ? 0.008 : 0.5 / 255;
        s2.blurAmount = full ? 0.12 : 0;
        s2.maxPixelRadius = full ? 512 : 32;
      } catch { /* Spark 字段只读版本：忽略，重进场景生效 */ }
    }
    const u = unsharpPassRef.current;
    if (u?.uniforms?.amount) u.uniforms.amount.value = full ? 0.6 : 0.3;
    forceRenderRef.current = true;
    wakeAnimationLoop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailQuality, perfProfile]);

  useEffect(() => {
    const ctl = controlsRef.current;
    if (!ctl) return;
    const apply = () => {
      const ob = orbitBoundsRef.current;
      const cam = cameraRef.current;
      if (!ob || !cam) return;
      if (!(ob.radius > 0 || (ob.ring && ob.ring.length >= 3))) return;
      let moved = false;
      const clampXZ = (v: THREE.Vector3) => {
        const c = clampXZToBound(v.x, v.z, ob);
        if (c.moved) { v.x = c.x; v.z = c.z; moved = true; }
      };
      clampXZ(ctl.target);
      clampXZ(cam.position);
      const minY = (ob.floorY ?? -Infinity) + 0.4;
      const maxY = ob.maxY ?? Infinity;
      if (cam.position.y < minY) { cam.position.y = minY; moved = true; }
      if (cam.position.y > maxY) { cam.position.y = maxY; moved = true; }
      if (moved) cam.lookAt(ctl.target);
    };
    ctl.addEventListener('change', apply);
    return () => ctl.removeEventListener('change', apply);
  }, [modelUrl]);
  const [hasModelFrame, setHasModelFrame] = useState(false);
  /**
   * 淡出结束后才卸载海报（否则条件一变就消失，看不到过渡）。
   * ★ 撤场条件 = **模型出过画 + 进度到 100**：LOD 流式底模的"首帧"往往是稀疏点云
   *   （画面上只有几颗点 = 仍然一片黑），只看首帧会把海报过早撤掉（实测 W2 黑屏回归）。
   */
  const [posterGone, setPosterGone] = useState(false);
  useEffect(() => {
    // 换模型/重载：海报重新上岗
    hasModelFrameRef.current = false;
    setHasModelFrame(false);
    setPosterGone(false);
  }, [modelUrl]);
  const posterReadyToRetire = hasModelFrame && (progress >= 100 || !!error);
  useEffect(() => {
    if (!posterReadyToRetire) return;
    const t = window.setTimeout(() => setPosterGone(true), 500);
    return () => window.clearTimeout(t);
  }, [posterReadyToRetire]);

  const overlayStyle: React.CSSProperties = {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    color: '#ffffff',
    fontSize: '14px',
    pointerEvents: 'none',
    // ★ 必须高于海报层（海报 zIndex:10），否则“海报出来、进度条消失”
    zIndex: 15,
  };

  return (
    <div 
      ref={containerRef} 
      className={`base-3d-viewer layout-${layout}`}
      style={containerStyle}
      onPointerDownCapture={() => { cameraTouchedRef.current = true; }}
      onWheelCapture={() => { cameraTouchedRef.current = true; }}
      onClick={onClick}  // ✅ 对齐V2：单击事件
      onDoubleClick={onDoubleClick}  // ✅ 对齐V2：双击事件
    >
      <canvas ref={canvasRef} style={canvasStyle} />
      
      {/* ✅ 对齐V2：标题叠加层（移除 layout !== 'featured' 限制，用户显式启用时始终显示） */}
      {showTitle && (title || subtitle) && (
        <div style={{
          position: 'absolute',
          top: '20px',
          left: '20px',
          color: '#ffffff',
          pointerEvents: 'none',
          zIndex: 10
        }}>
          {title && <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 'bold', textShadow: '0 0 8px rgba(0,0,0,0.9), 0 2px 4px rgba(0,0,0,0.5)' }}>{title}</h3>}
          {subtitle && <p style={{ margin: '4px 0 0 0', fontSize: '14px', opacity: 0.85, textShadow: '0 0 6px rgba(0,0,0,0.8)' }}>{subtitle}</p>}
        </div>
      )}
      
      {/* ★ 加载期海报垫底（2026-09-25 起；2026-10-26 修正时序）：封面图作为**整个模型加载期**
          的兜底背景，从 loading 一开始（与居中进度条同刻）就铺上，而非等到骨架激活才出现。
          旧写法用 `loading && skeletonActive && posterUrl` 把关：但 skeletonActive 只在
          解码/骨架真正开始生成点云时才翻 true（实测大底模要晚 ~14s，远落后于下载进度条的
          90%+），导致「进度条先到顶、海报十几秒后才冒出来、加载模型文字还挂在上面」的错乱观感
          （用户反馈「底模加载精度条100%怎么出现海报？海报出来就加载模型这里出现进度条」）。
          修正后海报与进度条同生共退：loading 全程铺封面，isFadingOut 时淡出露真 3D。
          海报层 zIndex 10 < 进度条 15，不挡交互（pointerEvents none）。 */}
      {(blockingLoader ? loading : !posterGone) && posterUrl && (
        <div style={{
          position: 'absolute', inset: 0, zIndex: 10, pointerEvents: 'none',
          opacity: blockingLoader ? (isFadingOut ? 0 : 1) : (posterReadyToRetire ? 0 : 1),
          transition: 'opacity 0.4s ease-out',
          backgroundColor: '#111425',
        }}>
          <img
            src={posterUrl}
            alt=""
            {...({ fetchpriority: 'high' } as Record<string, string>)}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
          />
          {/* 轻压暗保证居中加载指示器可读，同时暗示"下面还有内容在加载" */}
          <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to top, rgba(10,12,20,0.55) 0%, rgba(10,12,20,0.08) 40%)' }} />
        </div>
      )}


      {/* ✅ 加载指示器（2026-10-16 统一为唯一一份）：此前骨架激活时进度 UI 会切到
          底部细条——一次加载先后出现两种加载样式（居中卡 ⇄ 底部细条），用户反馈
          「有两个加载，没必要这么多」。现全程只保留居中指示器，进度条照旧反映
          真实渐进进度；海报自 2026-10-26 起改为随 loading 全程铺底（不再依赖
          skeletonActive），skeletonActive 现在只作骨架生命周期内部记账。 */}
      {blockingLoader && loading && (
        <div style={{
          ...overlayStyle,
          opacity: isFadingOut ? 0 : 1,
          transition: 'opacity 0.3s ease-out'
        }}>
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            minWidth: 260,
            padding: '16px 22px 14px',
            borderRadius: 12,
            background: 'rgba(10, 12, 20, 0.68)',
            border: '1px solid rgba(255, 255, 255, 0.14)',
            boxShadow: '0 12px 36px rgba(0, 0, 0, 0.36)',
            backdropFilter: 'blur(8px)',
          }}>
            {/* 加载阶段提示：明确“第几步/共几步”，避免只看到海报 */}
            <div style={{ marginBottom: '10px', fontSize: '15px', fontWeight: 600 }}>
              步骤 {loadingStep}/4 · {loadingStageLabel}
            </div>

            {/* 进度条 */}
            <div style={{
              width: '220px',
              height: '5px',
              backgroundColor: 'rgba(255, 255, 255, 0.18)',
              borderRadius: '3px',
              overflow: 'hidden',
              marginBottom: '9px'
            }}>
              <div style={{
                width: `${progress}%`,
                height: '100%',
                backgroundColor: '#6ee7b7',
                transition: 'width 0.3s ease'
              }} />
            </div>

            {/* 进度百分比 */}
            <span style={{ fontSize: '13px', fontVariantNumeric: 'tabular-nums' }}>{Math.round(progress)}%</span>

            {/* 加载提示 */}
            <div style={{ marginTop: '8px', fontSize: '11.5px', opacity: 0.72 }}>
              {t.viewer.loadingHint}
            </div>
          </div>
        </div>
      )}
      
      {/* ★ 编辑器档的加载指示：顶部 3px 细进度 + 居中阶段胶囊，pointerEvents:none
          ⇒ 骨架一点云上屏（实测 +1.9s）用户就能看到并操作真正在充实的场景。 */}
      {!blockingLoader && loading && (
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 16, pointerEvents: 'none' }}>
          <div style={{ height: 3, background: 'rgba(255,255,255,0.14)' }}>
            <div style={{
              height: '100%',
              width: `${Math.max(4, Math.min(100, progress))}%`,
              backgroundColor: '#6ee7b7',
              transition: 'width 0.3s ease',
            }} />
          </div>
          <div style={{
            position: 'absolute', top: 10, left: '50%', transform: 'translateX(-50%)',
            padding: '3px 10px', borderRadius: 999, fontSize: 11.5, whiteSpace: 'nowrap',
            color: '#fff', background: 'rgba(10,12,20,0.6)', border: '1px solid rgba(255,255,255,0.12)',
          }}>{loadingStageLabel}</div>
        </div>
      )}

      {/* 错误状态 */}
      {error && (
        <div style={{ ...overlayStyle, color: '#ff4444' }}>
          <div>{t.viewer.loadError}: {error}</div>
        </div>
      )}
      
      {/* ✅ 对齐V2：统计信息 */}
      {showStats && modelLoaded && (
        <div style={{
          position: 'absolute',
          bottom: '20px',
          right: '20px',
          color: 'rgba(255,255,255,0.7)',
          fontSize: '11px',
          fontFamily: 'monospace',
          padding: '4px 10px',
          borderRadius: '4px',
          display: 'flex',
          gap: '10px',
          zIndex: 20,
          textShadow: '0 0 6px rgba(0,0,0,0.8)'
        }}>
          <span>3DGS</span>
          <span>FPS: {fps > 0 ? fps : '--'}</span>
        </div>
      )}
      
      {/* ✅ 对齐V2：控制提示（随相机模式动态变化） */}
      {modelLoaded && enableControls && showControlsHint && (
        <div style={{
          position: 'absolute',
          bottom: showCameraToolbar ? '56px' : '20px',
          left: '20px',
          color: 'rgba(255,255,255,0.6)',
          fontSize: '11px',
          padding: '4px 10px',
          borderRadius: '4px',
          display: 'flex',
          gap: '8px',
          zIndex: 20,
          textShadow: '0 0 6px rgba(0,0,0,0.8)'
        }}>
          {cameraUIMode === 'orbit' && (
            <><span>{t.viewer.hintDragRotate}</span><span>·</span><span>{t.viewer.hintScrollZoom}</span><span>·</span><span>{t.viewer.hintClickFocus}</span></>
          )}
          {cameraUIMode === 'fly' && (
            <><span>{t.viewer.hintClickFly}</span><span>·</span><span>{t.viewer.hintDragOrbit}</span><span>·</span><span>{t.viewer.hintScrollSpeed}</span></>
          )}
          {cameraUIMode === 'walk' && (
            <><span>{t.viewer.hintWasdMove}</span><span>·</span><span>{t.viewer.hintDragOrbit}</span><span>·</span><span>{t.viewer.hintShiftBoost}</span></>
          )}
        </div>
      )}
      
      {/* ★ 相机模式工具栏（官方风格） */}
      {showCameraToolbar && modelLoaded && (
        <div style={{
          position: 'absolute',
          bottom: '16px',
          left: '50%',
          transform: 'translateX(-50%)',
          display: 'flex',
          alignItems: 'center',
          gap: '4px',
          padding: '4px 6px',
          background: 'rgba(0,0,0,0.6)',
          borderRadius: '10px',
          backdropFilter: 'blur(12px)',
          zIndex: 30,
          border: '1px solid rgba(255,255,255,0.08)',
        }}>
          {([
            { key: 'orbit' as const, icon: '🔄', label: t.viewer.camOrbit },
            { key: 'fly' as const, icon: '✈', label: t.viewer.camFly },
            { key: 'walk' as const, icon: '🚶', label: t.viewer.camWalk },
          ]).map(({ key, icon, label }) => (
            <button
              key={key}
              onClick={() => {
                cameraModeRef.current = key;
                setCameraUIMode(key);
                const oc = controlsRef.current;
                const fc = flyControlsRef.current;
                if (oc) {
                  // ★ 2026-10-25：同 orbit effect——尊重 enableControls
                  oc.enabled = enableControls && (key === 'orbit' || key === 'fly');
                  oc.autoRotate = key === 'orbit' ? autoRotate : false;
                  oc.enablePan = (key === 'orbit') && enablePan; // ★ D1 契约：pan 只在「orbit + 编辑器开启」时可用（与 :3130 setCameraMode 同款，防展示卡片切模式后 pan 被意外打开）
                }
                if (fc) (fc as any).enabled = key === 'fly' || key === 'walk';
                if (key === 'fly' || key === 'walk') {
                  (fc as any)?.position0?.copy?.(cameraRef.current?.position || new THREE.Vector3());
                }
                if (orbitControllerRef.current?.isActive) orbitControllerRef.current.stop();
                onCameraModeChange?.(key);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '5px 10px',
                border: 'none',
                borderRadius: '7px',
                cursor: 'pointer',
                fontSize: '11px',
                fontWeight: 600,
                color: cameraUIMode === key ? '#fff' : 'rgba(255,255,255,0.5)',
                background: cameraUIMode === key
                  ? 'linear-gradient(135deg, rgba(102,126,234,0.4), rgba(118,75,162,0.4))'
                  : 'transparent',
                transition: 'all 0.2s ease',
                whiteSpace: 'nowrap',
              }}
              title={key === 'orbit' ? `${t.viewer.camOrbit} (1)` : key === 'fly' ? `${t.viewer.camFly} (2)` : `${t.viewer.camWalk} (3)`}
            >
              <span style={{ fontSize: '14px' }}>{icon}</span>
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}

      {/* DEV FPS 已移除（与截图按钮冲突，FPS信息由 3DGS 面板提供） */}
    </div>
  );
});
