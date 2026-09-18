/**
 * editorTypes - 标注编辑器类型层（从旧 AnnotationEditorPage 提取，供新编辑器复用）
 *
 * ★ 分层：本文件为类型/配置纯定义，零依赖（仅引 ModelAnnotationTypes）。
 *   与新架构内核（core/api/binding/components）解耦，可独立演进。
 *
 * @date 2026-08-24（S1 · 方案 A 重写：类型层）
 */
import type { ModelAnnotation } from '../types/ModelAnnotationTypes';

/** 编辑工具类型（rect=楼栋框/区域框，两点绘制） */
export type ToolType = 'select' | 'pin' | 'text' | 'measure' | 'shape' | 'rect' | 'layer' | 'hazard' | 'screen';

/** 标注类型（由工具栏选择决定；rect=楼栋框两点绘制；hazard=危险标识演示类型，Phase 2；screen=3D 数据屏） */
export type AnnotationType = 'pin' | 'text' | 'measure' | 'shape' | 'rect' | 'hazard' | 'screen';

/** 编辑器主题（CSS 变量驱动，对齐仿真 UI v2：dark/light/pro） */
export type EditorTheme = 'dark' | 'light' | 'pro';

/** 工具设置字段类型 */
export type ToolFieldType = 'slider' | 'select' | 'toggle' | 'color' | 'chips' | 'input';

/** 工具设置字段定义（驱动 FieldRenderer） */
export interface ToolField {
  key: string;
  labelZh: string;
  labelEn: string;
  type: ToolFieldType;
  options?: string[];
  min?: number; max?: number; step?: number;
  unit?: string;
  placeholder?: string;
  defaultValue?: any;
  /** 应用到新建标注默认值 */
  apply: (v: any) => Partial<ExtendedAnnotation>;
}

/** 工具设置面板配置 */
export interface ToolSettings {
  titleZh: string;
  titleEn: string;
  icon: string;
  descZh: string;
  descEn: string;
  defaultType: AnnotationType;
  fields: ToolField[];
}

/** 新建标注默认值（由工具设置面板修改） */
export type ToolDefaults = Record<AnnotationType, Record<string, any>>;

/**
 * 新建标注默认值（由「新建标注的默认样式」面板修改）
 *
 * ★ P0-5-a 修复：原先这里是**第三真源**，且用的是**别名键**
 * （`text.fontSize` / `text.bg` / `measure.unit` / `shape.stroke` / `rect.borderStyle` /
 * `screen.screenType`）。它经 `store` 的 `resolveTypeDefaults()` 合并后会被
 * **注入每一条新建标注** → 数据被污染：如 `text.fontSize` 与 `decorFontSize` 并存、
 * `measure.unit:'cm'` 与真正的 `measureUnit:'m'` 互相打架，并被导出/同步到后端。
 *
 * 现改为**全空**：默认值唯一真源 = `annotationTypeSchema.defaults`；
 * 本对象只承载**用户在设置面板里的覆盖**（键与标注字段同名）。
 */
export const DEFAULT_TOOL_DEFAULTS: ToolDefaults = {
  pin: {},
  text: {},
  measure: {},
  shape: {},
  rect: {},
  hazard: {},
  screen: {},
};

/** 标注扩展属性（PS 级） */
/**
 * ★ 看板配置（E3 展示形态）：一个标注要"长成"哪块看板——选哪些指标、按哪个维度、用什么图表。
 * 与 `binding`（取数契约）配套：binding 决定"数从哪来"，board 决定"数怎么显示"。
 * 存于 `data` JSON（后端零迁移）。
 */
export interface AnnotationBoardSpec {
  /** 选中的指标 key（来自 DatasetMetric.key） */
  metricKeys: string[];
  /** 分组/下钻维度 key（来自 DatasetDimension.key） */
  dimensionKey?: string;
  /** 聚合方式（多行数据时） */
  aggregate?: 'sum' | 'avg' | 'max' | 'min' | 'count';
  /** 图表类型（来自 listDashboardWidgets：line/bar/pie/radar/gauge/map） */
  widget: string;
  /** ★ 阈值告警：指标值 > alertAbove 时进入告警态（E4 数据流动） */
  alertAbove?: number;
  /** 告警等级 */
  alertLevel?: 'warning' | 'critical';
}

/** 交互规则：触发方式 */
export type AnnotationRuleTrigger = 'click' | 'hover' | 'select' | 'data:changed';
/** 交互规则：动作（依序执行） */
export type AnnotationRuleAction =
  | { type: 'focus' }
  | { type: 'nav'; url: string }
  | { type: 'show'; panelId: string }
  | { type: 'refresh'; cardId: string }
  | { type: 'set'; key: string; value: string };
/** 标注交互规则（设计稿 §8，对标山海鲸「交互」Tab / Axure interactions） */
export interface AnnotationEventRule {
  id: string;
  name: string;
  trigger: AnnotationRuleTrigger;
  actions: AnnotationRuleAction[];
}

export interface ExtendedAnnotation extends ModelAnnotation {
  size?: number;
  opacity?: number;
  shadow?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  /**
   * ★ 动画取值：**与实现对齐**（原类型写的是 `none|pulse|bounce|rotate`，其中
   * `bounce`/`rotate` 在 `annotationVisual.animClassOf` 里**不被识别** → 选了也没效果；
   * 而真正支持的 `breathe`/`flash` 反而不在类型里 → 类型与实现长期漂移）。
   * 现与 `annotationTypeSchema` 的动画下拉、`animClassOf` 的支持集完全一致。
   */
  animation?: 'none' | 'pulse' | 'breathe' | 'flash';
  locked?: boolean;
  visible?: boolean;
  order?: number;
  type?: AnnotationType;
  number?: number;
  severity?: 'info' | 'low' | 'medium' | 'high' | 'critical';
  status?: 'todo' | 'doing' | 'review' | 'done' | 'blocked';
  category?: string;
  owner?: string;
  dueDate?: string;
  priority?: number;
  tags?: string[];
  measureValue?: number;
  measureUnit?: 'mm' | 'cm' | 'm' | 'km' | 'in' | 'ft' | 'px' | 'deg';
  /**
   * ★ 交互规则（设计稿 §8）：触发 → 动作（聚焦/跳转/开面板/刷新看板卡/改字段）。
   * 存于 `data` JSON（后端零迁移）；由 Inspector「交互」Tab 编辑，展示页消费。
   */
  rules?: AnnotationEventRule[];
  /**
   * ★ 看板配置（E3）：本标注承载哪块看板（指标/维度/图表/阈值告警）。
   * 与 `datasetId` + `binding` 三件套构成"数据 → 展示 → 告警"闭环。
   */
  board?: AnnotationBoardSpec;
  quantity?: number;
  rating?: number;
  standardValue?: number;
  richContent?: string;
  images?: string[];
  decorBg?: string;
  decorLeader?: string;
  decorBorder?: 'solid' | 'dashed' | 'dotted' | 'none';
  decorRadius?: number;
  decorFontSize?: number;
  decorIcon?: string;
  points?: Array<[number, number, number]>;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  showValue?: boolean;
  decimals?: number;
  fill?: string;
  fillOpacity?: number;
  /** ★ 媒体朝向：wall=按表面法线贴墙（需 normal）；billboard=始终面向相机；vertical=始终竖直。默认 wall */
  mediaOrientation?: 'wall' | 'billboard' | 'vertical';
  /** ★ 数据屏图表类型（line/bar/donut/gauge…），来自 dashboardPanels 注册表 */
  screenType?: string;
  /** ★ 数据屏绑定的数据集 id（dashboard-templates datasetRegistry；addHudScreen 写入） */
  datasetId?: string;
  /** ★ 数据屏完整大屏布局模板 id（screenLayout 注册表；有则优先整块大屏，否则单面板 screenType） */
  screenLayoutId?: string;
  /** ★ 看板模板 id（admin dashboard-templates 总库 DASHBOARD_TEMPLATES；设置则渲染该完整大屏 HTML 模板） */
  screenTemplateId?: string;
  /** ★ 看板放置模式：hud=屏幕空间(数据驾驶舱,可拖/缩放)；world=3D世界锚定(跟随模型)。默认 world */
  screenMode?: 'hud' | 'world';
  /**
   * ★ HUD 屏幕几何（`screenMode='hud'` 时有效，单位=像素，相对画布左上角）。
   * 原先这 4 个字段在 `TwinBigScreen` / `editorStore` 里以 `as any` 写入（无处声明），
   * 此处补为**正式契约**：屏幕布局编辑（拖拽/缩放）与持久化都以此为准。
   */
  hudX?: number;
  hudY?: number;
  hudW?: number;
  hudH?: number;
  /** ★ 旋转（绕法线/屏幕 Z 轴，单位°）：billboard/vertical 为屏幕滚动；wall 为绕墙法线自转（旋转 gizmo 落点） */
  roll?: number;
  /** ★ 地理配准（外景硬需求，模型级元数据）：scale=米/模型单位、northDeg=北向偏角(度)、origin=锚点 */
  geo?: ModelGeo;
}

/** 背景图设置 */
export type BackgroundMode = 'color' | 'gradient' | 'skybox' | 'image';

export interface BackgroundSettings {
  mode: BackgroundMode;
  color: string;
  gradient: { from: string; to: string; angle: number };
  imageUrl: string;
  applyToEngine: boolean;
}

export const DEFAULT_BACKGROUND: BackgroundSettings = {
  mode: 'color',
  color: '#1a1d2e',
  gradient: { from: '#1a1d2e', to: '#0f1117', angle: 0 },
  imageUrl: '',
  applyToEngine: true,
};

/** 装饰设置 */
export interface DecorationSettings {
  annotationHalo: boolean;
  globalParticles: boolean;
  fog: { enabled: boolean; fogStart: number; fogEnd: number; fogColor: string };
  lightIntensity: number;
}

export const DEFAULT_DECORATION: DecorationSettings = {
  annotationHalo: true,
  globalParticles: false,
  fog: { enabled: false, fogStart: 5, fogEnd: 50, fogColor: '#1a1d2e' },
  lightIntensity: 1.0,
};

/** ★ 模型级地理配准（外景硬需求）：把模型局部坐标 → 地理语义（上=+Y、北=-Z、比例=米、原点=锚点）。
 *  ★ 注意：geo 仅作为模型级元数据/指北 gizmo 朝向依据；真实坐标变换在模型入库阶段完成，
 *    编辑器侧改写标注坐标会使其与模型网格脱钩，故此处不把 geo 直接作用到标注投影。 */
export interface ModelGeo {
  /** 1 模型单位 = scale 米（标注距离/尺寸换算用；不改变模型与标注的对齐） */
  scale?: number;
  /** 北向偏角（度）：模型 -Z 轴相对真北的偏角，用于指北 gizmo 旋转（不改写标注坐标） */
  northDeg?: number;
  /** 原点（模型坐标）= 地理锚点 */
  origin?: [number, number, number];
}
