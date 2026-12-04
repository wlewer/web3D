/**
 * buildOverlaySpecs —— doc/manifest → OverlaySpec[]（编辑器与展厅**共用同一个构造器**）
 * ============================================================================
 * ★ 为什么必须是"一个函数两个宿主"：像素尺寸、剔除区间、避让参数只要有一端各算一遍，
 *   就会出现「编辑器里正好、展厅里错位」——本仓这类事故已经写过三次注释
 *   （ShowroomPage 的 manifestFromDoc 派生漏字段案）。所以：算一次，两边吃同一份结果。
 *
 * ★ 三条不能破的规则：
 *   ① 世界锚点只走既有真源：composer 侧 `panelWorldAnchor` / `cardWorldAnchor`，
 *      manifest 侧服务端已派生的 `worldAnchor`。**这里绝不重算变换链**。
 *   ② surface↔overlay 所见即所得：面板的米制宽在**参考机位距离**下用 `pxPerMeter`
 *      折成像素，切模式时同一距离下看起来一样大。
 *   ③ 同一面板两条路永不同时激活：解析成 surface 的面板 `active:false`（3D 贴片 owns 它），
 *      解析成 overlay 的才进 DOM；卡片只有 overlay 一条路，恒 `active:true`。
 *
 * @date 2026-11-07
 */
import type {
  OverlayAnchor9,
  OverlayKind,
  OverlayOcclusion,
  OverlayPlacement,
  OverlaySpec,
} from './types';
import { metersToPx } from './project';
import { CARD_REGISTRY, type OverlayCardField, type OverlayCardState } from './cardRegistry';
import {
  cardWorldAnchor,
  panelWorldAnchor,
  type OverlaySettings,
  type SceneCard,
  type SceneInstance,
  type ScenePanel,
  type ScenePanelComponent,
} from '@/admin/modules/scene-composer/types';
import type { ManifestCard, ManifestPanel } from '@/showroom/manifestClient';

/** 剔除上限兜底（与 `sanitizeCards` 的 distanceDisplay 上域同值） */
const FAR_MAX = 5000;
const DEFAULT_PADDING_PX = 8;
/** 卡片/面板一律中心锚定：SceneCard 模型里还没有九点字段，这里不自造 */
const DEFAULT_ANCHOR9: OverlayAnchor9 = 'center';

/**
 * 面板组件 → overlay 可渲染的卡片 kind。
 * ★ **故意不含 image / video**：本期 DOM 侧没有媒体卡（贴片那一路有视频进度条、
 *   声音近场滞回，DOM 重做一遍就是第二真源）。因此这两族**恒走 surface**，
 *   即使作者把全局模式设成 overlay 也不下沉——否则画面直接空一块，比"没变"更糟。
 */
const PANEL_OVERLAY_KIND: Partial<Record<ScenePanelComponent, OverlayKind>> = {
  // ★ 网页面板：DOM 侧画 iframe（不画卡片），kind 只是"外壳尺寸口径"的占位
  web: 'text',
  kpi: 'kpi',
  line: 'kpi',
  status: 'entity',
  table: 'table',
  sign: 'text',
};

/** auto 规则：活数据/可交互族 → overlay；媒体与静态牌 → surface（贴片可遮挡、可进截图） */
const AUTO_OVERLAY: readonly ScenePanelComponent[] = ['kpi', 'line', 'status', 'table', 'web'];
/** 看板族才吃 `panelCullM`（与 panelSurfaceRenderer 一致：海报/视频是物理内容，永不剔除） */
const CULLED_COMPONENTS: readonly ScenePanelComponent[] = ['kpi', 'line', 'status', 'table', 'web'];

/**
 * 设计分辨率兜底（view 缺省时用）：**镜像** `panelSurfaceRenderer.ts:79` 的 DESIGN 表。
 * 那张表没有导出，本期也不许为它去改渲染器文件；改比例要同步两处（已在报告里登记）。
 */
const PANEL_DESIGN_PX: Record<ScenePanelComponent, { w: number; h: number }> = {
  kpi: { w: 528, h: 320 },
  line: { w: 512, h: 288 },
  status: { w: 288, h: 352 },
  table: { w: 480, h: 320 },
  image: { w: 480, h: 300 },
  video: { w: 512, h: 288 },
  sign: { w: 480, h: 300 },
  web: { w: 960, h: 540 },   // 16:9 网页（真·网页按 16:9 排版最常见）
};

/** surface(米) ↔ overlay(像素) 的换算上下文：由宿主在**构建时**快照一次（不是每帧） */
export interface OverlayBuildView {
  fovDeg: number;
  viewportHPx: number;
  /** 参考机位（世界坐标）：面板像素按「它到参考机位的距离」折算 */
  camPos?: [number, number, number];
}

/** 展签/子标注的悬浮层来源：锚点必须**已由宿主解析成世界坐标**（本函数不碰变换链） */
export interface OverlayNoteSource {
  id: string;
  worldAnchor: [number, number, number];
  title?: string | null;
  text?: string | null;
  instanceId?: string | null;
}

export interface BuildOverlaySpecsInput {
  /** 编辑器侧（doc.panels）：锚点在这里经 `panelWorldAnchor` 解析 */
  panels?: ScenePanel[];
  /** 编辑器侧（doc.data.cards）：锚点在这里经 `cardWorldAnchor` 解析 */
  cards?: SceneCard[];
  /** 编辑器侧解析锚点所需的实例数组 */
  instances?: SceneInstance[];
  /** 编辑器/展厅侧的展签（锚点须已解析） */
  notes?: OverlayNoteSource[];
  /** 展厅侧（manifest.panels）：worldAnchor 服务端已派生，不再算一遍 */
  manifestPanels?: ManifestPanel[];
  /** 展厅侧（manifest.cards） */
  manifestCards?: ManifestCard[];
  /** 渲染模式等场景级设置（`doc.data.overlay` / `manifest.overlay` 同源） */
  overlaySettings?: OverlaySettings | null;
  /** 看板剔除阈值（米；0 = 不剔除） */
  cullM?: number;
  /** 米→像素换算上下文；缺省则面板用设计分辨率兜底 */
  view?: OverlayBuildView;
  /** 状态胶囊文案（编辑器给「编辑态」；展厅 M3 按帧给「实时 / 演示数据 / 数据已过期」） */
  stateBadge?: string;
  /** 宿主裁剪（如作业空间 showPanels/showCards 过滤）：返回 false 的 spec 根本不产出 */
  modeFilter?: (spec: OverlaySpec) => boolean;
}

/**
 * 面板渲染模式解析。
 * ★ `panelMode` 缺省必须是 surface：已发布旧场景没有这个键，默认值一改就是全量视觉变更。
 */
export function resolvePanelRenderMode(
  component: ScenePanelComponent,
  panelMode: OverlaySettings['panelMode'],
  panelRenderMode?: 'surface' | 'overlay' | 'auto' | null,
): 'surface' | 'overlay' {
  // ★ 网页面板只能走 DOM 浮层（iframe 没有"纹理"这条路）—— 显式覆盖也不下沉
  if (component === 'web') return 'overlay';
  // 贴片专属组件（图片/视频）没有对应卡片类型 → 无论怎么配都只能走贴片
  if (PANEL_OVERLAY_KIND[component] === undefined) return 'surface';
  // ★ 面板级覆盖优先于全局：显式 surface/overlay 直接生效；'auto'/缺省才看全局
  if (panelRenderMode === 'surface') return 'surface';
  if (panelRenderMode === 'overlay') return 'overlay';
  const mode = panelMode ?? 'surface';
  if (mode === 'surface') return 'surface';
  if (mode === 'overlay') return 'overlay';
  return AUTO_OVERLAY.includes(component) ? 'overlay' : 'surface';
}

const clampPx = (v: number): number => Math.max(24, Math.min(1200, Math.round(v)));

function fieldsOf(binding: { fields?: Array<{ label: string; unit?: string }> } | undefined): OverlayCardField[] {
  return (binding?.fields ?? []).map((f) => ({ label: f.label, ...(f.unit ? { unit: f.unit } : {}) }));
}

/** 面板米制宽 → 恒定像素盒（同一距离下与贴片同尺寸 = 所见即所得） */
function panelSizePx(
  component: ScenePanelComponent,
  sizeM: { w: number; h: number },
  view: OverlayBuildView | undefined,
  anchor: [number, number, number],
): { w: number; h: number } {
  const design = PANEL_DESIGN_PX[component];
  const aspect = design.h / design.w;
  if (!view || !view.camPos || !(sizeM.w > 0)) return design;
  const [cx, cy, cz] = view.camPos;
  const dist = Math.hypot(anchor[0] - cx, anchor[1] - cy, anchor[2] - cz);
  const w = metersToPx(view.fovDeg, view.viewportHPx, dist, sizeM.w);
  if (!(w > 0)) return design;
  return { w: clampPx(w), h: clampPx(w * aspect) };
}

interface PanelSpecParts {
  id: string;
  component: ScenePanelComponent;
  title?: string | null;
  text?: string | null;
  instanceId?: string | null;
  anchor: [number, number, number];
  sizeM: { w: number; h: number };
  fields: OverlayCardField[];
  /** 逐面板渲染方式（manifest 侧同名字段；缺省 = 跟随全局） */
  renderMode?: 'surface' | 'overlay' | 'auto' | null;
  /** 网页面板的地址（component='web' 时有效） */
  webUrl?: string;
}

function panelSpec(p: PanelSpecParts, panelMode: OverlaySettings['panelMode'], cullFar: number, view?: OverlayBuildView, badge?: string): OverlaySpec {
  const kind = PANEL_OVERLAY_KIND[p.component] ?? 'text';
  const mode = resolvePanelRenderMode(p.component, panelMode, p.renderMode);
  const def = CARD_REGISTRY[kind];
  const sizePx = panelSizePx(p.component, p.sizeM, view, p.anchor);
  const state: OverlayCardState = {
    ...(p.title ? { title: p.title } : {}),
    ...(p.text ? { text: p.text } : {}),
    fields: p.fields,
    ...(badge ? { badge } : {}),
  };
  return {
    id: p.id,
    tier: 'panel',
    kind,
    anchor: p.anchor,
    anchor9: DEFAULT_ANCHOR9,
    // DOM 卡永远面向观察者：贴片那套 rotationY 法向在这里没有对应物（placement 只描述屏幕行为）
    placement: 'billboard',
    occlusion: 'dim',
    sizePx,
    // ★ 网页面板不允许被避让折叠/隐藏：网页不能"缩成一条"，它会直接消失不可用。
    //   允许它叠在其他卡上（浏览器窗口本来就浮在最上层），优先级给高。
    collapsedHPx: p.component === 'web' ? sizePx.h : def.collapsedHPx,
    priority: p.component === 'web' ? 100 : def.defaultPriority,
    offsetPx: [0, 0],
    distanceDisplay: [0, CULLED_COMPONENTS.includes(p.component) ? cullFar : FAR_MAX],
    allowOverlap: p.component === 'web',
    ignorePlacement: false,
    paddingPx: DEFAULT_PADDING_PX,
    instanceId: p.instanceId ?? null,
    ...(p.component === 'web' && p.webUrl ? { webUrl: p.webUrl } : {}),
    state,
    frame: null,
    active: mode === 'overlay',
  };
}

interface CardSpecParts {
  id: string;
  kind: OverlayKind;
  title?: string | null;
  text?: string | null;
  unit?: string | null;
  instanceId?: string | null;
  anchor: [number, number, number];
  priority?: number;
  placement?: OverlayPlacement;
  occlusion?: OverlayOcclusion;
  offsetPx?: [number, number];
  /** ★ 2026-11-26 世界轴偏移（优先于 offsetPx；见 overlay/types.ts） */
  offsetWorld?: [number, number, number] | null;
  distanceDisplay?: [number, number];
  allowOverlap?: boolean;
  ignorePlacement?: boolean;
  paddingPx?: number;
  content?: SceneCard['content'] | null;
  /** 卡片自带像素尺寸；缺失/脏值回注册表默认（面板才走米→像素换算） */
  sizePx?: { w: number; h: number } | null;
  /** ★ 2026-11-10 自定义版式令牌（缺省 = 历史样式） */
  layout?: import('@/showroom/panelLayout').PanelLayout | null;
  fields: OverlayCardField[];
}

function cardSpec(c: CardSpecParts, badge?: string): OverlaySpec | null {
  const def = CARD_REGISTRY[c.kind];
  // 未知 kind（后端先加了 kind / 旧快照脏值）直接丢：渲染层没有它的外壳，留着就是白盒
  if (!def) return null;
  const state: OverlayCardState = {
    ...(c.title ? { title: c.title } : {}),
    ...(c.text ? { text: c.text } : {}),
    ...(c.unit ? { unit: c.unit } : {}),
    fields: c.fields,
    ...(c.content ? { content: c.content } : {}),
    ...(c.layout ? { layout: c.layout } : {}),
    ...(badge ? { badge } : {}),
  };
  return {
    id: c.id,
    tier: 'card',
    kind: c.kind,
    anchor: c.anchor,
    anchor9: DEFAULT_ANCHOR9,
    placement: c.placement ?? 'billboard',
    occlusion: c.occlusion ?? 'dim',
    sizePx: {
      w: clampPx(c.sizePx?.w ?? def.defaultSizePx.w),
      h: clampPx(c.sizePx?.h ?? def.defaultSizePx.h),
    },
    collapsedHPx: def.collapsedHPx,
    priority: c.priority ?? def.defaultPriority,
    offsetPx: c.offsetPx ?? [0, 0],
    offsetWorld: c.offsetWorld ?? null,
    // 卡片自带区间优先；没配则**不跟看板阈值走**（cullM 语义是"看板剔除"，
    // 参考帧那几十个温度圆牌在近处远处都要在场，密度由避让而不是剔除控制）
    distanceDisplay: c.distanceDisplay ?? [0, FAR_MAX],
    allowOverlap: c.allowOverlap ?? false,
    ignorePlacement: c.ignorePlacement ?? false,
    paddingPx: c.paddingPx ?? DEFAULT_PADDING_PX,
    instanceId: c.instanceId ?? null,
    state,
    frame: null,
    // 卡片只有 overlay 一条路（不吃纹理）
    active: true,
  };
}

export function buildOverlaySpecs(input: BuildOverlaySpecsInput = {}): OverlaySpec[] {
  const instances = input.instances ?? [];
  const panelMode = input.overlaySettings?.panelMode;
  const cullFar = input.cullM && input.cullM > 0 ? input.cullM : FAR_MAX;
  const view = input.view;
  const badge = input.stateBadge;
  const out: OverlaySpec[] = [];

  for (const p of input.panels ?? []) {
    out.push(panelSpec({
      id: p.id,
      component: p.component,
      title: p.title,
      text: p.text,
      instanceId: p.instanceId,
      anchor: panelWorldAnchor(p, instances),
      sizeM: p.size,
      fields: fieldsOf(p.binding),
      renderMode: p.renderMode ?? null,
      webUrl: p.binding?.resource,
    }, panelMode, cullFar, view, badge));
  }
  for (const p of input.manifestPanels ?? []) {
    out.push(panelSpec({
      id: p.id,
      component: p.component,
      title: p.title,
      text: p.text,
      instanceId: p.instanceId,
      anchor: p.worldAnchor,
      sizeM: p.size,
      fields: fieldsOf(p.binding),
      // ★ 2026-11-22 与 doc 分支同口径：逐面板 renderMode 必须透传，否则 manifest 里
      //   sign=屏幕浮层 的面板在此被 resolve 成 surface → active:false → 展厅静默消失。
      renderMode: p.renderMode ?? null,
      webUrl: p.binding?.resource,
    }, panelMode, cullFar, view, badge));
  }

  for (const c of input.cards ?? []) {
    const s = cardSpec({
      ...c,
      anchor: cardWorldAnchor(c, instances),
      fields: fieldsOf(c.binding),
    }, badge);
    if (s) out.push(s);
  }
  for (const c of input.manifestCards ?? []) {
    const s = cardSpec({
      ...c,
      anchor: c.worldAnchor,
      fields: fieldsOf(c.binding),
    }, badge);
    if (s) out.push(s);
  }

  for (const n of input.notes ?? []) {
    const s = cardSpec({
      id: n.id,
      kind: 'text',
      title: n.title,
      text: n.text,
      instanceId: n.instanceId ?? null,
      anchor: n.worldAnchor,
      fields: [],
    }, badge);
    if (s) out.push(s);
  }

  return input.modeFilter ? out.filter(input.modeFilter) : out;
}
