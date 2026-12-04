/**
 * overlay —— 世界坐标 → 屏幕空间 2D 悬浮层的共享内核（2026-11-07 M1）
 * ============================================================================
 * 参考素材：docs/mage-UI/数字孪生-抽帧/raw_frames（214 帧数字孪生作业界面）。
 * 那些画面里的数据卡是**恒定像素、字永远清晰、可点页签/翻页/搜索**的 ——
 * 这是 DOM 的物理特性，WebGL 贴片（CanvasTexture）做不到；反之贴片能进截图、
 * 能被几何遮挡。所以本内核与既有 3D 贴片是**双轨**，不是替代关系。
 *
 * 为什么新建目录而不是复用现成的三份投影实现（诚实交代）：
 *   · `scene-composer/hooks/useHotspotProjection.ts` —— 闸门最好（空闲跳过 + 30fps 上限），
 *     但每帧 `setPositions` 写 React state；
 *   · `showroom/ScenePanelLayer.tsx` —— 无闸门、每帧 setState、`scale=clamp(4/dist)`
 *     把字缩到不可读，且文件自述"已被真 3D 层取代"（已删除）；
 *   · `components/3d/annotations/AnnotationLayer.tsx` —— 写法最成熟（直接改 el.style），
 *     但绑死标注编辑器的 zustand store 与 model_annotations 持久化，不能进展厅包体。
 *   本内核**抄它的写法、抄它的闸门、不抄它的依赖**，并把四份数学收敛成一份
 *   （`project.ts`），后续 annotations 模块也应收敛到这里。
 *
 * 术语刻意照抄业界标准，不自造词：
 *   · 避让：Mapbox/MapLibre symbol 图层（`symbol-sort-key` / `*-allow-overlap` /
 *     `*-ignore-placement` / `*-padding`）与 OpenLayers `declutter` + `priority`
 *   · 距离显隐：Cesium `distanceDisplayCondition` / `translucencyByDistance`
 *   · 遮挡三档：@react-three/drei `<Html occlude>`（raycast / 指定物体 / depth blending）
 *   · 九点锚定：Google Maps OverlayView 的 anchor 语义
 *
 * @date 2026-11-07
 */
import type { Box3, Camera } from 'three';
import type { SceneCardKind } from '@/admin/modules/scene-composer/types';

/** 悬浮层可渲染的卡片语义（与 scene-composer 的 SceneCardKind 同源，不另列一份） */
export type OverlayKind = SceneCardKind;

/** 元素层级：panel=重型面板（可与 3D 贴片二选一）；card=轻量卡（只有本层一条路） */
export type OverlayTier = 'panel' | 'card';

/** 九点锚定（照 Google Maps OverlayView：定位点决定 transform 偏移，避免"卡压住锚点"） */
export type OverlayAnchor9 =
  | 'center' | 'top' | 'bottom' | 'left' | 'right'
  | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/**
 * 定位模式。
 *   world       = 按世界朝向摆（贴墙面板；出屏即消失）
 *   billboard   = 恒定面向观察者（参考帧的"信息就近呈现"）
 *   screen-edge = 出屏时贴屏幕边缘并拉引线（参考帧左侧那排跟随式设备列表）
 */
export type OverlayPlacement = 'world' | 'billboard' | 'screen-edge';

/**
 * 遮挡策略（★ 只能对**真实网格/包围盒**生效，见 occlusion.ts 的边界说明）：
 *   none = 永不淡化（告警/必达信息）
 *   dim  = 被挡降到 0.25（缺省；硬隐藏会让人以为卡坏了）
 *   hide = 被挡直接收起
 */
export type OverlayOcclusion = 'none' | 'dim' | 'hide';

/** 避让结果档位（内核每帧写成 class，不进 React state） */
export type OverlayTier2 = 'expanded' | 'collapsed' | 'faded' | 'hidden';

/**
 * 投影后的单元素状态（内核内部用；不暴露给 React）。
 * `x/y` 是**容器左上角**为原点的 CSS 像素。
 */
export interface ProjectedState {
  /** 盒左上角（已含九点偏移与 offsetPx） */
  x: number;
  y: number;
  /** ★ 锚点的原始投影位置（引线必须从这里起 —— 若用盒角当锚点，贴边后引线会指不回设备） */
  ax: number;
  ay: number;
  /** 是否在相机前方（否则淡显，不硬隐藏） */
  inFront: boolean;
  /** 视口内（含边距） */
  inViewport: boolean;
  /** 距离（米） */
  distM: number;
  /** 被真实几何挡住 */
  occluded: boolean;
  /** 避让档位 */
  tier: OverlayTier2;
  /** 最终是否出 DOM（= 上面几项的合取，内核唯一出口） */
  show: boolean;
}

/**
 * 悬浮层规格：编辑器与展厅**共用同一个构造器**（buildOverlaySpecs.ts），
 * 否则两边算出的像素尺寸/剔除结果必然对不上，"编辑器里好看、展厅里错位"就是这么来的。
 */
export interface OverlaySpec {
  id: string;
  tier: OverlayTier;
  kind: OverlayKind;
  /**
   * ★ 网页面板（component='web'）：有值即渲染 iframe，kind 只用来决定外壳尺寸口径。
   *   放进 spec 而不是 registry：web 不是"卡片"语义，不该污染 SceneCardKind 三方契约。
   */
  webUrl?: string;
  /** 世界坐标锚点（★ 已由 panelWorldAnchor / manifest.worldAnchor 预解析，内核不再算坐标链） */
  anchor: [number, number, number];
  anchor9: OverlayAnchor9;
  placement: OverlayPlacement;
  occlusion: OverlayOcclusion;
  /** 恒定像素尺寸（不随距离缩放 —— 这是"字永远清晰"的根） */
  sizePx: { w: number; h: number };
  /** 折叠态高度（避让用；0 = 该卡不允许折叠） */
  collapsedHPx: number;
  /** 避让优先级（照 Mapbox symbol-sort-key；越大越先占位） */
  priority: number;
  /** 屏幕偏移（★ 2026-11-14 起为**世界米**偏移，渲染端随视深缩放 —— 钉在模型锚点旁，镜头拉远不漂移） */
  offsetPx: [number, number];
  /**
   * ★ 2026-11-26 世界轴偏移（场景单位·米）：卡片中心 = anchor + 本向量。
   *   存在即优先于 offsetPx —— offsetPx 是屏幕轴偏移，镜头一转方向就跟着转（卡片绕圆点摆）；
   *   本字段让卡片钉在模型的同一侧（"固定贴墙"）。
   */
  offsetWorld?: [number, number, number] | null;
  /** 距离显隐区间（米），照 Cesium distanceDisplayCondition */
  distanceDisplay: [number, number];
  /** 远端透明度（照 Cesium translucencyByDistance：只改透明度，绝不改字号） */
  translucencyByDistance?: [number, number];
  allowOverlap: boolean;
  ignorePlacement: boolean;
  paddingPx: number;
  /** 宿主实例（遮挡归属排除 + 点击定位设备） */
  instanceId?: string | null;
  /** 渲染内容（kind 专属静态内容） */
  state: unknown;
  /** 活数据帧（展厅注入；编辑器注入示意值） */
  frame?: Record<string, unknown> | null;
  /** 是否参与本帧投影（false = 当前渲染模式走 3D 贴片，不占 DOM） */
  active: boolean;
}

/** 内核宿主需要提供的最小能力（不依赖任何 store，编辑器/展厅各自注入） */
export interface OverlayHost {
  /**
   * 相机（未就绪返回 null，内核静默跳过该帧）。
   * ★ 这里**必须**是 three 的真实相机而不是自描述的字段子集：投影要走
   *   `Vector3.project(camera)`，自己另写一份投影矩阵就是第五份实现，
   *   而"多份实现各算各的"正是本内核要终结的问题。
   */
  getCamera: () => Camera | null;
  /** 承载 DOM 的容器（尺寸基准） */
  getContainer: () => HTMLElement | null;
  /**
   * ★ 2026-11-26 操控性能：容器尺寸缓存（宽/高即可，容器是坐标原点，left/top 不参与投影）。
   *   内核每 tick 都要它；直接 getBoundingClientRect 会在拖拽期反复触发样式/布局计算。
   *   宿主用 ResizeObserver 维护；缺省则回退到 getBoundingClientRect（行为不变）。
   */
  getContainerRect?: () => { width: number; height: number } | null;
  /** 规格表（引用变化即重建节点集合） */
  getSpecs: () => OverlaySpec[];
  /** 元素表：id → 根节点（由 React 渲染后回填 ref） */
  getElement: (id: string) => HTMLElement | null;
  /** 遮挡盒（可选；不提供 = 关闭遮挡检测，行为回退为"永不淡化"） */
  getOccluders?: () => Array<{ id: string; box: Box3 }>;
  /** 每帧节流上限（默认 30fps；DOM 卡不需要渲染帧率） */
  maxFps?: number;
  /** ★ 拖拽瞬态：某节点临时屏幕偏移（px），不写文档、不触发 React（60fps 跟手） */
  getDragOffsetPx?: (id: string) => [number, number] | null;
  /** ★ 是否处于瞬态拖拽：为 true 时跳过节流/空闲跳过，每 rAF 都算 */
  isTransientActive?: () => boolean;
  /** 空闲重检间隔（默认 2000ms：相机与视口都没变时只在此间隔后重算一次） */
  idleRerunMs?: number;
  /** 同屏最多完整展开几个（来自 `doc.data.overlay.maxExpanded`；缺省 6） */
  maxExpanded?: number;
  /**
   * 关掉避让（来自 `doc.data.overlay.declutter === false`）。
   * ★ 为什么要在 Host 上开这个口子：作者明确要"一个都别藏"时，
   *   没有这条通道，`declutter()` 的 `disabled` 参数就是死代码——设置项看着存在，改了没用。
   */
  declutterDisabled?: boolean;
}

/** 内核每帧统计（?scdiag=1 与性能探针读这里，"快不快"必须可查而不是靠说） */
export interface OverlayKernelStats {
  ticks: number;
  skippedIdle: number;
  lastTickMs: number;
  p95TickMs: number;
  projected: number;
  culled: number;
  occlusionChecks: number;
  /** 最近一次全量投影的相机键（诊断用） */
  camKey: string;
}
