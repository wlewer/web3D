/**
 * 数据面板模板库（P1）
 * ============================================================================
 * 设计契约（见 `docs/03-技术文档/数据面板模板体系设计-v1.0.md` §2）：
 *   ① **拷贝实例化**：面板不存 templateId —— 模板是编辑器期工具，发布快照里不存在模板概念，
 *      因此「模板升级」永远不会改动历史场景（这是本设计最重要的一条，别改成引用式）；
 *   ② **字段槽位是建议**：只给显示名 + 单位建议，**不写死 path**（不同数据源字段名不同；
 *      且空 path 字段会被 sanitizePanels / 后端 build_panels 剔除，故建议字段不进文档）；
 *   ③ **只使用白名单内组件**：新增组件必须六处同步（types / 渲染器 / manifestClient /
 *      后端 _PANEL_COMPONENTS / 检查器选项 / FIELD_HINT），否则展厅会静默降级成指标卡。
 *
 * @date 2026-09-19
 */
import { createPanelId, normalizePanelYaw, type ScenePanel, type ScenePanelComponent } from './types';

export type PanelTemplateCategory = 'overview' | 'progress' | 'equipment' | 'material' | 'risk' | 'media';

/** 模板的建议字段槽位（**不进文档**，仅用于检查器预填显示名/单位） */
export interface PanelTemplateField {
  label: string;
  unit?: string;
  hint?: string;
}

export interface PanelTemplate {
  id: string;
  name: string;
  category: PanelTemplateCategory;
  component: ScenePanelComponent;
  title: string;
  /** 世界尺寸（米）：h 应与组件设计比例一致（见 renderer DESIGN），由单测锁死 */
  size: { w: number; h: number };
  /** 预设贴墙朝向（度）；缺省 = 面向当前视角（放置工具会写入） */
  rotationY?: number;
  fields: PanelTemplateField[];
  /** image 类模板不需要数据源 */
  needsDatasource: boolean;
  /** 下拉里的用途说明 */
  note: string;
}

/** 分类中文名（下拉分组展示用） */
export const TEMPLATE_CATEGORY_LABEL: Record<PanelTemplateCategory, string> = {
  overview: '总览',
  progress: '进度',
  equipment: '设备',
  material: '物料',
  risk: '风险',
  media: '媒体',
};

/**
 * 内置模板（P1：全部使用现有 5 类组件 → 零渲染风险）。
 * 尺寸均按组件设计比例给（kpi 0.606 / line 0.5625 / table 0.667 / status 1.222 / image 0.625），
 * 与渲染层几何一致；单测会校验 ±0.01。
 */
export const PANEL_TEMPLATES: PanelTemplate[] = [
  {
    id: 'env-kpi',
    name: '环境监测三指标',
    category: 'overview',
    component: 'kpi',
    title: '环境监测',
    size: { w: 0.66, h: 0.4 },
    fields: [
      { label: '温度', unit: '℃', hint: '如 env.temperature' },
      { label: '湿度', unit: '%', hint: '如 env.humidity' },
      { label: '风速', unit: 'm/s', hint: '如 env.windSpeed' },
    ],
    needsDatasource: true,
    note: '室温/湿度/风速三读数（对齐大屏顶部环境条）',
  },
  {
    id: 'progress-kpi',
    name: '施工进度三档',
    category: 'progress',
    component: 'kpi',
    title: '施工进度',
    size: { w: 0.72, h: 0.44 },
    fields: [
      { label: '强夯', unit: '%', hint: '如 progress.dynamicCompaction' },
      { label: '碾压', unit: '%', hint: '如 progress.rolling' },
      { label: '碎石桩', unit: '%', hint: '如 progress.stonePile' },
    ],
    needsDatasource: true,
    note: '三档完成率（对齐「地基施工进度」模块）',
  },
  {
    id: 'equipment-status',
    name: '设备状态列',
    category: 'equipment',
    component: 'status',
    title: '设备状态',
    size: { w: 0.42, h: 0.51 },
    fields: [
      { label: '就绪', hint: '如 equipment.ready' },
      { label: '运行', hint: '如 equipment.running' },
      { label: '待机', hint: '如 equipment.idle' },
      { label: '故障', hint: '如 equipment.fault' },
    ],
    needsDatasource: true,
    note: '竖版状态列（最多 4 条，对齐「机械设备实时管控」）',
  },
  {
    id: 'material-table',
    name: '物料进场表',
    category: 'material',
    component: 'table',
    title: '物料进场',
    size: { w: 0.78, h: 0.52 },
    fields: [
      { label: '砂石', hint: '如 material.sand' },
      { label: '碎石', hint: '如 material.gravel' },
      { label: '水泥', hint: '如 material.cement' },
      { label: '钢筋', hint: '如 material.rebar' },
    ],
    needsDatasource: true,
    note: '逐行显示（最多 6 行，对齐「物料进场监测」）',
  },
  {
    id: 'staff-vehicle',
    name: '人员车辆统计',
    category: 'overview',
    component: 'table',
    title: '人员与车辆',
    size: { w: 0.72, h: 0.48 },
    fields: [
      { label: '管理人员', unit: '人', hint: '如 staff.manager' },
      { label: '作业人员', unit: '人', hint: '如 staff.worker' },
      { label: '渣土车', unit: '辆', hint: '如 vehicle.muck' },
      { label: '运输车', unit: '辆', hint: '如 vehicle.transport' },
    ],
    needsDatasource: true,
    note: '人员/车辆分项计数（对齐「人员&车辆进出统计」）',
  },
  {
    id: 'risk-kpi',
    name: '风险预警概览',
    category: 'risk',
    component: 'kpi',
    title: '风险预警',
    size: { w: 0.62, h: 0.38 },
    fields: [
      { label: '预警总数', unit: '条', hint: '如 risk.total' },
      { label: '高风险', unit: '条', hint: '如 risk.high' },
      { label: '中风险', unit: '条', hint: '如 risk.medium' },
    ],
    needsDatasource: true,
    note: '风险分级计数（对齐「风险预警统计」）',
  },
  {
    id: 'notice-image',
    name: '公告 / 海报位',
    category: 'media',
    component: 'image',
    title: '公告',
    size: { w: 0.8, h: 0.5 },
    fields: [],
    needsDatasource: false,
    note: '在「图片」一栏填地址即可（跨域需服务端允许 CORS）',
  },
  {
    id: 'video-monitor',
    name: '视频监控位',
    category: 'media',
    component: 'image',
    title: '监控画面',
    size: { w: 0.9, h: 0.56 },
    fields: [],
    needsDatasource: false,
    // P2 落 video 组件后本模板只需改 component，id 与用法不变（用户无感升级）
    note: '当前用图片占位；video 组件（P2）落地后本模板一键升级为动态画面',
  },
];

export function panelTemplateOf(id: string): PanelTemplate | undefined {
  return PANEL_TEMPLATES.find((t) => t.id === id);
}

export interface InstantiateOptions {
  /** 缺省自动生成（`createPanelId`） */
  id?: string;
  anchor: [number, number, number];
  /** 放置时通常传「面向视角」的朝向 */
  rotationY?: number;
  datasourceId?: string;
}

/**
 * 由模板**新建**面板（值拷贝：模板与面板从此互不影响 —— 契约 ①）。
 * 字段**不落库**（契约 ②）：用户绑数据源时按建议槽位填 path。
 */
export function panelFromTemplate(tpl: PanelTemplate, opts: InstantiateOptions): ScenePanel {
  return {
    id: opts.id ?? createPanelId(),
    title: tpl.title,
    instanceId: null,
    anchor: [opts.anchor[0], opts.anchor[1], opts.anchor[2]],
    size: { ...tpl.size },
    rotationY:
      opts.rotationY !== undefined
        ? Number(normalizePanelYaw(opts.rotationY).toFixed(2))
        : tpl.rotationY,
    component: tpl.component,
    binding: { datasourceId: opts.datasourceId ?? '', fields: [], refreshMs: 5000 },
  };
}

/**
 * 对**已有面板**套用模板：换组件 / 尺寸 / 标题，**保留**锚点、朝向、数据源与已填字段。
 * 保留的理由：套模板的典型动机是「版式不对，换个模板」，不该把已绑好的数据源与字段打回。
 */
export function applyTemplateToPanel(panel: ScenePanel, tpl: PanelTemplate): ScenePanel {
  return { ...panel, title: tpl.title, component: tpl.component, size: { ...tpl.size } };
}

/** 模板建议槽位 → 检查器「添加字段」预填用（path 仍由用户填，故只回 label/unit） */
export function templateFieldDrafts(tpl: PanelTemplate): Array<{ label: string; unit?: string }> {
  return tpl.fields.map((f) => ({ label: f.label, unit: f.unit }));
}
