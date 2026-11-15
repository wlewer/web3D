/**
 * annotationTypeSchema - 标注类型 Schema 注册表（插件化钥匙，Phase 1）
 *
 * ★ 设计：一份 Schema 贯通六件事——工具按钮 / 属性面板分组 / 数据绑定字段 /
 *   渲染器 / 默认值 / 绘制流程（flow）。注册一个标注类型 = 一个自包含插件，
 *   store/面板/工具栏/快捷键零改动（对齐《标注编辑器插件化设计方案-v1.0》§2）。
 *
 * ★ 消费点：
 *   - editorStore.placeAnnotationAt  → schema.defaults + schema.onCreate（替代硬编码默认值/if 链）
 *   - editorStore.handleDrawPoint / completeDraw → schema.flow + schema.onCreate
 *   - LeftToolbar / _handleShortcut  → schema.tool（icon/label/shortcut）
 *   - PropertiesPanel                → schema.propertyGroups（替代手写 PROP_GROUPS）
 *   - registry.ts 渲染器             → schema.renderer 随注册一并注册
 *
 * @date 2026-08-25（Phase 1 · Schema 统一）
 */
import type { FieldDef } from './FieldRenderer';
import type { AnnotationRenderer } from './registry';
import { registerAnnotationRenderer } from './registry';
import type { AnnotationType, ExtendedAnnotation, ToolType } from './editor/editorTypes';
import { measureRenderer, shapeRenderer, hazardRenderer } from './renderers/geometryRenderers';
import { screenRenderer } from './renderers/screenRenderer';

/** 工具交互流程（对齐编辑器交互状态机 §4） */
export type AnnotationFlow = 'select' | 'pick-two-step' | 'draw-2' | 'draw-vertices';

/** onCreate 上下文：绘制/拾取到的点集 + 法线 + 序号 + 语言 */
export interface AnnotationCreateContext {
  points: [number, number, number][];
  pendingNormal?: [number, number, number] | null;
  seq: number;
  isZh: boolean;
}

/** 属性面板分组（复用 FieldRenderer 的 FieldDef） */
export interface PropertyGroup {
  id: string;
  icon: string;
  titleZh: string;
  titleEn: string;
  defaultOpen?: boolean;
  fields: FieldDef[];
}

/** 标注类型 Schema（插件化钥匙） */
export interface AnnotationTypeSchema {
  type: AnnotationType;
  tool: {
    icon: string;
    labelZh: string;
    labelEn: string;
    /** 快捷键小写（参与 _handleShortcut 的 toolMap） */
    shortcut: string;
    defaultType: AnnotationType;
  };
  /** 右侧属性面板分组（缺省回退 BASE_PROPERTY_GROUPS） */
  propertyGroups?: PropertyGroup[];
  /** 数据绑定可视化配置字段（P3 供「数据」Tab 生成表单） */
  bindingFields?: FieldDef[];
  /** 渲染器（随注册一并 registerAnnotationRenderer；缺省走内置 pin/rect） */
  renderer?: AnnotationRenderer;
  /** 新建标注默认值（替代 DEFAULT_TOOL_DEFAULTS 的硬编码应用链） */
  defaults?: Record<string, any>;
  /** 工具交互流程 */
  flow: AnnotationFlow;
  /**
   * 类型专属创建逻辑（在 placeAnnotationAt 内统一调用）：
   * 返回的字段会合并进新标注，优先级低于调用方 patch、高于 defaults。
   * 例：measure 算欧氏距离、rect 算 corners、text 补 richContent/decorBg。
   */
  onCreate?: (ctx: AnnotationCreateContext) => Partial<ExtendedAnnotation>;
  /** 锚点计算（draw-2/vertices 用）；缺省：2 点取中点、多点取质心 */
  anchor?: (points: [number, number, number][]) => [number, number, number];
}

/* ============ 注册表（单例） ============ */

const registry = new Map<string, AnnotationTypeSchema>();

export function registerAnnotationType(schema: AnnotationTypeSchema): void {
  registry.set(schema.type, schema);
  if (schema.renderer) registerAnnotationRenderer(schema.renderer);
}

export function getAnnotationType(type?: string): AnnotationTypeSchema | undefined {
  if (!type) return undefined;
  return registry.get(type);
}

export function listAnnotationTypes(): AnnotationTypeSchema[] {
  return Array.from(registry.values());
}

export function getAnnotationFlow(type?: string): AnnotationFlow | undefined {
  return type ? registry.get(type)?.flow : undefined;
}

/** 由 schema.tool.shortcut 生成快捷键 map（select 为内置浏览工具） */
export function buildToolShortcutMap(): Record<string, ToolType> {
  const map: Record<string, ToolType> = { v: 'select', l: 'layer' };
  for (const sc of registry.values()) {
    if (sc.tool?.shortcut) map[sc.tool.shortcut.toLowerCase()] = sc.type as ToolType;
  }
  return map;
}

/** 默认标题：`${label} ${seq}`（与旧 defaultAnnotationTitle 语义一致） */
export function annotationDefaultTitle(type: string, seq: number, isZh: boolean): string {
  const sc = getAnnotationType(type);
  const label = sc ? (isZh ? sc.tool.labelZh : sc.tool.labelEn) : isZh ? '标注' : 'Pin';
  return `${label} ${seq}`;
}

/** 锚点：schema.anchor 优先；draw-2 中点 / vertices 质心 */
export function anchorFor(
  schema: AnnotationTypeSchema | undefined,
  points: [number, number, number][],
): [number, number, number] {
  if (schema?.anchor) return schema.anchor(points);
  if (points.length === 2) return midPoint(points[0], points[1]);
  return centroidOf(points);
}

/** 合并 schema.defaults（跳过 undefined 与空串，保留 0/false） */
export function resolveTypeDefaults(type: string, runtime: Record<string, any> | undefined): Record<string, any> {
  const merged = { ...(getAnnotationType(type)?.defaults ?? {}), ...(runtime ?? {}) };
  const out: Record<string, any> = {};
  Object.entries(merged).forEach(([k, v]) => {
    if (v !== undefined && v !== '') out[k] = v;
  });
  return out;
}

/* ============ 几何工具（与 editorStore 语义一致） ============ */

const midPoint = (a: [number, number, number], b: [number, number, number]): [number, number, number] =>
  [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

const distBetween = (a: [number, number, number], b: [number, number, number]): number =>
  Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);

const centroidOf = (pts: [number, number, number][]): [number, number, number] => {
  if (pts.length === 0) return [0, 0, 0];
  const sum = pts.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]);
  return [sum[0] / pts.length, sum[1] / pts.length, sum[2] / pts.length];
};

/* ============ 基础属性分组（迁移自 PropertiesPanel 的 PROP_GROUPS） ============ */

/** 内容组（与标注类型无关，全类型共用） */
const CONTENT_GROUP: PropertyGroup = {
  id: 'content', icon: '📝', titleZh: '内容', titleEn: 'Content', defaultOpen: true,
  fields: [
    { key: 'title', type: 'text', labelZh: '标题', labelEn: 'Title' },
    { key: 'subtitle', type: 'text', labelZh: '副标题', labelEn: 'Subtitle' },
    { key: 'description', type: 'text', labelZh: '描述', labelEn: 'Description' },
  ],
};

/** 可见性与锁定（规范 §2.2：归「高级」Tab——它是状态/约束，不是外观） */
const VISIBILITY_GROUP: PropertyGroup = {
  id: 'visibility', icon: '👁', titleZh: '可见性与行为', titleEn: 'Visibility & Behavior', defaultOpen: false,
  fields: [
    { key: 'visible', type: 'toggle', labelZh: '可见', labelEn: 'Visible', defaultValue: true },
    { key: 'locked', type: 'toggle', labelZh: '锁定', labelEn: 'Locked', defaultValue: false },
    { key: 'alwaysVisible', type: 'toggle', labelZh: '始终显示（穿透墙体）', labelEn: 'Always Visible (X-Ray)', defaultValue: false },
  ],
};

/** 范围 LOD（单位显式：米；违 L5 即缺陷） */
const LOD_GROUP: PropertyGroup = {
  id: 'lod', icon: '📏', titleZh: '范围 LOD', titleEn: 'Range LOD', defaultOpen: false,
  fields: [
    { key: 'minDist', type: 'number', labelZh: '最小距离', labelEn: 'Min Distance', min: 0, step: 0.5, unit: 'm' },
    { key: 'maxDist', type: 'number', labelZh: '最大距离', labelEn: 'Max Distance', min: 0, step: 1, unit: 'm' },
  ],
};

/** 层级 */
const HIERARCHY_GROUP: PropertyGroup = {
  id: 'hierarchy', icon: '🏷', titleZh: '层级与绑定', titleEn: 'Hierarchy & Binding', defaultOpen: false,
  fields: [
    /**
     * ★ level：会在「标注列表」以 L0~L5 徽标显示，属**真实可见**的分层语义。
     * ★ parentId 已移除（第 22 轮）：编辑器没有父子成组行为，
     *   留一个文本框让用户填却毫无效果，只会被当成"坏了的功能"。
     *   （历史数据里的 parentId 字段仍然保留，不会丢。）
     */
    { key: 'level', type: 'number', labelZh: '层级 L', labelEn: 'Level', min: 0, max: 5, step: 1 },
  ],
};

/* ---- 通用外观字段片段（各类型按需组合，违 L1「一个 Tab 一种语义」即缺陷） ---- */

const F_COLOR: FieldDef = { key: 'color', type: 'color', labelZh: '颜色', labelEn: 'Color', defaultValue: '#3b82f6' };
const F_OPACITY: FieldDef = { key: 'opacity', type: 'number', labelZh: '不透明度', labelEn: 'Opacity', min: 0.1, max: 1, step: 0.05, defaultValue: 1 };
const F_ANIMATION: FieldDef = {
  key: 'animation', type: 'select', labelZh: '动画', labelEn: 'Animation',
  options: [
    { value: 'none', labelZh: '无', labelEn: 'None' },
    { value: 'pulse', labelZh: '脉冲', labelEn: 'Pulse' },
    { value: 'breathe', labelZh: '呼吸', labelEn: 'Breathe' },
    { value: 'flash', labelZh: '闪烁', labelEn: 'Flash' },
  ],
};
/** 标记尺寸：**仅屏幕像素语义**（规范 L6：3D 数据屏不得复用它） */
const F_MARKER_SIZE: FieldDef = { key: 'size', type: 'number', labelZh: '标记大小', labelEn: 'Marker Size', min: 8, max: 64, step: 1, unit: 'px', defaultValue: 24 };
const F_MEDIA_ORIENTATION: FieldDef = {
  key: 'mediaOrientation', type: 'select', labelZh: '媒体朝向', labelEn: 'Media Orientation',
  defaultValue: 'billboard',
  options: [
    { value: 'wall', labelZh: '贴墙(法线)', labelEn: 'Wall (normal)' },
    { value: 'billboard', labelZh: '广告牌(面向相机)', labelEn: 'Billboard' },
    { value: 'vertical', labelZh: '竖直', labelEn: 'Vertical' },
  ],
};


/**
 * 按类型组合属性分组（★ P0-4）
 *
 * 背景：原实现 8 类标注**全部** `propertyGroups: BASE_PROPERTY_GROUPS`，
 * 导致每类的"灵魂参数"（测距单位、区域填充、标牌字号…）**只在 `defaults` 里、面板无字段**
 * → 用户**根本改不了**（规范 §2.1 的 E6、L3）。
 * 现改为按类型组装：`内容 + 类型专属外观 + 可见性 + LOD + 层级`。
 * 所有暴露的键**都是渲染器已在消费的字段**（即 `defaults` 中已有者），不发明无消费方的字段。
 */
function groupsFor(appearanceFields: FieldDef[]): PropertyGroup[] {
  return [
    CONTENT_GROUP,
    { id: 'appearance', icon: '🎨', titleZh: '外观', titleEn: 'Appearance', defaultOpen: true, fields: appearanceFields },
    VISIBILITY_GROUP,
    LOD_GROUP,
    HIERARCHY_GROUP,
  ];
}

/** 通用外观（所有类型的基础项） */
const BASE_APPEARANCE: FieldDef[] = [F_COLOR, F_OPACITY, F_ANIMATION];

/**
 * 兼容导出：不带类型信息的基础分组（供 `PropertiesPanel` / `ToolSettingsPanel` 兜底）。
 * 注意：**具体类型应使用各自 `propertyGroups`**，此常量仅作 schema 缺失时的降级。
 */
export const BASE_PROPERTY_GROUPS: PropertyGroup[] = groupsFor([
  ...BASE_APPEARANCE, F_MARKER_SIZE, F_MEDIA_ORIENTATION,
]);

/* ============ 数据绑定配置基础字段（Phase 3 · 属性面板「数据」组由它生成） ============ */

export const BASE_BINDING_FIELDS: FieldDef[] = [
  {
    key: 'source', type: 'select', labelZh: '数据源', labelEn: 'Source',
    options: [
      { value: 'mock', labelZh: '模拟', labelEn: 'Mock' },
      { value: 'rest', labelZh: 'REST 接口', labelEn: 'REST' },
      { value: 'ws', labelZh: 'WebSocket', labelEn: 'WS' },
    ],
  },
  { key: 'endpoint', type: 'text', labelZh: '接口地址', labelEn: 'Endpoint', placeholder: '/api/v1/dashboard/...' },
  {
    key: 'entityId',
    type: 'text',
    labelZh: '实体 ID',
    labelEn: 'Entity ID',
    placeholder: '如 pump-01（与看板区块 entityId 相同即联动）',
  },
];

/* ============ 类型专属外观字段（★ P0-4：只暴露渲染器**已消费**的键） ============
 *
 * ★ P0-4-a 修复（重要教训）：上一版把"该类型设计上应有的字段"**全部**暴露到面板，
 *   但**多数渲染器并未消费**，于是产生"有控件、改了没效果"的**影子字段**
 *   （违 L2「能改才出现」/ L11「绑了没效果不许暴露」——比"没有字段"更糟，用户会当成坏功能）。
 *   现只保留**已验证被消费**的键；未实现的字段**一律不暴露**，
 *   其待实现状态记在规范 §12.2 的 ⏳ 暂缓标记中（含原因）。
 *   并新增守卫测试 `annotationTypeFields.test.ts`：
 *   断言「面板暴露的键 ⊆ 渲染器消费的键」，防止同类问题再次引入。
 */

/** pin 图标：emoji 文本编辑。消费点：AnnotationPin、属性面板徽标、标注列表 */
const F_PIN_ICON: FieldDef = { key: 'icon', type: 'text', labelZh: '图标', labelEn: 'Icon', placeholder: '📍', defaultValue: '📍' };

/** 测距单位。消费点：geometryRenderers → 数值牌 `${value}${measureUnit}` */
const F_MEASURE_UNIT: FieldDef = {
  key: 'measureUnit', type: 'select', labelZh: '单位', labelEn: 'Unit',
  options: [
    { value: 'm', labelZh: '米 (m)', labelEn: 'Meter (m)' },
    { value: 'cm', labelZh: '厘米 (cm)', labelEn: 'Centimeter (cm)' },
    { value: 'mm', labelZh: '毫米 (mm)', labelEn: 'Millimeter (mm)' },
  ],
};

/** 区域填充。消费点：geometryRenderers.shapeRenderer → fill / fill-opacity
 *  ※ 仅 `shape` 有专属渲染器；`rect` 走 AnnotationLayer 内置分支、不读这两个键 → rect 不暴露。 */
const F_FILL: FieldDef = { key: 'fill', type: 'color', labelZh: '填充色', labelEn: 'Fill Color' };
const F_FILL_OPACITY: FieldDef = { key: 'fillOpacity', type: 'number', labelZh: '填充透明度', labelEn: 'Fill Opacity', min: 0, max: 1, step: 0.05, defaultValue: 0.15 };

/* ============ 内置类型注册（★ P0-4：各自接上专属外观字段） ============ */

registerAnnotationType({
  type: 'pin',
  tool: { icon: '📍', labelZh: '标注', labelEn: 'Pin', shortcut: 'p', defaultType: 'pin' },
  /* ★ 仅暴露**已被消费**的键：
     - `icon`：AnnotationPin / 徽标 / 列表读取；
     - `showNumber`：已接通（AnnotationLayer 传 `ann.showNumber ?? props.showNumbers` 给 AnnotationPin）；
     - `size`：已接通（AnnotationLayer 以 `ann.size` 优先决定 Pin 像素尺寸，P0-4-a 修复）。 */
  propertyGroups: groupsFor([
    ...BASE_APPEARANCE,
    F_PIN_ICON,
    F_MARKER_SIZE,
    { key: 'showNumber', type: 'toggle', labelZh: '显示编号', labelEn: 'Show Number', defaultValue: true },
  ]),
  defaults: { size: 24, animation: 'pulse', showNumber: true },
  flow: 'pick-two-step',
});

registerAnnotationType({
  type: 'text',
  tool: { icon: 'T', labelZh: '文字标牌', labelEn: 'Text', shortcut: 't', defaultType: 'text' },
  /* ★ 降格说明（P0-4-b）：`text` **目前没有专属渲染器**，画布上回退为图钉样式 →
     其字号/对齐/加粗/底色改了**看不出变化**，故本期不暴露（规范 §12.2 标 ⏳ 暂缓）。
     待实现 `textRenderer` 后再开放。 */
  propertyGroups: groupsFor([F_COLOR, F_OPACITY, F_MEDIA_ORIENTATION]),
  defaults: { decorFontSize: 13, decorBg: 'rgba(15,17,23,0.92)', align: 'left', bold: false },
  flow: 'pick-two-step',
  onCreate: ({ isZh }) => ({
    type: 'text',
    richContent: isZh ? '这是一段说明文字...' : 'Some description...',
    decorBg: 'rgba(15,17,23,0.92)',
  }),
});

registerAnnotationType({
  type: 'measure',
  tool: { icon: '📏', labelZh: '测距', labelEn: 'Measure', shortcut: 'm', defaultType: 'measure' },
  // ★ 仅暴露 `measureUnit`（数值牌已消费）；decimals/showValue/showPoints 渲染器未实现 → 不暴露
  propertyGroups: groupsFor([F_COLOR, F_MEASURE_UNIT, F_OPACITY]),
  defaults: { measureUnit: 'm', decimals: 2, showPoints: true, showValue: true },
  flow: 'draw-2',
  renderer: measureRenderer,
  onCreate: ({ points, seq, isZh }) => ({
    type: 'measure',
    points,
    measureValue: points.length === 2 ? distBetween(points[0], points[1]) : 0,
    measureUnit: 'm',
    title: `${isZh ? '测距' : 'Measure'} ${seq}`,
  }),
});

registerAnnotationType({
  type: 'shape',
  tool: { icon: '◇', labelZh: '区域', labelEn: 'Shape', shortcut: 'g', defaultType: 'shape' },
  // ★ `fill`/`fillOpacity` 被 shapeRenderer 消费；`decorBorder` 未被消费 → 不暴露
  propertyGroups: groupsFor([F_COLOR, F_FILL, F_FILL_OPACITY, F_OPACITY]),
  defaults: { fill: undefined, decorLeader: undefined, decorBorder: 'solid', fillOpacity: 0.15 },
  flow: 'draw-vertices',
  renderer: shapeRenderer,
  onCreate: ({ points, seq, isZh }) => ({
    type: 'shape',
    points,
    title: `${isZh ? '区域' : 'Shape'} ${seq}`,
  }),
});

registerAnnotationType({
  type: 'rect',
  tool: { icon: '▭', labelZh: '楼栋框', labelEn: 'Rect', shortcut: 'r', defaultType: 'rect' },
  /* ★ `rect` 没有专属渲染器（走 AnnotationLayer 内置分支），**不读** fill/fillOpacity/decorBorder
     → 这三个键改了没效果，故本期不暴露。 */
  propertyGroups: groupsFor([F_COLOR, F_OPACITY]),
  // ★ 与 shape 保持一致：显式声明 `fill: undefined`（语义=不填充）
  defaults: { fill: undefined, decorBorder: 'solid', fillOpacity: 0.15 },
  flow: 'draw-2',
  onCreate: ({ points, seq, isZh }) => {
    const [a, b] = points.length === 2 ? points : [points[0], points[0]];
    const corners: [number, number, number][] = [
      [a[0], a[1], a[2]], [b[0], a[1], a[2]], [b[0], b[1], a[2]], [a[0], b[1], a[2]],
    ];
    return {
      type: 'rect',
      corners,
      title: `${isZh ? '楼栋框' : 'Rect'} ${seq}`,
    };
  },
});

/* ============ hazard（危险标识） ============
 * "新增标注类型 = 一个 registerAnnotationType" 的验证：
 * 工具栏(⚠️/快捷键 h) / 属性面板(groupsFor 专属外观) / 默认值(红/闪) /
 * 渲染器(hazardRenderer 脉冲徽章) 全部自动长出，核心文件零改动。 */
registerAnnotationType({
  type: 'hazard',
  tool: { icon: '⚠️', labelZh: '危险', labelEn: 'Hazard', shortcut: 'h', defaultType: 'hazard' },
  propertyGroups: groupsFor([F_COLOR, F_MARKER_SIZE, F_OPACITY, F_ANIMATION]),
  defaults: { color: '#ff4757', animation: 'flash', size: 30 },
  flow: 'pick-two-step',
  renderer: hazardRenderer,
});

/* ============ screen（3D 数据屏） ============
 * 看板作为"数据屏"锚在 3D 标注点，数据驱动实时动（render = LiveScreenCard）。
 * ★ 注：屏幕尺寸（米）/自适应等字段**暂缓**——现有 renderer 消费的是像素级 `size`，
 *   在未改造渲染器前暴露新字段会变成"改了没效果"（违 L2/L11）。 */
registerAnnotationType({
  type: 'screen',
  tool: { icon: '🖥️', labelZh: '数据屏', labelEn: 'Screen', shortcut: 'x', defaultType: 'screen' },
  propertyGroups: groupsFor([F_COLOR, F_MARKER_SIZE, F_OPACITY, F_MEDIA_ORIENTATION]),
  defaults: { size: 24, mediaOrientation: 'billboard' },
  flow: 'pick-two-step',
  renderer: screenRenderer,
});
