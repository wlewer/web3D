/**
 * AnnotationEditorPage - 工业级 3D 模型标注编辑器 v2.0
 *
 * 设计理念：Photoshop/Figma 级专业编辑体验
 * 布局：三栏式 —— 左工具栏(48px) + 中画布(flex) + 右属性面板(320px)
 *
 * 功能矩阵：
 * ┌──────────┬──────────────────────────────────────────────┐
 * │ 工具栏   │ 选择(V) / 标注Pin(P) / 文字(T) / 测量(M) / 图层(L) / 形状(R) │
 * │ 顶栏     │ 撤销/重做 / 导出JSON / 导入JSON / 定位标注 / 切换模型 / 可编辑 │
 * │ 属性面板 │ 标题/描述 / 位置XYZ / 颜色 / 大小 / 透明度 / 阴影 / 描边 / 图标 / 链接 / 图片 │
 * │ 图层列表 │ 拖拽排序 / 可见性切换 / 锁定 / 多选删除 / 搜索过滤           │
 * │ 快捷键   │ V/P/T/M/L/R / Delete / Ctrl+Z / Ctrl+Shift+Z / Esc         │
 * │ 交互     │ 点击3D表面添加Pin / 拖拽移动Pin / 右键菜单 / 框选多选       │
 * └──────────┴──────────────────────────────────────────────┘
 *
 * @version 2.0.0 - 工业级重构版
 */
import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { ModelSwitcherSidebar } from '../../components/ModelSwitcherSidebar';
import type { GalleryModelItem } from '../Gallery/gallery.api';
import { fetchPublicModels } from '../Gallery/gallery.api';
import { AnnotationLayer } from '../../components/annotation';
import type { ModelAnnotation } from '../../components/3d/annotations/types/ModelAnnotationTypes';
import { useTranslation, formatMessage } from '../../i18n';
import { buildApiUrl } from '../../utils/apiConfig';
import { fetchAnnotations, saveAnnotations } from '../../components/3d/annotations/api/annotation.api';
import { AnnotationEditModal, type AnnotationModalData } from '../../components/3d/annotations/AnnotationEditModal';
import { StatusBar } from '../../components/3d/annotations/StatusBar';

// ============================================================
// 类型定义
// ============================================================

interface AnnotationEditorPageProps {
  onNavigate?: (page: string) => void;
  pageConfig?: Record<string, any>;
  layoutKey?: string;
}

/** 编辑工具类型 */
type ToolType = 'select' | 'pin' | 'text' | 'measure' | 'shape' | 'layer';

/** 标注类型（由工具栏选择决定） */
type AnnotationType = 'pin' | 'text' | 'measure' | 'shape';

// ============================================================
// 工具设置面板（阶段 A：工具 ↔ 面板联动）
// ============================================================
type ToolFieldType = 'slider' | 'select' | 'toggle' | 'color' | 'chips' | 'input';

interface ToolField {
  key: string;
  labelZh: string;
  labelEn: string;
  type: ToolFieldType;
  options?: string[];           // select/chips 选项
  min?: number; max?: number; step?: number;
  unit?: string;                // 数值单位
  placeholder?: string;
  defaultValue?: any;
  /** 应用到新建标注默认值 */
  apply: (v: any) => Partial<ExtendedAnnotation>;
}

interface ToolSettings {
  titleZh: string;
  titleEn: string;
  icon: string;
  descZh: string;
  descEn: string;
  defaultType: AnnotationType;
  fields: ToolField[];
}

/** 新建标注默认值（由工具设置面板修改） */
type ToolDefaults = Record<AnnotationType, Record<string, any>>;

const DEFAULT_TOOL_DEFAULTS: ToolDefaults = {
  pin: { size: 24, color: '', animation: 'pulse', showNumber: true },
  text: { fontSize: 13, bg: 'rgba(15,17,23,0.92)', align: 'left', bold: false },
  measure: { unit: 'cm', decimals: 2, showPoints: true, showValue: true },
  shape: { fill: '', stroke: '', borderStyle: 'solid', fillOpacity: 0.15 },
};

/** 每个工具的面板配置（阶段 A 先做核心 4 个） */
const TOOL_SETTINGS: Record<ToolType, ToolSettings | null> = {
  select: {
    titleZh: '选择', titleEn: 'Select', icon: '↖', defaultType: 'pin',
    descZh: '点击画布上的标注可选中它。选中后按 Delete 删除，Ctrl+Z 撤销。拖拽空白处旋转视角。',
    descEn: 'Click an annotation to select. Delete removes, Ctrl+Z undo. Drag empty space to orbit.',
    fields: [],
  },
  pin: {
    titleZh: '标注', titleEn: 'Pin', icon: '📍', defaultType: 'pin',
    descZh: '在模型表面点击放置一个 Pin 标注点。每个 Pin 可附带标题、描述、编号和装饰。',
    descEn: 'Click on the model surface to place a pin annotation with title, number and decoration.',
    fields: [
      { key: 'size', labelZh: '大小', labelEn: 'Size', type: 'slider', min: 16, max: 48, step: 1, unit: 'px', defaultValue: 24, apply: v => ({ size: v }) },
      { key: 'color', labelZh: '默认颜色', labelEn: 'Color', type: 'color', defaultValue: '', apply: v => ({ color: v || undefined }) },
      { key: 'animation', labelZh: '动画', labelEn: 'Anim', type: 'chips', options: ['none', 'pulse', 'bounce', 'rotate'], defaultValue: 'pulse', apply: v => ({ animation: v }) },
      { key: 'showNumber', labelZh: '显示序号', labelEn: 'Show #', type: 'toggle', defaultValue: true, apply: v => ({ number: v ? 1 : undefined }) },
    ],
  },
  text: {
    titleZh: '文字标牌', titleEn: 'Text', icon: 'T', defaultType: 'text',
    descZh: '在模型表面放置一个文字标牌，显示富文本内容。可设置字号、背景和装饰。',
    descEn: 'Place a text placard on the model with rich content. Configure font, background and decoration.',
    fields: [
      { key: 'fontSize', labelZh: '字号', labelEn: 'Font', type: 'slider', min: 10, max: 24, step: 1, unit: 'px', defaultValue: 13, apply: v => ({ decorFontSize: v }) },
      { key: 'bg', labelZh: '背景', labelEn: 'BG', type: 'color', defaultValue: 'rgba(15,17,23,0.92)', apply: v => ({ decorBg: v || 'rgba(15,17,23,0.92)' }) },
      { key: 'align', labelZh: '对齐', labelEn: 'Align', type: 'chips', options: ['left', 'center', 'right'], defaultValue: 'left', apply: v => ({ align: v }) },
      { key: 'bold', labelZh: '粗体', labelEn: 'Bold', type: 'toggle', defaultValue: false, apply: v => ({ bold: v }) },
    ],
  },
  measure: {
    titleZh: '测距', titleEn: 'Measure', icon: '📏', defaultType: 'measure',
    descZh: '在模型上创建测距标注。当前为单点，后续阶段升级为两点自动计算距离。',
    descEn: 'Create a distance measurement annotation. Later phases support two-point auto distance.',
    fields: [
      { key: 'unit', labelZh: '单位', labelEn: 'Unit', type: 'select', options: ['mm', 'cm', 'm', 'km', 'in', 'ft', 'px', 'deg'], defaultValue: 'cm', apply: v => ({ measureUnit: v }) },
      { key: 'decimals', labelZh: '小数位', labelEn: 'Decimals', type: 'select', options: ['0', '1', '2', '3'], defaultValue: '2', apply: v => ({ decimals: Number(v) }) },
      { key: 'showValue', labelZh: '显示数值', labelEn: 'Show value', type: 'toggle', defaultValue: true, apply: v => ({ showValue: v }) },
    ],
  },
  shape: {
    titleZh: '区域', titleEn: 'Shape', icon: '◇', defaultType: 'shape',
    descZh: '在模型上创建区域标注（多边形/矩形）。可设置填充色、边框和透明度。',
    descEn: 'Create a region annotation (polygon/rectangle). Configure fill, border and opacity.',
    fields: [
      { key: 'fill', labelZh: '填充色', labelEn: 'Fill', type: 'color', defaultValue: '', apply: v => ({ fill: v || undefined }) },
      { key: 'stroke', labelZh: '边框色', labelEn: 'Stroke', type: 'color', defaultValue: '', apply: v => ({ decorLeader: v || undefined }) },
      { key: 'borderStyle', labelZh: '边框', labelEn: 'Border', type: 'chips', options: ['solid', 'dashed', 'dotted', 'none'], defaultValue: 'solid', apply: v => ({ decorBorder: v }) },
      { key: 'fillOpacity', labelZh: '填充透明度', labelEn: 'Fill Op.', type: 'slider', min: 0, max: 100, step: 5, unit: '%', defaultValue: 15, apply: v => ({ fillOpacity: v / 100 }) },
    ],
  },
  layer: null, // 图层 → 联动右侧图层 Tab
};

/** 标注扩展属性（PS 级） */
interface ExtendedAnnotation extends ModelAnnotation {
  /** Pin 大小 (px) */
  size?: number;
  /** 不透明度 (0-1) */
  opacity?: number;
  /** 阴影 */
  shadow?: boolean;
  /** 描边颜色 */
  strokeColor?: string;
  /** 描边宽度 (px) */
  strokeWidth?: number;
  /** 动画类型 */
  animation?: 'none' | 'pulse' | 'bounce' | 'rotate';
  /** 是否锁定 */
  locked?: boolean;
  /** 是否可见 */
  visible?: boolean;
  /** 排序权重 */
  order?: number;
  // ============== 扩展装饰字段（数字/标准/内容/图片/背景） ==============
  /** 标注类型（决定属性面板渲染哪些字段） */
  type?: AnnotationType;
  /** 序号/编号（自动生成，可编辑） */
  number?: number;
  /** 标准：严重程度 */
  severity?: 'info' | 'low' | 'medium' | 'high' | 'critical';
  /** 标准：状态 */
  status?: 'todo' | 'doing' | 'review' | 'done' | 'blocked';
  /** 标准：类别 */
  category?: string;
  /** 标准：负责人 */
  owner?: string;
  /** 标准：截止日期 */
  dueDate?: string;
  /** 标准：优先级 0-5 */
  priority?: number;
  /** 标准：标签数组 */
  tags?: string[];
  /** 数字：测量值（测距/面积） */
  measureValue?: number;
  /** 数字：测量单位 */
  measureUnit?: 'mm' | 'cm' | 'm' | 'km' | 'in' | 'ft' | 'px' | 'deg';
  /** 数字：数量 */
  quantity?: number;
  /** 数字：评分 0-5 */
  rating?: number;
  /** 数字：参考值/标准值（用于对比） */
  standardValue?: number;
  /** 内容：富文本/多段文字 */
  richContent?: string;
  /** 图片：附加图片墙 */
  images?: string[];
  /** 装饰：标签卡背景色 */
  decorBg?: string;
  /** 装饰：引线颜色 */
  decorLeader?: string;
  /** 装饰：标签边框样式（solid/dashed/dotted/none） */
  decorBorder?: 'solid' | 'dashed' | 'dotted' | 'none';
  /** 装饰：标签圆角 */
  decorRadius?: number;
  /** 装饰：标签字体大小 */
  decorFontSize?: number;
  /** 装饰：图标 emoji */
  decorIcon?: string;
  /** 区域端点列表（用于测距线段/区域矩形） */
  points?: Array<[number, number, number]>;
  /** 文字对齐 */
  align?: 'left' | 'center' | 'right';
  /** 粗体 */
  bold?: boolean;
  /** 是否显示测量数值 */
  showValue?: boolean;
  /** 小数位 */
  decimals?: number;
  /** 填充色（形状） */
  fill?: string;
  /** 填充透明度 0-1（形状） */
  fillOpacity?: number;
}

// ============================================================
// 背景图设置
// ============================================================
type BackgroundMode = 'color' | 'gradient' | 'skybox' | 'image';

interface BackgroundSettings {
  mode: BackgroundMode;
  /** 纯色模式：HEX (#RRGGBB) */
  color: string;
  /** 渐变模式：from / to HEX，可选 angle（度，0=垂直 90=水平） */
  gradient: { from: string; to: string; angle: number };
  /** Skybox / HDRI / 图片：URL */
  imageUrl: string;
  /** 是否覆盖到 engine.scene.background（通过 postMessage 下发） */
  applyToEngine: boolean;
}

const DEFAULT_BACKGROUND: BackgroundSettings = {
  mode: 'color',
  color: '#1a1d2e',
  gradient: { from: '#1a1d2e', to: '#0f1117', angle: 0 },
  imageUrl: '',
  applyToEngine: true,
};

// ============================================================
// 装饰设置（标注级 + 全局级）
// ============================================================
interface DecorationSettings {
  /** 标注级光晕开关 */
  annotationHalo: boolean;
  /** 全局粒子（前端 canvas 叠加层） */
  globalParticles: boolean;
  /** 全局雾效 */
  fog: { enabled: boolean; fogStart: number; fogEnd: number; fogColor: string };
  /** 全局补光强度（0.5 - 2.0） */
  lightIntensity: number;
}

const DEFAULT_DECORATION: DecorationSettings = {
  annotationHalo: true,
  globalParticles: false,
  fog: { enabled: false, fogStart: 5, fogEnd: 50, fogColor: '#1a1d2e' },
  lightIntensity: 1.0,
};

// 地址统一走 buildApiUrl（红线3：禁硬编码 /api/v1，支持部署时覆盖 base）

// ============================================================
// 工具定义
// ============================================================

const TOOLS: { id: ToolType; icon: string; label: string; labelZh: string; shortcut: string }[] = [
  { id: 'select', icon: '↖', label: 'Select', labelZh: '选择', shortcut: 'V' },
  { id: 'pin', icon: '📍', label: 'Pin', labelZh: '标注', shortcut: 'P' },
  { id: 'text', icon: 'T', label: 'Text', labelZh: '文字', shortcut: 'T' },
  { id: 'measure', icon: '📏', label: 'Measure', labelZh: '测量', shortcut: 'M' },
  { id: 'shape', icon: '◇', label: 'Shape', labelZh: '形状', shortcut: 'R' },
  { id: 'layer', icon: '☰', label: 'Layers', labelZh: '图层', shortcut: 'L' },
];

/** 预设颜色板（PS 风格） */
const COLOR_PRESETS = [
  '#ff4757', '#ff6b81', '#ffa502', '#ffdd59',
  '#7bed9f', '#1e90ff', '#5352ed', '#a55eea',
  '#ffffff', '#dfe4ea', '#747d8c', '#2f3542',
];

// ============================================================
// 主组件
// ============================================================

export function AnnotationEditorPage({
  onNavigate,
  pageConfig = {},
}: AnnotationEditorPageProps) {
  void onNavigate;

  // ---------- 状态 ----------
  const [currentModel, setCurrentModel] = useState<GalleryModelItem | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveBanner, setSaveBanner] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 标注数据
  const [annotations, setAnnotations] = useState<ExtendedAnnotation[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  // ★ 中央模态（其域两步走：命中缓存 → 填表 → 确认落点）
  const [pendingPick, setPendingPick] = useState<[number, number, number] | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);

  // UI 状态
  const [activeTool, setActiveTool] = useState<ToolType>('pin');
  const [searchQuery, setSearchQuery] = useState('');
  const [panelTab, setPanelTab] = useState<'properties' | 'layers' | 'background' | 'decoration' | 'tool'>('properties');
  const [activeToolSettings, setActiveToolSettings] = useState<ToolSettings | null>(null);
  const [toolDefaults, setToolDefaults] = useState<ToolDefaults>(DEFAULT_TOOL_DEFAULTS);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastSelectedRef = useRef<string | null>(null);
  const [background, setBackground] = useState<BackgroundSettings>(DEFAULT_BACKGROUND);
  const [decoration, setDecoration] = useState<DecorationSettings>(DEFAULT_DECORATION);
  const [showHelp, setShowHelp] = useState(false);

  // 撤销/重做栈
  const [undoStack, setUndoStack] = useState<ExtendedAnnotation[][]>([]);
  const [redoStack, setRedoStack] = useState<ExtendedAnnotation[][]>([]);

  // Refs (search input for focus management)
  // searchInputRef: 用于层 Tab 打开时自动聚焦搜索框（TODO）

  // ---------- 后台配置 ----------
  // ★ 2026-08-06 修复：pageConfig 是从后端 JSONB 原样传过来的 snake_case，axios 不会转嵌套字段。
  //   之前用 camelCase 读永远 undefined，导致后台「默认模型ID」「允许编辑」「预置标注 JSON」全失效。
  const cfg = pageConfig || {};
  // 模型切换侧栏默认隐藏（避免遮挡顶部栏），由顶部「模型」按钮或 pageConfig 强制开启
  const [showSwitcher, setShowSwitcher] = useState(cfg.show_model_switcher === true);
  const switcherSide: 'left' | 'right' = cfg.model_switcher_side === 'left' ? 'left' : 'right';
  const editable = cfg.editable !== false;
  const defaultModelId = cfg.default_model_id as string | undefined;
  // ★ 预置标注 JSON：snake_case 读取；空时用空数组（编辑器启动时自动加载预置标注）
  const presetAnnotationsJson: string = typeof cfg.annotations_json === 'string'
    ? cfg.annotations_json
    : (cfg.annotations_json ? JSON.stringify(cfg.annotations_json, null, 2) : '');
  const { t, language } = useTranslation();
  const isZh = language === 'zh-CN';

  // ---------- 模型加载 ----------
  const loadModels = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchPublicModels({ page_size: 100 });
      const data = (res.data || []).filter(m => m.stream_url || m.has_streaming || m.model_url);
      const target = defaultModelId
        ? data.find(m => m.id === defaultModelId)
        : data[0];
      if (target) setCurrentModel(target);
      // ★ 2026-08-06：应用后台预置标注 JSON（modelId = defaultModelId 或第一个），覆盖默认空数组
      if (target && presetAnnotationsJson) {
        try {
          const parsed = JSON.parse(presetAnnotationsJson);
          if (Array.isArray(parsed)) {
            setAnnotations(parsed as ExtendedAnnotation[]);
          }
        } catch (e) {
          console.warn('[AnnotationEditor] 预置标注 JSON 解析失败:', e);
        }
      }
      if (data.length === 0) setError(t.annotationEditor.noModels);
    } catch (e) {
      setError(formatMessage(t.annotationEditor.loadFailed, { message: (e as Error).message }));
      console.error('[AnnotationEditor] 加载模型失败:', e);
    } finally {
      setLoading(false);
    }
  }, [defaultModelId, presetAnnotationsJson, t]);

  useEffect(() => { loadModels(); }, [loadModels]);
  useEffect(() => { setEditing(false); setSaveBanner(''); }, [currentModel?.id]);

  // ---------- 标注归一化（保留扩展字段，避免 type/severity 等丢失） ----------
  const normalizeAnnotations = (raw: any[], isZh: boolean): ExtendedAnnotation[] => {
    if (!Array.isArray(raw)) return [];
    return raw.map((a, i) => {
      const pos = Array.isArray(a?.position) && a.position.length === 3
        ? [a.position[0], a.position[1], a.position[2]] as [number, number, number]
        : [0, 0, 0];
      return {
        ...a,
        id: a?.id || `ann-${i}`,
        title: a?.title || (isZh ? '标注' : 'Annotation'),
        description: a?.description || '',
        position: pos,
        color: a?.color || '#ff4757',
        size: a?.size || 24,
        opacity: a?.opacity ?? 1,
        shadow: a?.shadow ?? true,
        strokeColor: a?.strokeColor || 'rgba(255,255,255,0.3)',
        strokeWidth: a?.strokeWidth || 1,
        animation: a?.animation || 'none',
        locked: a?.locked || false,
        visible: a?.visible !== false,
        order: a?.order ?? i,
        icon: a?.icon || '',
        links: a?.links || [],
        image: a?.image || '',
        createdAt: a?.createdAt,
        updatedAt: a?.updatedAt,
      };
    });
  };

  // ---------- 从数据库加载标注（表优先 + blob 兜底，零丢失） ----------
  const loadAnnotationsFromMeta = useCallback(async (model: GalleryModelItem | null) => {
    if (!model?.id) { setAnnotations([]); return; }
    try {
      const arr = await fetchAnnotations(model.id, localStorage.getItem('token') || undefined);
      if (arr.length) {
        setAnnotations(normalizeAnnotations(arr, isZh));
        return;
      }
    } catch (e) {
      console.warn('[AnnotationEditor] 标注表读取失败，回退 blob:', e);
    }
    // 回退：metadata_json.annotations
    const meta = model?.metadata_json;
    if (meta && Array.isArray(meta.annotations)) {
      setAnnotations(normalizeAnnotations(meta.annotations, isZh));
    } else {
      setAnnotations([]);
    }
  }, [isZh]);

  useEffect(() => {
    loadAnnotationsFromMeta(currentModel);
  }, [currentModel?.id, loadAnnotationsFromMeta]);

  // ---------- CRUD 操作（带撤销支持） ----------
  const pushUndo = useCallback((current: ExtendedAnnotation[]) => {
    setUndoStack(prev => [...prev.slice(-49), current]);
    setRedoStack([]);
  }, []);

  const handleDelete = useCallback((id: string) => {
    pushUndo([...annotations]);
    setAnnotations(prev => prev.filter(a => a.id !== id));
    setSelectedIds(prev => { const n = new Set(prev); n.delete(id); return n; });
  }, [annotations, pushUndo]);

  const handleDeleteSelected = useCallback(() => {
    if (selectedIds.size === 0) return;
    pushUndo([...annotations]);
    setAnnotations(prev => prev.filter(a => !selectedIds.has(a.id)));
    setSelectedIds(new Set());
  }, [selectedIds, annotations, pushUndo]);

  // 图层拖拽排序：把 fromId 移动到 toId 之前/之后，重排所有 order
  const handleReorder = useCallback((fromId: string, toId: string) => {
    if (fromId === toId) return;
    pushUndo([...annotations]);
    const sorted = [...annotations].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const fromIdx = sorted.findIndex(a => a.id === fromId);
    const toIdx = sorted.findIndex(a => a.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = sorted.splice(fromIdx, 1);
    sorted.splice(toIdx, 0, moved);
    const reordered = sorted.map((a, i) => ({ ...a, order: i }));
    setAnnotations(reordered);
  }, [annotations, pushUndo]);

  const handleUpdate = useCallback((id: string, patch: Partial<ExtendedAnnotation>) => {
    setAnnotations(prev => prev.map(a => a.id === id ? { ...a, ...patch } : a));
  }, []);

  const handleDuplicate = useCallback((id: string) => {
    const src = annotations.find(a => a.id === id);
    if (!src) return;
    pushUndo([...annotations]);
    const dup: ExtendedAnnotation = {
      ...src,
      id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: `${src.title}${t.annotationEditor.duplicateSuffix}`,
      position: [src.position[0] + 0.5, src.position[1] + 0.5, src.position[2]],
      order: annotations.length,
    };
    setAnnotations(prev => [...prev, dup]);
    setSelectedIds(new Set([dup.id]));
  }, [annotations, pushUndo]);

  // ---------- 撤销/重做 ----------
  // 还原后，过滤选中集合，丢弃已不存在的 id（防止悬空选中）
  const syncSelection = (list: ExtendedAnnotation[], sel: Set<string>) => {
    const ids = new Set(list.map(a => a.id));
    const next = new Set([...sel].filter(id => ids.has(id)));
    return next;
  };

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setRedoStack(r => [...r, annotations]);
    setAnnotations(prev);
    setSelectedIds(sel => syncSelection(prev, sel));
    setUndoStack(u => u.slice(0, -1));
  }, [undoStack, annotations]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack(u => [...u, annotations]);
    setAnnotations(next);
    setSelectedIds(sel => syncSelection(next, sel));
    setRedoStack(r => r.slice(0, -1));
  }, [redoStack, annotations]);

  // ---------- 编辑模式控制 ----------
  const handleStartEdit = useCallback(() => { setEditing(true); }, []);
  const handleCancel = useCallback(() => {
    loadAnnotationsFromMeta(currentModel);
    setSelectedIds(new Set());
    setEditing(false);
    setSaveBanner('');
  }, [currentModel]);

  // ---------- 标注拾取（点击模型表面添加） ----------
  const [placingMode, setPlacingMode] = useState(false);
  const [placingMsg, setPlacingMsg] = useState('');
  const [engineReady, setEngineReady] = useState(false);

  // 监听 viewer26 引擎就绪信号
  useEffect(() => {
    const onReady = (e: MessageEvent) => {
      if (e.data && e.data.type === 'viewer:ready') setEngineReady(true);
    };
    window.addEventListener('message', onReady);
    return () => window.removeEventListener('message', onReady);
  }, []);

  // 向 viewer26 iframe 发送命令（必须用 iframe.contentWindow，window.postMessage 跨域不送达 iframe）
  const postToEngine = useCallback((msg: any) => {
    try {
      const f = document.querySelector('iframe.ann-v2-viewer') as HTMLIFrameElement | null;
      if (f && f.contentWindow) f.contentWindow.postMessage(msg, '*');
      else window.postMessage(msg, '*');
    } catch { /* 跨域或 iframe 未就绪时静默 */ }
  }, []);

  // ========== 标注同步到 viewer26 原生 3D 标注系统 ==========
  //   不再用 DOM overlay 自己渲染（坐标换算易错、无遮挡检测），而是把 annotations
  //   全量下发给引擎，复用引擎原生标注：世界坐标附着模型、像素级定位、背面遮挡、tooltip。
  //   编辑模式下每次 annotations 变化都重新 sync（进入编辑态引擎即渲染，非编辑态清空）。
  useEffect(() => {
    if (!engineReady) return;
    const list = (editing ? annotations : []).filter(a => a && a.position && a.position.length === 3);
    postToEngine({ type: 'annotation:sync', annotations: list });
  }, [engineReady, annotations, editing, postToEngine]);

  // ---------- 同步背景与装饰到 viewer26 引擎 ----------
  // 当 background.applyToEngine=true 且 engineReady 时下发
  useEffect(() => {
    if (!engineReady || !background.applyToEngine) return;
    if (background.mode === 'color') {
      postToEngine({ type: 'background', mode: 'color', color: background.color });
    } else if (background.mode === 'gradient') {
      postToEngine({ type: 'background', mode: 'gradient', gradient: background.gradient });
    } else if (background.mode === 'image' && background.imageUrl) {
      postToEngine({ type: 'background', mode: 'image', imageUrl: background.imageUrl });
    } else if (background.mode === 'skybox' && background.imageUrl) {
      postToEngine({ type: 'background', mode: 'skybox', skyboxUrl: background.imageUrl });
    }
  }, [engineReady, background, postToEngine]);

  // 同步装饰
  useEffect(() => {
    if (!engineReady) return;
    postToEngine({ type: 'decoration', action: 'fog', enabled: decoration.fog.enabled, fogStart: decoration.fog.fogStart, fogEnd: decoration.fog.fogEnd, fogColor: decoration.fog.fogColor });
    postToEngine({ type: 'decoration', action: 'light', intensity: decoration.lightIntensity });
  }, [engineReady, decoration.fog.enabled, decoration.fog.fogStart, decoration.fog.fogEnd, decoration.fog.fogColor, decoration.lightIntensity, postToEngine]);

  // 选择工具：切换到对应工具设置面板（或图层面板），并记录激活设置
  const handleSelectTool = useCallback((toolId: ToolType) => {
    if (toolId === 'layer') {
      setActiveTool(toolId);
      setActiveToolSettings(null);
      setPanelTab('layers');
      return;
    }
    setActiveTool(toolId);
    setActiveToolSettings(TOOL_SETTINGS[toolId] || null);
    setPanelTab('tool');
  }, []);

  const handleAdd = useCallback(() => {
    if (!editing) return;
    // 进入拾取模式：广播 pick 命令给 viewer26 iframe，点击模型表面后回传世界坐标
    setPlacingMode(true);
    setPlacingMsg(isZh ? '🎯 请在模型表面点击以放置标注（ESC 取消）' : '🎯 Click model surface to place pin (ESC to cancel)');
    const sendPick = () => postToEngine({ type: 'pick', once: true });
    if (engineReady) {
      sendPick();
    } else {
      // 引擎未就绪，等待 viewer:ready 后再发（避免消息丢失）
      const waitReady = (e: MessageEvent) => {
        if (e.data && e.data.type === 'viewer:ready') {
          window.removeEventListener('message', waitReady);
          sendPick();
        }
      };
      window.addEventListener('message', waitReady);
      window.setTimeout(() => window.removeEventListener('message', waitReady), 5000);
    }
  }, [editing, isZh, engineReady, postToEngine]);

  useEffect(() => {
    if (!placingMode) return;
    let fallbackTimer: number | undefined;
    const onMsg = (e: MessageEvent) => {
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'pick:result' && Array.isArray(d.position) && d.position.length === 3) {
        if (fallbackTimer) window.clearTimeout(fallbackTimer);
        const pos: [number, number, number] = [d.position[0], d.position[1], d.position[2]];
        // ★ S1 两步走第一步：缓存命中点 + 打开中央模态（确认后才落点），其域标准交互
        setPendingPick(pos);
        setPlacingMode(false);
        setPlacingMsg('');
        setEditModalOpen(true);
      } else if (d.type === 'pick:error') {
        console.warn('[AnnotationEditor] pick 失败，降级为原点创建:', d.message);
        if (fallbackTimer) window.clearTimeout(fallbackTimer);
        setPendingPick([0, 0, 0]);
        setPlacingMode(false);
        setPlacingMsg('');
        setEditModalOpen(true);
      } else if (d.type === 'pick:done') {
        setPlacingMode(false);
        setPlacingMsg('');
      }
    };
    // 健壮兜底：发出 pick 后 1.5s 内未收到结果/错误，缓存原点并弹模态（防止引擎未就绪导致卡死）
    fallbackTimer = window.setTimeout(() => {
      console.warn('[AnnotationEditor] pick 超时，降级为原点创建');
      setPendingPick([0, 0, 0]);
      setPlacingMode(false);
      setPlacingMsg('');
      setEditModalOpen(true);
    }, 1500);
    window.addEventListener('message', onMsg);
    // ESC 在捕获阶段处理（早于 iframe 内 PlayCanvas 的 keydown），确保放置模式可退出
    const escCapture = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (fallbackTimer) window.clearTimeout(fallbackTimer);
        setPlacingMode(false);
        setPlacingMsg('');
        postToEngine({ type: 'pick', enable: false });
      }
    };
    window.addEventListener('keydown', escCapture, true);
    return () => {
      window.removeEventListener('message', onMsg);
      window.removeEventListener('keydown', escCapture, true);
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placingMode, annotations, pushUndo, isZh]);

  // 在指定世界坐标放置新标注（按 activeTool 类型创建对应标注；★ S1 支持模态表单 patch 覆盖）
  const placeAnnotationAt = useCallback((
    pos: [number, number, number],
    patch?: Partial<Pick<ExtendedAnnotation, 'title' | 'subtitle' | 'description' | 'links' | 'media'>>,
  ) => {
    const seqNum = annotations.length + 1;
    const baseAnn: ExtendedAnnotation = {
      id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: activeTool === 'select' ? 'pin' : (activeTool as ExtendedAnnotation['type']),
      number: seqNum,
      title: patch?.title ?? (() => {
        switch (activeTool) {
          case 'text': return isZh ? `文字标牌 ${seqNum}` : `Text ${seqNum}`;
          case 'measure': return isZh ? `测距 ${seqNum}` : `Measure ${seqNum}`;
          case 'shape': return isZh ? `区域 ${seqNum}` : `Shape ${seqNum}`;
          default: return `${isZh ? '标注' : 'Pin'} ${seqNum}`;
        }
      })(),
      subtitle: patch?.subtitle,
      description: patch?.description ?? '',
      richContent: '',
      position: pos,
      points: [pos],
      links: patch?.links,
      media: patch?.media,
      color: COLOR_PRESETS[annotations.length % COLOR_PRESETS.length],
      size: 24,
      opacity: 1,
      shadow: true,
      strokeColor: 'rgba(255,255,255,0.3)',
      strokeWidth: 1,
      animation: 'pulse',
      locked: false,
      visible: true,
      order: annotations.length,
      severity: 'info',
      status: 'todo',
      category: '',
      owner: '',
      dueDate: '',
      priority: 3,
      tags: [],
      quantity: 1,
      rating: 0,
      standardValue: 0,
      measureValue: 0,
      measureUnit: 'cm',
      images: [],
      decorBg: '',
      decorLeader: '',
      decorBorder: 'solid',
      decorRadius: 6,
      decorFontSize: 13,
      decorIcon: '',
    };
    // 按类型额外补充默认值
    if (activeTool === 'measure') {
      baseAnn.measureValue = 10;
      baseAnn.measureUnit = 'cm';
      baseAnn.standardValue = 10;
    } else if (activeTool === 'shape') {
      baseAnn.measureValue = 1;
      baseAnn.measureUnit = 'm';
      baseAnn.standardValue = 1;
    } else if (activeTool === 'text') {
      baseAnn.richContent = isZh ? '这是一段说明文字...' : 'Some description...';
      baseAnn.decorBg = 'rgba(15,17,23,0.92)';
    }
    // 合并工具设置面板的默认值
    const curType = baseAnn.type || 'pin';
    const defaults = toolDefaults[curType] || {};
    if (defaults.size) baseAnn.size = defaults.size;
    if (defaults.color) baseAnn.color = defaults.color;
    if (defaults.animation) baseAnn.animation = defaults.animation;
    if (defaults.fontSize) baseAnn.decorFontSize = defaults.fontSize;
    if (defaults.bg) baseAnn.decorBg = defaults.bg;
    if (defaults.align) baseAnn.align = defaults.align;
    if (defaults.unit) baseAnn.measureUnit = defaults.unit;
    if (defaults.decimals !== undefined) baseAnn.decimals = defaults.decimals;
    if (defaults.showValue !== undefined) baseAnn.showValue = defaults.showValue;
    if (defaults.fill) baseAnn.fill = defaults.fill;
    if (defaults.stroke) baseAnn.decorLeader = defaults.stroke;
    if (defaults.borderStyle) baseAnn.decorBorder = defaults.borderStyle;
    if (defaults.fillOpacity !== undefined) baseAnn.fillOpacity = defaults.fillOpacity;
    if (baseAnn.type === 'measure' && defaults.unit) {
      baseAnn.measureUnit = defaults.unit;
    }
    pushUndo([...annotations]);
    setAnnotations(prev => [...prev, baseAnn]);
    setSelectedIds(new Set([baseAnn.id]));
    setPanelTab('properties');
    setPlacingMode(false);
    setPlacingMsg('');
  }, [annotations, activeTool, isZh, pushUndo, toolDefaults]);

  // ★ 中央模态：确认落点（两步走第二步）——用表单数据覆盖默认标题/副标题/详情/链接/媒体
  const handleModalConfirm = useCallback((data: AnnotationModalData) => {
    const pos = pendingPick ?? [0, 0, 0];
    placeAnnotationAt(pos, {
      title: data.title,
      subtitle: data.subtitle,
      description: data.description,
      links: data.links,
      media: data.media,
    });
    setEditModalOpen(false);
    setPendingPick(null);
  }, [pendingPick, placeAnnotationAt]);

  // 中央模态：取消（清缓存、退出拾取模式、不落点）
  const handleModalCancel = useCallback(() => {
    setEditModalOpen(false);
    setPendingPick(null);
    setPlacingMode(false);
    setPlacingMsg('');
    postToEngine({ type: 'pick', enable: false });
  }, [postToEngine]);

  const handleSave = useCallback(async () => {
    if (!currentModel?.id) return;
    if (saving) return; // 防止并发保存
    setSaving(true);
    setSaveBanner(isZh ? '💾 正在保存...' : '💾 Saving...');
    try {
      const existingMeta = currentModel.metadata_json || {};
      // ★ 全量保留标注字段（...a）：白名单曾漏掉 parentId/level/minDist/maxDist/sortOrder/
      //   popupOffset/binding/corners → 层级树与 LOD 落表即丢失（2026-08-24 修复）；
      //   后端 data 列本就是「前端完整对象」设计，白名单反而违背零迁移扩展。仅覆盖 updatedAt。
      const forBackend = annotations.map(a => ({
        ...a,
        id: a.id,
        updatedAt: new Date().toISOString(),
      }));
      const nextMeta = { ...existingMeta, annotations: forBackend };
      const token = localStorage.getItem('token');
      if (!token) {
        setSaveBanner(isZh ? '⚠️ 未登录，无法保存（请先登录）' : '⚠️ Not logged in, cannot save');
        return;
      }
      // 1) 结构化表（主真源）
      try {
        await saveAnnotations(currentModel.id, forBackend, token);
      } catch (e) {
        const msg = (e as any)?.message || '';
        if (msg.includes('401')) {
          setSaveBanner(isZh ? '⚠️ 登录已过期，请重新登录' : '⚠️ Session expired, please login again');
        } else {
          setSaveBanner(formatMessage(t.annotationEditor.saveFailed, { status: msg }));
        }
        return;
      }
      // 2) 镜像到 metadata_json.annotations（过渡期向后兼容，P5 后移除）
      try {
        const blobResp = await fetch(buildApiUrl(`/models/${currentModel.id}`), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ metadata_json: nextMeta }),
        });
        if (!blobResp.ok) {
          console.warn('[AnnotationEditor] blob 镜像保存失败（表已存，过渡期可接受）:', blobResp.status);
        }
      } catch (e) {
        console.warn('[AnnotationEditor] blob 镜像保存异常（表已存）:', e);
      }
      setCurrentModel(prev => prev ? { ...prev, metadata_json: nextMeta } : prev);
      setSaveBanner(`✅ ${formatMessage(t.annotationEditor.savedBanner, { count: annotations.length })}`);
      setRefreshKey(k => k + 1);
      setEditing(false);
      setSelectedIds(new Set());
    } catch (e) {
      setSaveBanner(formatMessage(t.annotationEditor.saveError, { message: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  }, [currentModel, annotations, isZh]);

  // ---------- 导入/导出 ----------
  // saveBanner 自动消失：成功提示（✅）3s 后自动清除；失败提示（⚠️）保持直到下次操作
  useEffect(() => {
    if (!saveBanner) return;
    if (saveBanner.startsWith('✅')) {
      const t = window.setTimeout(() => setSaveBanner(''), 3000);
      return () => window.clearTimeout(t);
    }
  }, [saveBanner]);

  const handleExportJSON = useCallback(() => {
    // 完整场景：包含 annotations + background + decoration 三部分
    const scene = {
      version: 1,
      modelId: currentModel?.id,
      modelName: currentModel?.name,
      background,
      decoration,
      annotations,
    };
    const json = JSON.stringify(scene, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `scene-${currentModel?.name || 'export'}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setSaveBanner(`✅ ${formatMessage(t.annotationEditor.exportedBanner, { count: annotations.length })}`);
  }, [annotations, background, decoration, currentModel?.name]);

  const handleImportJSON = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(String(reader.result));
        // 兼容两种格式：纯 annotations 数组 / 完整 scene 包
        let importedAnnotations: any[] = [];
        let importedBackground: BackgroundSettings | null = null;
        let importedDecoration: DecorationSettings | null = null;
        if (Array.isArray(imported)) {
          importedAnnotations = imported;
        } else if (imported && Array.isArray(imported.annotations)) {
          importedAnnotations = imported.annotations;
          if (imported.background) importedBackground = imported.background;
          if (imported.decoration) importedDecoration = imported.decoration;
        } else {
          setSaveBanner(t.annotationEditor.jsonError);
          return;
        }
        pushUndo([...annotations]);
        const mapped: ExtendedAnnotation[] = importedAnnotations.map((a: any, i: number) => ({
          id: a.id || `ann-imported-${i}`,
          title: a.title || (isZh ? '导入标注' : 'Imported'),
          description: a.description || '',
          position: Array.isArray(a.position) && a.position.length === 3
            ? [a.position[0], a.position[1], a.position[2]] as [number, number, number] : [0, 0, 0],
          color: a.color || '#ff4757',
          size: a.size || 24, opacity: a.opacity ?? 1,
          shadow: a.shadow ?? true, animation: a.animation || 'none',
          strokeColor: a.strokeColor || 'rgba(255,255,255,0.3)',
          strokeWidth: a.strokeWidth || 1,
          locked: a.locked || false, visible: a.visible !== false,
          order: a.order ?? i + annotations.length,
          icon: a.icon || '', links: a.links || [], image: a.image || '',
          // 扩展字段
          type: a.type || 'pin',
          number: a.number ?? i + 1,
          severity: a.severity, status: a.status, category: a.category,
          owner: a.owner, dueDate: a.dueDate, priority: a.priority,
          tags: Array.isArray(a.tags) ? a.tags : [],
          measureValue: a.measureValue, measureUnit: a.measureUnit,
          quantity: a.quantity, rating: a.rating, standardValue: a.standardValue,
          richContent: a.richContent || '',
          images: Array.isArray(a.images) ? a.images : [],
          points: Array.isArray(a.points) ? a.points : undefined,
          decorBg: a.decorBg, decorLeader: a.decorLeader, decorBorder: a.decorBorder,
          decorRadius: a.decorRadius, decorFontSize: a.decorFontSize, decorIcon: a.decorIcon,
        }));
        setAnnotations(prev => [...prev, ...mapped]);
        if (importedBackground) setBackground(importedBackground);
        if (importedDecoration) setDecoration(importedDecoration);
        const parts = [formatMessage(t.annotationEditor.annotationCount, { count: mapped.length })];
        if (importedBackground) parts.push(isZh ? '背景' : 'Background');
        if (importedDecoration) parts.push(isZh ? '装饰' : 'Decoration');
        setSaveBanner(formatMessage(t.annotationEditor.importedBanner, { items: parts.join(' / ') }));
      } catch { setSaveBanner(t.annotationEditor.jsonError); }
    };
    reader.readAsText(file);
    e.target.value = '';
  }, [annotations, pushUndo]);

  // ---------- 选择逻辑 ----------
  const selectedAnnotation = useMemo(
    () => selectedIds.size === 1 ? annotations.find(a => a.id === Array.from(selectedIds)[0]) || null : null,
    [selectedIds, annotations]
  );

  const filteredAnnotations = useMemo(() => {
    const base = searchQuery.trim()
      ? annotations.filter(a =>
          a.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          (a.description || '').toLowerCase().includes(searchQuery.toLowerCase())
        )
      : annotations;
    return [...base].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }, [annotations, searchQuery]);

  // ---------- 快捷键 ----------
  useEffect(() => {
    if (!editing) return;
    const handler = (e: KeyboardEvent) => {
      // 忽略输入框内的快捷键
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        e.shiftKey ? handleRedo() : handleUndo();
        return;
      }
      // 工具快捷键
      const toolMap: Record<string, ToolType> = { v: 'select', p: 'pin', t: 'text', m: 'measure', r: 'shape', l: 'layer' };
      if (toolMap[key] && !e.ctrlKey && !e.metaKey && !e.altKey) {
        handleSelectTool(toolMap[key]);
        return;
      }
      if (key === 'delete' || key === 'backspace') {
        if (selectedIds.size > 0) { e.preventDefault(); handleDeleteSelected(); }
      }
      if (key === 'escape') {
        if (placingMode) {
          setPlacingMode(false);
          setPlacingMsg('');
          postToEngine({ type: 'pick', enable: false });
        } else {
          setSelectedIds(new Set());
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editing, handleUndo, handleRedo, handleDeleteSelected, selectedIds, handleSelectTool]);

  // 切换到图层 Tab 时自动聚焦搜索框
  useEffect(() => {
    if (panelTab === 'layers') {
      const t = window.setTimeout(() => searchInputRef.current?.focus(), 50);
      return () => window.clearTimeout(t);
    }
  }, [panelTab]);

  // ---------- 渲染 ----------
  const modelUrl = currentModel?.stream_url || currentModel?.model_url || '';
  const isStreaming = !!(currentModel?.has_streaming || currentModel?.stream_url);

  return (
    <div className="ann-editor-v2">
      {/* ==================== 顶部操作栏 ==================== */}
      <header className="ann-v2-topbar">
        <div className="ann-v2-topbar-left">
          <span className="ann-v2-logo">📌</span>
              <span className="ann-v2-title">{t.annotationEditor.title}</span>
          <span className="ann-v2-model-name">{currentModel?.name || t.annotationEditor.noModel}</span>
          <button
            className={`ann-v2-btn ann-v2-btn-text ${showSwitcher ? 'ann-v2-btn-active' : ''}`}
            onClick={() => setShowSwitcher(v => !v)}
            title={t.annotationEditor.switchModel}
          >
            🗂 {t.annotationEditor.models}
          </button>
          {loading && <span className="ann-v2-status-badge ann-v2-status-loading">⏳ {isZh ? '加载中' : 'Loading'}</span>}
          {error && <span className="ann-v2-status-badge ann-v2-status-error">⚠️ {error}</span>}
          {saveBanner && (
            <span className="ann-v2-banner">{saveBanner}</span>
          )}
        </div>

        <div className="ann-v2-topbar-center">
          {/* 撤销/重做 */}
          <button className="ann-v2-btn ann-v2-btn-icon" onClick={handleUndo} disabled={undoStack.length === 0} title={t.annotationEditor.undoTooltip}>
            ↩
          </button>
          <button className="ann-v2-btn ann-v2-btn-icon" onClick={handleRedo} disabled={redoStack.length === 0} title={t.annotationEditor.redoTooltip}>
            ↪
          </button>
          <div className="ann-v2-sep" />

          {/* 导出/导入 */}
          <button className="ann-v2-btn" onClick={handleExportJSON} disabled={annotations.length === 0}>
            📥 {isZh ? '导出JSON' : 'Export'}
          </button>
          <label className="ann-v2-btn ann-v2-btn-label">
            📤 {isZh ? '导入JSON' : 'Import'}
            <input type="file" accept=".json" onChange={handleImportJSON} hidden />
          </label>
          <div className="ann-v2-sep" />

          {/* 帮助 */}
          <button className={`ann-v2-btn ann-v2-btn-icon ${showHelp ? 'ann-v2-btn-active' : ''}`} onClick={() => setShowHelp(v => !v)} title={isZh ? '帮助' : 'Help'}>
            ?
          </button>
          <div className="ann-v2-sep" />
          {/* 背景快捷 */}
          <button
            className={`ann-v2-btn ann-v2-btn-icon ${panelTab === 'background' ? 'ann-v2-quick-btn-active' : ''}`}
            onClick={() => setPanelTab(panelTab === 'background' ? 'properties' : 'background')}
            title={isZh ? '背景图（颜色/渐变/图片/HDRI）' : 'Background editor'}
          >🎨</button>
          {/* 装饰快捷 */}
          <button
            className={`ann-v2-btn ann-v2-btn-icon ${panelTab === 'decoration' ? 'ann-v2-quick-btn-active' : ''}`}
            onClick={() => setPanelTab(panelTab === 'decoration' ? 'properties' : 'decoration')}
            title={isZh ? '装饰（光晕/粒子/雾/光效）' : 'Decoration editor'}
          >✨</button>
        </div>

        <div className="ann-v2-topbar-right">
          {!editing ? (
              <button className="ann-v2-btn ann-v2-btn-primary" onClick={handleStartEdit} disabled={!editable}>
              ✏️ {t.annotationEditor.enterEdit}
            </button>
          ) : (
            <>
              <button className="ann-v2-btn" onClick={handleCancel}>✕ {t.annotationEditor.cancel}</button>
              <button className="ann-v2-btn ann-v2-btn-primary" onClick={handleSave} disabled={saving}>
                {saving ? '⏳...' : '💾 ' + t.annotationEditor.save}
              </button>
            </>
          )}
        </div>
      </header>

      {/* ==================== 帮助提示条 ==================== */}
      {showHelp && (
        <div className="ann-v2-help-bar">
          <span>{isZh ? '💡 提示：' : '💡 Tips: '}</span>
          {isZh ? (
            <>
              进入编辑模式 → 点击模型表面添加标注 · 点击Pin可编辑/删除 ·
              键盘 V(选择) P(标注) T(文字) M(测量) R(形状) L(图层) ·
              Ctrl+Z 撤销 · Delete 删除选中 · ESC 取消选择
            </>
          ) : (
            <>
              Edit mode → Click model surface to add pin · Click pin to edit/delete ·
              Shortcuts: V(Select) P(Pin) T(Text) M(Measure) R(Shape) L(Layers) ·
              Ctrl+Z Undo · Delete removes selected · ESC deselect
            </>
          )}
        </div>
      )}

      {/* ==================== 主体三栏布局 ==================== */}
      <div className="ann-v2-main">
        {/* ====== 左侧工具栏 ====== */}
        <aside className="ann-v2-toolbar" role="toolbar" aria-label={t.annotationEditor.title}>
          <div className="ann-v2-toolbar-group">
            {TOOLS.slice(0, 3).map(tool => (
              <button
                key={tool.id}
                className={`ann-v2-tool-btn ${activeTool === tool.id ? 'ann-v2-tool-active' : ''} ${!editing ? 'ann-v2-tool-disabled' : ''}`}
                onClick={() => {
                  if (!editing) return;
                  handleSelectTool(tool.id);
                }}
                disabled={!editing}
                title={`${(isZh ? tool.labelZh : tool.label)} (${tool.shortcut})`}
                data-tip={`${(isZh ? tool.labelZh : tool.label)} (${tool.shortcut})`}
                aria-label={`${(isZh ? tool.labelZh : tool.label)} (${tool.shortcut})`}
                aria-pressed={activeTool === tool.id}
              >
                <span className="ann-v2-tool-icon">{tool.icon}</span>
                <span className="ann-v2-tool-label">{(isZh ? tool.labelZh : tool.label)}</span>
              </button>
            ))}
          </div>
          <div className="ann-v2-tool-group-label">{isZh ? '标注' : 'Markup'}</div>
          <div className="ann-v2-toolbar-group">
            {TOOLS.slice(3).map(tool => (
              <button
                key={tool.id}
                className={`ann-v2-tool-btn ${activeTool === tool.id ? 'ann-v2-tool-active' : ''} ${!editing ? 'ann-v2-tool-disabled' : ''}`}
                onClick={() => {
                  if (!editing) return;
                  handleSelectTool(tool.id);
                }}
                disabled={!editing}
                title={`${(isZh ? tool.labelZh : tool.label)} (${tool.shortcut})`}
                data-tip={`${(isZh ? tool.labelZh : tool.label)} (${tool.shortcut})`}
                aria-label={`${(isZh ? tool.labelZh : tool.label)} (${tool.shortcut})`}
                aria-pressed={activeTool === tool.id}
              >
                <span className="ann-v2-tool-icon">{tool.icon}</span>
                <span className="ann-v2-tool-label">{(isZh ? tool.labelZh : tool.label)}</span>
              </button>
            ))}
          </div>
          <div className="ann-v2-toolbar-spacer" />
          {editing && (
            <div className="ann-v2-toolbar-group">
              <button
                className="ann-v2-tool-btn"
                onClick={handleAdd}
                title={isZh ? '新增标注 (+)' : 'New Pin (+)'}
                data-tip={isZh ? '新增标注 (+)' : 'New Pin (+)'}
              >
                <span className="ann-v2-tool-icon">+</span>
              </button>
            </div>
          )}
        </aside>

        {/* ====== 中间画布区域 ====== */}
        <main className="ann-v2-canvas">
          {currentModel ? (
            <>
              <AnnotationLayer
                modelId={currentModel.id}
                modelUrl={modelUrl}
                isStreaming={isStreaming}
                editing={editing}
                refreshKey={refreshKey}
                className="ann-v2-viewer"
              />

            </>
          ) : (
            <div className="ann-v2-empty-canvas">
              <span className="ann-v2-empty-icon">📦</span>
              <span>{isZh ? '请选择一个模型开始标注' : 'Select a model to start annotating'}</span>
            </div>
          )}

          {/* 模型切换侧栏 */}
          {showSwitcher && (
            <ModelSwitcherSidebar
              activeModelId={currentModel?.id}
              onModelChange={(m) => setCurrentModel(m)}
              onClose={() => setShowSwitcher(false)}
              visible
              side={switcherSide}
            />
          )}

          {/* 全局粒子装饰（开启时叠加在画布上） */}
          {decoration.globalParticles && (
            <div className="ann-v2-particles-layer" aria-hidden="true">
              {Array.from({ length: 28 }).map((_, i) => {
                const left = (i * 37) % 100;
                const delay = (i % 10) * 0.6;
                const size = 2 + (i % 4) * 2;
                return (
                  <span
                    key={i}
                    className="ann-v2-particle"
                    style={{
                      left: `${left}%`,
                      animationDelay: `${delay}s`,
                      width: `${size}px`,
                      height: `${size}px`,
                    }}
                  />
                );
              })}
            </div>
          )}

          {/* 拾取放置模式反馈层 */}
          {placingMode && (
            <div className="ann-v2-placing-overlay" onClick={() => {
              setPlacingMode(false);
              setPlacingMsg('');
              postToEngine({ type: 'pick', enable: false });
            }}>
              <div className="ann-v2-placing-toast">🎯 {placingMsg}</div>
            </div>
          )}
        </main>

        {/* ====== 右侧属性面板 ====== */}
        <aside className="ann-v2-panel">
          {/* 面板 Tab 切换 */}
          <div className="ann-v2-panel-tabs">
            <button
              className={`ann-v2-panel-tab ${panelTab === 'tool' ? 'ann-v2-panel-tab-active' : ''}`}
              onClick={() => setPanelTab('tool')}
              title={isZh ? '当前工具设置' : 'Active tool settings'}
            >
              🛠 {isZh ? '工具' : 'Tool'}
            </button>
            <button
              className={`ann-v2-panel-tab ${panelTab === 'properties' ? 'ann-v2-panel-tab-active' : ''}`}
              onClick={() => setPanelTab('properties')}
              title={isZh ? '选中标注后编辑属性' : 'Edit annotation properties'}
            >
              ⚙️ {isZh ? '属性' : 'Props'}
            </button>
            <button
              className={`ann-v2-panel-tab ${panelTab === 'layers' ? 'ann-v2-panel-tab-active' : ''}`}
              onClick={() => setPanelTab('layers')}
              title={isZh ? '管理所有标注图层' : 'Manage all annotations'}
            >
              ☰ {isZh ? '图层' : 'Layers'}
              <span className="ann-v2-panel-tab-count">{annotations.length}</span>
            </button>
            <button
              className={`ann-v2-panel-tab ${panelTab === 'background' ? 'ann-v2-panel-tab-active' : ''}`}
              onClick={() => setPanelTab('background')}
              title={isZh ? '背景图：颜色/渐变/上传图片' : 'Background editor'}
            >
              🎨 {isZh ? '背景' : 'BG'}
            </button>
            <button
              className={`ann-v2-panel-tab ${panelTab === 'decoration' ? 'ann-v2-panel-tab-active' : ''}`}
              onClick={() => setPanelTab('decoration')}
              title={isZh ? '装饰：光晕/粒子/雾/光效' : 'Decoration editor'}
            >
              ✨ {isZh ? '装饰' : 'FX'}
            </button>
          </div>

          {/* ---- 工具设置 Tab ---- */}
          {panelTab === 'tool' && (
            <div className="ann-v2-panel-content ann-v2-tool-panel">
              {activeToolSettings ? (
                <>
                  {/* 工具头 */}
                  <div className="ann-v2-tool-header">
                    <span className="ann-v2-tool-header-icon">{activeToolSettings.icon}</span>
                    <div className="ann-v2-tool-header-info">
                      <div className="ann-v2-tool-header-title">{isZh ? activeToolSettings.titleZh : activeToolSettings.titleEn}</div>
                      <div className="ann-v2-tool-header-desc">{isZh ? activeToolSettings.descZh : activeToolSettings.descEn}</div>
                    </div>
                  </div>
                  {/* 工具说明（无字段工具显示说明） */}
                  {activeToolSettings.fields.length === 0 && (
                    <div className="ann-v2-tool-empty">
                      <span className="ann-v2-tool-empty-icon">ℹ️</span>
                      <span className="ann-v2-tool-empty-text">
                        {isZh ? '该工具无参数设置。' : 'This tool has no parameters.'}
                        {activeToolSettings.titleZh === '选择' ? (isZh ? '点击画布选中标注，Delete 删除。' : 'Click annotation to select, Delete to remove.') : ''}
                      </span>
                    </div>
                  )}
                  {/* 工具设置字段 */}
                  {activeToolSettings.fields.map(field => {
                    const curType = activeToolSettings.defaultType;
                    const curVal = toolDefaults[curType]?.[field.key];
                    return (
                      <div className="ann-v2-prop-section" key={field.key}>
                        <div className="ann-v2-prop-section-title">
                          {isZh ? field.labelZh : field.labelEn}
                          {field.unit && <span className="ann-v2-props-unit">{field.unit}</span>}
                        </div>
                        <div className="ann-v2-prop-section-body">
                          {field.type === 'slider' && (
                            <div className="ann-v2-prop-row">
                              <input
                                type="range"
                                min={field.min} max={field.max} step={field.step}
                                className="ann-v2-props-range"
                                value={curVal ?? field.defaultValue ?? 0}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  setToolDefaults(prev => ({ ...prev, [curType]: { ...prev[curType], [field.key]: v } }));
                                }}
                              />
                              <span className="ann-v2-prop-value">
                                {curVal ?? field.defaultValue ?? 0}{field.unit ? ' ' + field.unit : ''}
                              </span>
                            </div>
                          )}
                          {field.type === 'select' && (
                            <select
                              className="ann-v2-props-input"
                              value={String(curVal ?? field.defaultValue ?? '')}
                              onChange={(e) => {
                                const v = e.target.value;
                                setToolDefaults(prev => ({ ...prev, [curType]: { ...prev[curType], [field.key]: v } }));
                              }}
                            >
                              {(field.options || []).map(opt => (
                                <option key={opt} value={opt}>{opt}</option>
                              ))}
                            </select>
                          )}
                          {field.type === 'toggle' && (
                            <label className="ann-v2-toggle">
                              <input
                                type="checkbox"
                                checked={curVal ?? field.defaultValue ?? false}
                                onChange={(e) => {
                                  const v = e.target.checked;
                                  setToolDefaults(prev => ({ ...prev, [curType]: { ...prev[curType], [field.key]: v } }));
                                }}
                              />
                              <span>{isZh ? '启用' : 'Enable'}</span>
                            </label>
                          )}
                          {field.type === 'color' && (
                            <div className="ann-v2-color-row">
                              <input
                                type="color"
                                className="ann-v2-color-picker"
                                value={(curVal && /^#[0-9a-fA-F]{6}$/.test(curVal)) ? curVal : '#3b82f6'}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setToolDefaults(prev => ({ ...prev, [curType]: { ...prev[curType], [field.key]: v } }));
                                }}
                              />
                              <input
                                className="ann-v2-props-input ann-v2-color-hex"
                                value={curVal || ''}
                                placeholder={isZh ? '空=自动' : 'empty=auto'}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setToolDefaults(prev => ({ ...prev, [curType]: { ...prev[curType], [field.key]: v } }));
                                }}
                              />
                            </div>
                          )}
                          {field.type === 'chips' && (
                            <div className="ann-v2-prop-chips">
                              {(field.options || []).map(opt => (
                                <button
                                  key={opt}
                                  className={`ann-v2-prop-chip ${curVal === opt || (!curVal && (field.defaultValue ?? '') === opt) ? 'ann-v2-prop-chip-active' : ''}`}
                                  onClick={() => {
                                    const v = opt;
                                    setToolDefaults(prev => ({ ...prev, [curType]: { ...prev[curType], [field.key]: v } }));
                                  }}
                                >{opt}</button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {/* 重置按钮 */}
                  <div className="ann-v2-prop-section">
                    <div className="ann-v2-prop-section-body">
                      <button
                        className="ann-v2-btn ann-v2-btn-primary ann-v2-btn-full"
                        onClick={() => setToolDefaults(prev => ({ ...prev, [activeToolSettings.defaultType]: { ...DEFAULT_TOOL_DEFAULTS[activeToolSettings.defaultType] } }))}
                      >↺ {isZh ? '重置默认值' : 'Reset defaults'}</button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="ann-v2-panel-placeholder">
                  <span className="ann-v2-panel-placeholder-icon">🛠</span>
                  <span>{isZh ? '点击左侧工具以查看设置' : 'Click a tool on the left to configure'}</span>
                </div>
              )}
            </div>
          )}

          {/* ---- 属性 Tab ---- */}
          {panelTab === 'properties' && (
            <div className="ann-v2-panel-content">
              {selectedAnnotation ? (
                <PropertiesEditor
                  annotation={selectedAnnotation}
                  onUpdate={(patch) => handleUpdate(selectedAnnotation.id, patch)}
                  onDuplicate={() => handleDuplicate(selectedAnnotation.id)}
                  onDelete={() => handleDelete(selectedAnnotation.id)}
                  isZh={isZh}
                />
              ) : (
                <div className="ann-v2-panel-placeholder">
                  <span className="ann-v2-panel-placeholder-icon">🎯</span>
                  <span>{isZh ? '选择一个标注以编辑属性' : 'Select an annotation to edit properties'}</span>
                </div>
              )}
            </div>
          )}

          {/* ---- 图层 Tab ---- */}
          {panelTab === 'layers' && (
            <div className="ann-v2-panel-content">
              {/* 搜索 + 操作 */}
              <div className="ann-v2-layers-header">
                <input
                  ref={searchInputRef}
                  className="ann-v2-search"
                  placeholder={isZh ? '搜索标注...' : 'Search...'}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {editing && selectedIds.size > 0 && (
                  <button
                    className="ann-v2-btn ann-v2-btn-danger-sm"
                    onClick={handleDeleteSelected}
                    title={isZh ? '删除选中' : 'Delete selected'}
                  >
                    🗑 {selectedIds.size}
                  </button>
                )}
              </div>

              {/* 图层列表 */}
              <div className="ann-v2-layers-list">
                {filteredAnnotations.length === 0 ? (
                  <div className="ann-v2-panel-placeholder">
                    <span>{searchQuery ? (isZh ? '无匹配结果' : 'No results') : (isZh ? '暂无标注' : 'No annotations')}</span>
                  </div>
                ) : (
                  filteredAnnotations
                    .map((ann) => (
                      <LayerItem
                        key={ann.id}
                        annotation={ann}
                        isSelected={selectedIds.has(ann.id)}
                        isHovered={hoveredId === ann.id}
                        isEditing={editing}
                        onSelect={(e) => {
                          const sortedIds = filteredAnnotations.map(a => a.id);
                          setSelectedIds(prev => {
                            const n = new Set(prev);
                            // Shift 连选：选中从 lastSelectedId 到当前之间所有项
                            if (e?.shiftKey && lastSelectedRef.current) {
                              const a = sortedIds.indexOf(lastSelectedRef.current);
                              const b = sortedIds.indexOf(ann.id);
                              if (a >= 0 && b >= 0) {
                                const [lo, hi] = a < b ? [a, b] : [b, a];
                                for (let i = lo; i <= hi; i++) n.add(sortedIds[i]);
                              }
                            } else {
                              if (n.has(ann.id)) n.delete(ann.id); else n.add(ann.id);
                            }
                            return n;
                          });
                          lastSelectedRef.current = ann.id;
                          setPanelTab('properties');
                        }}
                        onToggleVisible={() => handleUpdate(ann.id, { visible: !ann.visible })}
                        onToggleLock={() => handleUpdate(ann.id, { locked: !ann.locked })}
                        onHover={setHoveredId}
                        onFocus={() => {
                          try {
                            postToEngine({ type: 'focus', position: ann.position });
                          } catch { /* 引擎未就绪时静默 */ }
                        }}
                        onDelete={() => handleDelete(ann.id)}
                        onReorder={handleReorder}
                        isZh={isZh}
                      />
                    ))
                )}
              </div>
            </div>
          )}

          {/* ---- 背景 Tab ---- */}
          {panelTab === 'background' && (
            <div className="ann-v2-panel-content ann-v2-bg-panel">
              <div className="ann-v2-prop-section">
                <div className="ann-v2-prop-section-title">{isZh ? '背景模式' : 'Mode'}</div>
                <div className="ann-v2-prop-section-body">
                  <div className="ann-v2-mode-grid">
                    {([
                      { id: 'color' as const, icon: '🎨', label: isZh ? '纯色' : 'Color' },
                      { id: 'gradient' as const, icon: '🌈', label: isZh ? '渐变' : 'Gradient' },
                      { id: 'image' as const, icon: '🖼️', label: isZh ? '图片' : 'Image' },
                      { id: 'skybox' as const, icon: '🌐', label: isZh ? 'HDRI' : 'HDRI' },
                    ] as const).map((m) => (
                      <button
                        key={m.id}
                        className={`ann-v2-mode-btn ${background.mode === m.id ? 'ann-v2-mode-btn-active' : ''}`}
                        onClick={() => setBackground({ ...background, mode: m.id })}
                      >
                        <span className="ann-v2-mode-icon">{m.icon}</span>
                        <span className="ann-v2-mode-label">{m.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {background.mode === 'color' && (
                <div className="ann-v2-prop-section">
                  <div className="ann-v2-prop-section-title">{isZh ? '纯色' : 'Color'}</div>
                  <div className="ann-v2-prop-section-body">
                    <div className="ann-v2-bg-row">
                      <input
                        type="color"
                        className="ann-v2-color-picker-lg"
                        value={background.color}
                        onChange={(e) => setBackground({ ...background, color: e.target.value })}
                      />
                      <input
                        type="text"
                        className="ann-v2-props-input"
                        value={background.color}
                        onChange={(e) => setBackground({ ...background, color: e.target.value })}
                      />
                    </div>
                    <div className="ann-v2-color-presets">
                      {['#1a1d2e', '#0f1117', '#000000', '#ffffff', '#f5f5f5', '#2a2f3e', '#3d2817', '#0a3d62'].map((c) => (
                        <button
                          key={c}
                          className="ann-v2-color-preset"
                          style={{ background: c }}
                          onClick={() => setBackground({ ...background, color: c })}
                          title={c}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {background.mode === 'gradient' && (
                <div className="ann-v2-prop-section">
                  <div className="ann-v2-prop-section-title">{isZh ? '渐变' : 'Gradient'}</div>
                  <div className="ann-v2-prop-section-body">
                    <div className="ann-v2-bg-row">
                      <label className="ann-v2-prop-label">{isZh ? '起始色' : 'From'}</label>
                      <input type="color" className="ann-v2-color-picker-sm" value={background.gradient.from}
                        onChange={(e) => setBackground({ ...background, gradient: { ...background.gradient, from: e.target.value } })} />
                    </div>
                    <div className="ann-v2-bg-row">
                      <label className="ann-v2-prop-label">{isZh ? '结束色' : 'To'}</label>
                      <input type="color" className="ann-v2-color-picker-sm" value={background.gradient.to}
                        onChange={(e) => setBackground({ ...background, gradient: { ...background.gradient, to: e.target.value } })} />
                    </div>
                    <div className="ann-v2-bg-gradient-preview" style={{
                      background: `linear-gradient(${background.gradient.angle}deg, ${background.gradient.from}, ${background.gradient.to})`
                    }} />
                    <label className="ann-v2-prop-label">{isZh ? '预设' : 'Presets'}</label>
                    <div className="ann-v2-color-presets">
                      {[
                        { from: '#1a1d2e', to: '#0f1117' },
                        { from: '#3d2817', to: '#0a3d62' },
                        { from: '#0a3d62', to: '#1e3c72' },
                        { from: '#232526', to: '#414345' },
                        { from: '#ff7e5f', to: '#feb47b' },
                      ].map((p, i) => (
                        <button
                          key={i}
                          className="ann-v2-color-preset-lg"
                          style={{ background: `linear-gradient(${background.gradient.angle}deg, ${p.from}, ${p.to})` }}
                          onClick={() => setBackground({ ...background, gradient: { ...background.gradient, from: p.from, to: p.to } })}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {(background.mode === 'image' || background.mode === 'skybox') && (
                <div className="ann-v2-prop-section">
                  <div className="ann-v2-prop-section-title">{background.mode === 'image' ? (isZh ? '上传图片' : 'Upload Image') : (isZh ? 'HDRI 环境贴图' : 'HDRI Skybox')}</div>
                  <div className="ann-v2-prop-section-body">
                    <input
                      type="text"
                      className="ann-v2-props-input"
                      placeholder={isZh ? '输入图片URL 或粘贴' : 'Image URL'}
                      value={background.imageUrl}
                      onChange={(e) => setBackground({ ...background, imageUrl: e.target.value })}
                    />
                    <label className="ann-v2-upload-btn">
                      📁 {isZh ? '本地上传' : 'Upload'}
                      <input
                        type="file"
                        accept="image/*"
                        hidden
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onload = () => setBackground({ ...background, imageUrl: reader.result as string });
                          reader.readAsDataURL(file);
                        }}
                      />
                    </label>
                    {background.imageUrl && (
                      <div className="ann-v2-bg-image-preview" style={{ background: `url(${background.imageUrl}) center/cover` }} />
                    )}
                  </div>
                </div>
              )}

              <div className="ann-v2-prop-section">
                <div className="ann-v2-prop-section-title">{isZh ? '应用' : 'Apply'}</div>
                <div className="ann-v2-prop-section-body">
                  <label className="ann-v2-toggle">
                    <input type="checkbox" checked={background.applyToEngine}
                      onChange={(e) => setBackground({ ...background, applyToEngine: e.target.checked })} />
                    <span>{isZh ? '同步到3D引擎' : 'Apply to 3D engine'}</span>
                  </label>
                  <button className="ann-v2-btn ann-v2-btn-primary ann-v2-btn-full" onClick={() => setBackground(DEFAULT_BACKGROUND)}>
                    ↺ {isZh ? '重置为默认' : 'Reset'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ---- 装饰 Tab ---- */}
          {panelTab === 'decoration' && (
            <div className="ann-v2-panel-content ann-v2-fx-panel">
              <div className="ann-v2-prop-section">
                <div className="ann-v2-prop-section-title">{isZh ? '标注级装饰' : 'Annotation FX'}</div>
                <div className="ann-v2-prop-section-body">
                  <label className="ann-v2-toggle">
                    <input type="checkbox" checked={decoration.annotationHalo}
                      onChange={(e) => setDecoration({ ...decoration, annotationHalo: e.target.checked })} />
                    <span>💡 {isZh ? '标注光晕' : 'Annotation halo'}</span>
                  </label>
                  <p className="ann-v2-prop-hint">{isZh ? '为每个 Pin 添加柔和发光效果' : 'Soft glow effect on each pin'}</p>
                </div>
              </div>

              <div className="ann-v2-prop-section">
                <div className="ann-v2-prop-section-title">{isZh ? '全局装饰' : 'Global FX'}</div>
                <div className="ann-v2-prop-section-body">
                  <label className="ann-v2-toggle">
                    <input type="checkbox" checked={decoration.globalParticles}
                      onChange={(e) => setDecoration({ ...decoration, globalParticles: e.target.checked })} />
                    <span>✨ {isZh ? '粒子效果' : 'Particle effect'}</span>
                  </label>
                  <p className="ann-v2-prop-hint">{isZh ? '在画布上叠加漂浮粒子（CPU 渲染）' : 'Floating particles overlay (CPU)'}</p>

                  <label className="ann-v2-toggle">
                    <input type="checkbox" checked={decoration.fog.enabled}
                      onChange={(e) => setDecoration({ ...decoration, fog: { ...decoration.fog, enabled: e.target.checked } })} />
                    <span>🌫 {isZh ? '雾效' : 'Fog'}</span>
                  </label>
                  {decoration.fog.enabled && (
                    <div className="ann-v2-fog-controls">
                      <div className="ann-v2-prop-row">
                        <label className="ann-v2-prop-label">{isZh ? '起始距离' : 'Start'}</label>
                        <input type="range" min="1" max="50" step="1" value={decoration.fog.fogStart}
                          onChange={(e) => setDecoration({ ...decoration, fog: { ...decoration.fog, fogStart: Number(e.target.value) } })} />
                        <span className="ann-v2-prop-value">{decoration.fog.fogStart}</span>
                      </div>
                      <div className="ann-v2-prop-row">
                        <label className="ann-v2-prop-label">{isZh ? '结束距离' : 'End'}</label>
                        <input type="range" min="10" max="200" step="1" value={decoration.fog.fogEnd}
                          onChange={(e) => setDecoration({ ...decoration, fog: { ...decoration.fog, fogEnd: Number(e.target.value) } })} />
                        <span className="ann-v2-prop-value">{decoration.fog.fogEnd}</span>
                      </div>
                      <div className="ann-v2-prop-row">
                        <label className="ann-v2-prop-label">{isZh ? '雾色' : 'Color'}</label>
                        <input type="color" value={decoration.fog.fogColor}
                          onChange={(e) => setDecoration({ ...decoration, fog: { ...decoration.fog, fogColor: e.target.value } })} />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="ann-v2-prop-section">
                <div className="ann-v2-prop-section-title">{isZh ? '补光' : 'Lighting'}</div>
                <div className="ann-v2-prop-section-body">
                  <div className="ann-v2-prop-row">
                    <label className="ann-v2-prop-label">{isZh ? '强度' : 'Intensity'}</label>
                    <input type="range" min="0.3" max="2.5" step="0.05" value={decoration.lightIntensity}
                      onChange={(e) => setDecoration({ ...decoration, lightIntensity: Number(e.target.value) })} />
                    <span className="ann-v2-prop-value">{decoration.lightIntensity.toFixed(2)}</span>
                  </div>
                </div>
              </div>

              <div className="ann-v2-prop-section">
                <div className="ann-v2-prop-section-body">
                  <button className="ann-v2-btn ann-v2-btn-primary ann-v2-btn-full" onClick={() => setDecoration(DEFAULT_DECORATION)}>
                    ↺ {isZh ? '重置为默认' : 'Reset'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* ==================== 底部状态栏（F5：独立组件，props 解耦） ==================== */}
      <StatusBar
        isZh={isZh}
        toolLabel={(() => {
          const tb = TOOLS.find(t => t.id === activeTool);
          return tb ? (isZh ? tb.labelZh : tb.label) : activeTool;
        })()}
        annotationCount={annotations.length}
        selectedCount={selectedIds.size}
        modelName={currentModel?.name}
        editing={editing}
        editingStatusText={t.annotationEditor.editingStatus}
        readOnlyText={t.annotationEditor.readOnly}
      />

      {/* ==================== 中央模态（其域两步走） ==================== */}
      <AnnotationEditModal
        open={editModalOpen}
        isZh={isZh}
        mode="create"
        position={pendingPick}
        onCancel={handleModalCancel}
        onConfirm={handleModalConfirm}
      />

      {/* ==================== 全局样式 ==================== */}
      <style>{ANN_V2_CSS}</style>
    </div>
  );
}

export default AnnotationEditorPage;

// ============================================================
// 子组件：属性编辑器（PS 风格）
// ============================================================

interface PropertiesEditorProps {
  annotation: ExtendedAnnotation;
  onUpdate: (patch: Partial<ExtendedAnnotation>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  isZh: boolean;
}

function PropertiesEditor({ annotation, onUpdate, onDuplicate, onDelete, isZh }: PropertiesEditorProps) {
  const [localTitle, setLocalTitle] = useState(annotation.title);
  const [localDesc, setLocalDesc] = useState(annotation.description);

  useEffect(() => {
    setLocalTitle(annotation.title);
    setLocalDesc(annotation.description);
  }, [annotation.id]);

  return (
    <div className="ann-v2-props">
      {/* 头部：名称 + 操作 */}
      <div className="ann-v2-props-header">
        <input
          className="ann-v2-props-title-input"
          value={localTitle}
          onChange={(e) => setLocalTitle(e.target.value)}
          onBlur={() => onUpdate({ title: localTitle || (isZh ? '标注' : 'Annotation') })}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
        <div className="ann-v2-props-actions">
          <button className="ann-v2-btn ann-v2-btn-icon-sm" onClick={onDuplicate} title={isZh ? '复制' : 'Duplicate'}>⧉</button>
          <button className="ann-v2-btn ann-v2-btn-danger-sm" onClick={onDelete} title={isZh ? '删除' : 'Delete'}>×</button>
        </div>
      </div>

      {/* 分组：基本信息 */}
      <PropSection title={isZh ? '信息' : 'Info'}>
        <PropField label={isZh ? '描述' : 'Description'}>
          <textarea
            className="ann-v2-props-textarea"
            value={localDesc}
            onChange={(e) => setLocalDesc(e.target.value)}
            onBlur={() => onUpdate({ description: localDesc })}
            rows={2}
            placeholder={isZh ? '添加描述...' : 'Add description...'}
          />
        </PropField>
        <PropField label={isZh ? '图标' : 'Icon'}>
          <input
            className="ann-v2-props-input"
            value={annotation.icon || ''}
            onChange={(e) => onUpdate({ icon: e.target.value })}
            placeholder="📌 🔍 💡 📷"
          />
        </PropField>
      </PropSection>

      {/* 分组：位置 */}
      <PropSection title={isZh ? '位置' : 'Position'}>
        <div className="ann-v2-props-row">
          {['X', 'Y', 'Z'].map((axis, idx) => (
            <PropField key={axis} label={axis} narrow>
              <input
                type="number"
                step="0.01"
                className="ann-v2-props-number"
                value={annotation.position[idx]}
                onChange={(e) => {
                  const newPos: [number, number, number] = [
                    annotation.position[0], annotation.position[1], annotation.position[2],
                  ];
                  newPos[idx] = parseFloat(e.target.value) || 0;
                  onUpdate({ position: newPos });
                }}
              />
            </PropField>
          ))}
        </div>
      </PropSection>

      {/* 分组：外观 */}
      <PropSection title={isZh ? '外观' : 'Appearance'}>
        <PropField label={isZh ? '颜色' : 'Color'}>
          <div className="ann-v2-color-row">
            <input
              type="color"
              className="ann-v2-color-picker"
              value={annotation.color || '#ff4757'}
              onChange={(e) => onUpdate({ color: e.target.value })}
            />
            <input
              className="ann-v2-props-input ann-v2-color-hex"
              value={annotation.color || ''}
              onChange={(e) => /^#[0-9a-fA-F]{6}$/.test(e.target.value) && onUpdate({ color: e.target.value })}
              maxLength={7}
            />
          </div>
          <div className="ann-v2-color-presets">
            {COLOR_PRESETS.map(c => (
              <button
                key={c}
                className={`ann-v2-color-preset ${annotation.color === c ? 'ann-v2-color-preset-active' : ''}`}
                style={{ background: c }}
                onClick={() => onUpdate({ color: c })}
              />
            ))}
          </div>
        </PropField>

        <PropField label={isZh ? '大小' : 'Size'}>
          <div className="ann-v2-props-row">
            <input
              type="range" min="12" max="64"
              className="ann-v2-props-range"
              value={annotation.size || 24}
              onChange={(e) => onUpdate({ size: parseInt(e.target.value) })}
            />
            <span className="ann-v2-props-unit">{annotation.size || 24}px</span>
          </div>
        </PropField>

        <PropField label={isZh ? '不透明度' : 'Opacity'}>
          <div className="ann-v2-props-row">
            <input
              type="range" min="0" max="100"
              className="ann-v2-props-range"
              value={Math.round((annotation.opacity ?? 1) * 100)}
              onChange={(e) => onUpdate({ opacity: parseInt(e.target.value) / 100 })}
            />
            <span className="ann-v2-props-unit">{Math.round((annotation.opacity ?? 1) * 100)}%</span>
          </div>
        </PropField>

        <PropField label={isZh ? '描边' : 'Stroke'}>
          <div className="ann-v2-props-row">
            <input
              type="color"
              className="ann-v2-color-picker-sm"
              value={/^#[0-9a-fA-F]{6}$/.test(annotation.strokeColor || '') ? annotation.strokeColor! : '#ffffff'}
              onChange={(e) => onUpdate({ strokeColor: e.target.value })}
            />
            <input
              type="range" min="0" max="8"
              className="ann-v2-props-range-sm"
              value={annotation.strokeWidth || 0}
              onChange={(e) => onUpdate({ strokeWidth: parseInt(e.target.value) })}
            />
            <span className="ann-v2-props-unit">{annotation.strokeWidth || 0}px</span>
          </div>
        </PropField>

        {/* 开关项 */}
        <PropToggle
          label={isZh ? '阴影' : 'Shadow'}
          checked={annotation.shadow ?? true}
          onChange={(v) => onUpdate({ shadow: v })}
        />
      </PropSection>

      {/* 分组：动画 */}
      <PropSection title={isZh ? '动画' : 'Animation'}>
        <PropField label={isZh ? '效果' : 'Effect'}>
          <div className="ann-v2-prop-chips">
            {(['none', 'pulse', 'bounce', 'rotate'] as const).map(anim => (
              <button
                key={anim}
                className={`ann-v2-prop-chip ${annotation.animation === anim ? 'ann-v2-prop-chip-active' : ''}`}
                onClick={() => onUpdate({ animation: anim })}
              >
                {{ none: isZh ? '无' : 'None', pulse: isZh ? '脉冲' : 'Pulse', bounce: isZh ? '弹跳' : 'Bounce', rotate: isZh ? '旋转' : 'Rotate' }[anim]}
              </button>
            ))}
          </div>
        </PropField>
      </PropSection>

      {/* ========== 类型专属字段 ========== */}
      <PropSection title={(() => {
        switch (annotation.type) {
          case 'text': return isZh ? '📝 文字标牌' : '📝 Text';
          case 'measure': return isZh ? '📏 测距标注' : '📏 Measure';
          case 'shape': return isZh ? '🔲 区域标注' : '🔲 Shape';
          default: return isZh ? '📍 点标注' : '📍 Pin';
        }
      })()}>
        <PropField label={isZh ? '序号' : 'Number'}>
          <input
            type="number"
            className="ann-v2-props-number"
            value={annotation.number ?? 1}
            onChange={(e) => onUpdate({ number: parseInt(e.target.value) || 1 })}
          />
        </PropField>
        {annotation.type === 'text' && (
          <>
            <PropField label={isZh ? '标牌内容' : 'Content'}>
              <textarea
                className="ann-v2-props-textarea"
                rows={3}
                placeholder={isZh ? '例如：缺陷 A — 钢筋外露 30cm' : 'e.g. Defect A — rebar exposed 30cm'}
                value={annotation.description || ''}
                onChange={(e) => setLocalDesc(e.target.value)}
                onBlur={() => onUpdate({ description: localDesc })}
              />
            </PropField>
          </>
        )}
        {(annotation.type === 'measure' || annotation.type === 'shape') && (
          <>
            <PropField label={isZh ? '端点数' : 'Points'}>
              <span className="ann-v2-props-badge">{annotation.points?.length || 1}</span>
              <span className="ann-v2-props-hint-inline">{isZh ? '个端点（每次创建第一个）' : 'vertices (1 by default)'}</span>
            </PropField>
            <PropField label={isZh ? '标签' : 'Label'}>
              <input
                className="ann-v2-props-input"
                value={annotation.title || ''}
                onChange={(e) => onUpdate({ title: e.target.value })}
                placeholder={isZh ? '例如：墙体厚度' : 'e.g. Wall thickness'}
              />
            </PropField>
          </>
        )}
        {annotation.type === 'shape' && (
          <PropField label={isZh ? '端点列表' : 'Points list'}>
            <div className="ann-v2-points-list">
              {(annotation.points || []).map((p, idx) => (
                <span key={idx} className="ann-v2-point-chip">
                  {idx + 1}: ({p[0].toFixed(2)}, {p[1].toFixed(2)}, {p[2].toFixed(2)})
                </span>
              ))}
            </div>
          </PropField>
        )}
      </PropSection>

      {/* ========== 数字字段 ========== */}
      <PropSection title={isZh ? '🔢 数字' : '🔢 Numbers'}>
        {(annotation.type === 'measure' || annotation.type === 'shape') && (
          <>
            <PropField label={isZh ? '测量值' : 'Value'}>
              <div className="ann-v2-props-row">
                <input
                  type="number"
                  step="0.01"
                  className="ann-v2-props-number"
                  value={annotation.measureValue ?? 0}
                  onChange={(e) => onUpdate({ measureValue: parseFloat(e.target.value) || 0 })}
                />
                <select
                  className="ann-v2-props-select-sm"
                  value={annotation.measureUnit || 'cm'}
                  onChange={(e) => onUpdate({ measureUnit: e.target.value as ExtendedAnnotation['measureUnit'] })}
                >
                  <option value="mm">mm</option>
                  <option value="cm">cm</option>
                  <option value="m">m</option>
                  <option value="km">km</option>
                  <option value="in">in</option>
                  <option value="ft">ft</option>
                  <option value="px">px</option>
                  <option value="deg">°</option>
                </select>
              </div>
            </PropField>
            <PropField label={isZh ? '标准值' : 'Standard'}>
              <div className="ann-v2-props-row">
                <input
                  type="number"
                  step="0.01"
                  className="ann-v2-props-number"
                  value={annotation.standardValue ?? 0}
                  onChange={(e) => onUpdate({ standardValue: parseFloat(e.target.value) || 0 })}
                />
                <span className="ann-v2-props-unit">{annotation.measureUnit || 'cm'}</span>
              </div>
              <div className="ann-v2-value-diff">
                {(() => {
                  const diff = (annotation.measureValue ?? 0) - (annotation.standardValue ?? 0);
                  const sign = diff > 0 ? '+' : '';
                  const color = diff > 0 ? '#ff6b6b' : diff < 0 ? '#51cf66' : 'var(--ann-text-muted)';
                  return (
                    <span style={{ color, fontSize: 11, fontWeight: 600 }}>
                      {sign}{diff.toFixed(2)} {annotation.measureUnit || 'cm'}
                      {Math.abs(diff) > 0 && (Math.abs(diff) / Math.max(0.01, Math.abs(annotation.standardValue ?? 1))) > 0.1 && (
                        <span style={{ marginLeft: 6, color: 'var(--ann-text-muted)' }}>{isZh ? '（超出±10%）' : ' (±10% out)'}</span>
                      )}
                    </span>
                  );
                })()}
              </div>
            </PropField>
          </>
        )}
        <PropField label={isZh ? '数量' : 'Quantity'}>
          <input
            type="number"
            min="0"
            className="ann-v2-props-number"
            value={annotation.quantity ?? 1}
            onChange={(e) => onUpdate({ quantity: parseInt(e.target.value) || 0 })}
          />
        </PropField>
        <PropField label={isZh ? '评分' : 'Rating'}>
          <div className="ann-v2-rating-stars">
            {[1, 2, 3, 4, 5].map(n => (
              <button
                key={n}
                className={`ann-v2-star ${(annotation.rating ?? 0) >= n ? 'ann-v2-star-active' : ''}`}
                onClick={() => onUpdate({ rating: (annotation.rating === n ? 0 : n) })}
                title={`${n} ★`}
              >★</button>
            ))}
            <span className="ann-v2-props-hint-inline">{annotation.rating ?? 0}/5</span>
          </div>
        </PropField>
      </PropSection>

      {/* ========== 标准字段 ========== */}
      <PropSection title={isZh ? '📋 标准' : '📋 Standards'}>
        <PropField label={isZh ? '严重程度' : 'Severity'}>
          <div className="ann-v2-prop-chips">
            {(['info', 'low', 'medium', 'high', 'critical'] as const).map(sev => (
              <button
                key={sev}
                className={`ann-v2-severity-chip ann-v2-severity-${sev} ${annotation.severity === sev ? 'ann-v2-chip-active' : ''}`}
                onClick={() => onUpdate({ severity: sev })}
                title={sev}
              >
                {({ info: 'ℹ️', low: '🟢', medium: '🟡', high: '🟠', critical: '🔴' } as any)[sev]}
                <span>{({ info: isZh ? '信息' : 'Info', low: isZh ? '低' : 'Low', medium: isZh ? '中' : 'Med', high: isZh ? '高' : 'High', critical: isZh ? '紧急' : 'Critical' } as any)[sev]}</span>
              </button>
            ))}
          </div>
        </PropField>
        <PropField label={isZh ? '状态' : 'Status'}>
          <select
            className="ann-v2-props-input"
            value={annotation.status || 'todo'}
            onChange={(e) => onUpdate({ status: e.target.value as ExtendedAnnotation['status'] })}
          >
            <option value="todo">📌 {isZh ? '待办' : 'To Do'}</option>
            <option value="doing">⚙️ {isZh ? '进行中' : 'In Progress'}</option>
            <option value="review">👁 {isZh ? '评审中' : 'Review'}</option>
            <option value="done">✅ {isZh ? '已完成' : 'Done'}</option>
            <option value="blocked">🚫 {isZh ? '阻塞' : 'Blocked'}</option>
          </select>
        </PropField>
        <PropField label={isZh ? '优先级' : 'Priority'}>
          <div className="ann-v2-priority-bar">
            {[0, 1, 2, 3, 4, 5].map(n => (
              <button
                key={n}
                className={`ann-v2-priority-cell ${(annotation.priority ?? 0) >= n ? 'ann-v2-priority-cell-active' : ''}`}
                onClick={() => onUpdate({ priority: n })}
                style={{ background: n > 0 ? `hsl(${(5 - n) * 30}, 70%, 55%)` : undefined }}
                title={n === 0 ? (isZh ? '清除' : 'Clear') : `P${n}`}
              />
            ))}
            <span className="ann-v2-props-hint-inline">P{annotation.priority ?? 0}</span>
          </div>
        </PropField>
        <PropField label={isZh ? '类别' : 'Category'}>
          <input
            className="ann-v2-props-input"
            value={annotation.category || ''}
            onChange={(e) => onUpdate({ category: e.target.value })}
            placeholder={isZh ? '如：结构 / 电气 / 给排水' : 'e.g. structure / electrical / plumbing'}
          />
        </PropField>
        <PropField label={isZh ? '负责人' : 'Owner'}>
          <input
            className="ann-v2-props-input"
            value={annotation.owner || ''}
            onChange={(e) => onUpdate({ owner: e.target.value })}
            placeholder={isZh ? '姓名 / 工号' : 'name / id'}
          />
        </PropField>
        <PropField label={isZh ? '截止日期' : 'Due date'}>
          <input
            type="date"
            className="ann-v2-props-input"
            value={annotation.dueDate || ''}
            onChange={(e) => onUpdate({ dueDate: e.target.value })}
          />
        </PropField>
        <PropField label={isZh ? '标签' : 'Tags'}>
          <div className="ann-v2-tags-row">
            {(annotation.tags || []).map((tag, idx) => (
              <span key={idx} className="ann-v2-tag-chip">
                #{tag}
                <button
                  className="ann-v2-tag-remove"
                  onClick={() => onUpdate({ tags: (annotation.tags || []).filter((_, i) => i !== idx) })}
                  title={isZh ? '删除标签' : 'Remove tag'}
                >×</button>
              </span>
            ))}
            <input
              className="ann-v2-tag-input"
              placeholder={isZh ? '+ 添加标签后回车' : '+ add tag, Enter'}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const v = (e.target as HTMLInputElement).value.trim();
                  if (v && !(annotation.tags || []).includes(v)) {
                    onUpdate({ tags: [...(annotation.tags || []), v] });
                    (e.target as HTMLInputElement).value = '';
                  }
                }
              }}
            />
          </div>
        </PropField>
      </PropSection>

      {/* ========== 内容字段 ========== */}
      <PropSection title={isZh ? '📝 内容' : '📝 Content'}>
        <PropField label={isZh ? '富文本描述' : 'Rich text'}>
          <textarea
            className="ann-v2-props-textarea ann-v2-props-textarea-rich"
            rows={5}
            placeholder={isZh ? '支持多段文字、列表、换行...' : 'Multi-line content...'}
            value={annotation.richContent || ''}
            onChange={(e) => onUpdate({ richContent: e.target.value })}
          />
        </PropField>
        <PropField label={isZh ? '插入模板' : 'Templates'}>
          <div className="ann-v2-tpl-chips">
            {[
              { id: 'defect', label: isZh ? '缺陷' : 'Defect', text: '⚠️ 缺陷描述：\n• 位置：\n• 严重度：\n• 处置建议：' },
              { id: 'progress', label: isZh ? '进度' : 'Progress', text: '📊 进度更新：\n• 完成度：\n• 下一步：\n• 备注：' },
              { id: 'spec', label: isZh ? '规格' : 'Spec', text: '📐 规格说明：\n• 尺寸：\n• 材质：\n• 标准：' },
            ].map(t => (
              <button
                key={t.id}
                className="ann-v2-prop-chip"
                onClick={() => onUpdate({ richContent: (annotation.richContent || '') + (annotation.richContent ? '\n\n' : '') + t.text })}
              >{t.label}</button>
            ))}
          </div>
        </PropField>
      </PropSection>

      {/* ========== 图片字段 ========== */}
      <PropSection title={isZh ? '🖼 图片' : '🖼 Images'}>
        <PropField label={isZh ? '附加图片' : 'Attachments'}>
          <div className="ann-v2-image-wall">
            {(annotation.images || []).map((img, idx) => (
              <div key={idx} className="ann-v2-image-thumb">
                <img src={img} alt={`ref-${idx}`} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                <button
                  className="ann-v2-image-remove"
                  onClick={() => onUpdate({ images: (annotation.images || []).filter((_, i) => i !== idx) })}
                  title={isZh ? '删除' : 'Remove'}
                >×</button>
              </div>
            ))}
            <label className="ann-v2-image-add">
              +
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  if (files.length === 0) return;
                  Promise.all(files.map(f => new Promise<string>((resolve) => {
                    const r = new FileReader();
                    r.onload = () => resolve(r.result as string);
                    r.readAsDataURL(f);
                  }))).then(urls => onUpdate({ images: [...(annotation.images || []), ...urls] }));
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </PropField>
        <PropField label={isZh ? '图片 URL' : 'Image URL'}>
          <input
            className="ann-v2-props-input"
            value={(annotation.images || [])[0] || ''}
            onChange={(e) => {
              const v = e.target.value;
              const imgs = annotation.images || [];
              onUpdate({ images: v ? [v, ...imgs.slice(1)] : imgs.slice(1) });
            }}
            placeholder={isZh ? '或粘贴图片地址' : 'Or paste image URL'}
          />
        </PropField>
      </PropSection>

      {/* ========== 背景装饰 ========== */}
      <PropSection title={isZh ? '🎨 背景装饰' : '🎨 Decoration'}>
        <PropField label={isZh ? '标签背景' : 'Label BG'}>
          <div className="ann-v2-color-row">
            <input
              type="color"
              className="ann-v2-color-picker"
              value={(annotation.decorBg && /^#[0-9a-fA-F]{6}$/.test(annotation.decorBg)) ? annotation.decorBg : '#1a1d2e'}
              onChange={(e) => onUpdate({ decorBg: e.target.value })}
            />
            <input
              className="ann-v2-props-input ann-v2-color-hex"
              value={annotation.decorBg || ''}
              onChange={(e) => onUpdate({ decorBg: e.target.value })}
              placeholder="rgba(15,17,23,0.92)"
            />
          </div>
          <div className="ann-v2-bg-presets">
            {[
              { name: '深色', nameEn: 'Dark', v: 'rgba(15,17,23,0.92)' },
              { name: '浅色', nameEn: 'Light', v: 'rgba(255,255,255,0.92)' },
              { name: '玻璃', nameEn: 'Glass', v: 'rgba(59,130,246,0.18)' },
              { name: '红色', nameEn: 'Red', v: 'rgba(239,68,68,0.85)' },
              { name: '琥珀', nameEn: 'Amber', v: 'rgba(245,158,11,0.85)' },
            ].map(p => (
              <button
                key={p.name}
                className={`ann-v2-bg-preset ${annotation.decorBg === p.v ? 'ann-v2-chip-active' : ''}`}
                style={{ background: p.v, color: p.v.includes('255,255,255') || p.v.includes('59,130,246') ? '#1a1d2e' : '#fff' }}
                onClick={() => onUpdate({ decorBg: p.v })}
              >{isZh ? p.name : (p.nameEn || p.name)}</button>
            ))}
          </div>
        </PropField>
        <PropField label={isZh ? '引线色' : 'Leader line'}>
          <div className="ann-v2-color-row">
            <input
              type="color"
              className="ann-v2-color-picker-sm"
              value={(annotation.decorLeader && /^#[0-9a-fA-F]{6}$/.test(annotation.decorLeader)) ? annotation.decorLeader : '#ff4757'}
              onChange={(e) => onUpdate({ decorLeader: e.target.value })}
            />
            <input
              className="ann-v2-props-input ann-v2-color-hex"
              value={annotation.decorLeader || ''}
              onChange={(e) => onUpdate({ decorLeader: e.target.value })}
              placeholder={isZh ? '可选 rgba' : 'optional rgba'}
            />
          </div>
        </PropField>
        <PropField label={isZh ? '边框' : 'Border'}>
          <div className="ann-v2-prop-chips">
            {(['solid', 'dashed', 'dotted', 'none'] as const).map(b => (
              <button
                key={b}
                className={`ann-v2-prop-chip ${annotation.decorBorder === b ? 'ann-v2-prop-chip-active' : ''}`}
                onClick={() => onUpdate({ decorBorder: b })}
              >
                {({ solid: '━━━━━', dashed: '┅┅┅┅┅', dotted: '⋯⋯⋯⋯⋯', none: '—' } as any)[b]} {({ solid: isZh ? '实线' : 'Solid', dashed: isZh ? '虚线' : 'Dashed', dotted: isZh ? '点线' : 'Dotted', none: isZh ? '无' : 'None' } as any)[b]}
              </button>
            ))}
          </div>
        </PropField>
        <PropField label={isZh ? '圆角' : 'Radius'}>
          <div className="ann-v2-props-row">
            <input
              type="range"
              min="0" max="24"
              className="ann-v2-props-range"
              value={annotation.decorRadius ?? 6}
              onChange={(e) => onUpdate({ decorRadius: parseInt(e.target.value) })}
            />
            <span className="ann-v2-props-unit">{annotation.decorRadius ?? 6}px</span>
          </div>
        </PropField>
        <PropField label={isZh ? '字体大小' : 'Font size'}>
          <div className="ann-v2-props-row">
            <input
              type="range"
              min="10" max="24"
              className="ann-v2-props-range"
              value={annotation.decorFontSize ?? 13}
              onChange={(e) => onUpdate({ decorFontSize: parseInt(e.target.value) })}
            />
            <span className="ann-v2-props-unit">{annotation.decorFontSize ?? 13}px</span>
          </div>
        </PropField>
        <PropField label={isZh ? '装饰图标' : 'Icon'}>
          <input
            className="ann-v2-props-input"
            value={annotation.decorIcon || ''}
            onChange={(e) => onUpdate({ decorIcon: e.target.value })}
            placeholder="📌 🔍 💡 ⚠️ 📷 🛠"
            maxLength={4}
          />
        </PropField>
        {/* 标签卡预览 */}
        <PropField label={isZh ? '预览' : 'Preview'}>
          <div
            className="ann-v2-decor-preview"
            style={{
              background: annotation.decorBg || 'rgba(15,17,23,0.92)',
              border: annotation.decorBorder === 'solid' ? `2px solid ${annotation.decorLeader || '#ff4757'}` : (annotation.decorBorder === 'dashed' ? `2px dashed ${annotation.decorLeader || '#ff4757'}` : (annotation.decorBorder === 'dotted' ? `2px dotted ${annotation.decorLeader || '#ff4757'}` : 'none')),
              borderRadius: annotation.decorRadius ?? 6,
              fontSize: annotation.decorFontSize ?? 13,
            }}
          >
            {annotation.decorIcon && <span style={{ marginRight: 4 }}>{annotation.decorIcon}</span>}
            {annotation.title || (isZh ? '示例标签' : 'Sample label')}
          </div>
        </PropField>
      </PropSection>

      {/* 分组：高级 */}
      <PropSection title={isZh ? '高级' : 'Advanced'}>
        <PropToggle
          label={isZh ? '锁定' : 'Locked'}
          checked={annotation.locked || false}
          onChange={(v) => onUpdate({ locked: v })}
        />
        <PropToggle
          label={isZh ? '可见' : 'Visible'}
          checked={annotation.visible !== false}
          onChange={(v) => onUpdate({ visible: v })}
        />
      </PropSection>
    </div>
  );
}

// ============================================================
// 子组件：图层列表项
// ============================================================

interface LayerItemProps {
  annotation: ExtendedAnnotation;
  isSelected: boolean;
  isHovered: boolean;
  isEditing: boolean;
  onSelect: (e?: { shiftKey: boolean }) => void;
  onToggleVisible: () => void;
  onToggleLock: () => void;
  onFocus: () => void;
  onDelete: () => void;
  onReorder: (fromId: string, toId: string) => void;
  onHover?: (id: string | null) => void;
  isZh: boolean;
}

function LayerItem({ annotation, isSelected, isHovered, isEditing, onSelect, onToggleVisible, onToggleLock, onFocus, onDelete, onReorder, onHover, isZh }: LayerItemProps) {
  const [dragOver, setDragOver] = useState(false);
  return (
    <div
      className={`ann-v2-layer-item ${isSelected ? 'ann-v2-layer-selected' : ''} ${isHovered ? 'ann-v2-layer-hovered' : ''} ${dragOver ? 'ann-v2-layer-dragover' : ''}`}
      draggable={isEditing}
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', annotation.id); e.stopPropagation(); }}
      onDragOver={(e) => { if (isEditing) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const fromId = e.dataTransfer.getData('text/plain');
        if (fromId && fromId !== annotation.id) onReorder(fromId, annotation.id);
      }}
      onClick={(e) => onSelect(e.shiftKey ? { shiftKey: true } : undefined)}
      onMouseEnter={() => onHover?.(annotation.id)}
      onMouseLeave={() => onHover?.(null)}
    >
      {/* 颜色指示器 */}
      <span
        className="ann-v2-layer-color"
        style={{ background: annotation.color || '#ff4757', opacity: annotation.visible === false ? 0.3 : 1 }}
      />

      {/* 标题 */}
      <span className="ann-v2-layer-title">{annotation.title || '未命名'}</span>

      {/* 操作按钮 */}
      <div className="ann-v2-layer-actions">
        <button
          className={`ann-v2-layer-action ${annotation.visible === false ? 'ann-v2-layer-action-dim' : ''}`}
          onClick={(e) => { e.stopPropagation(); onToggleVisible(); }}
          title={annotation.visible === false ? (isZh ? '显示' : 'Show') : (isZh ? '隐藏' : 'Hide')}
        >
          {annotation.visible === false ? '◌' : '●'}
        </button>
        <button
          className={`ann-v2-layer-action ${!annotation.locked ? '' : 'ann-v2-layer-action-active'}`}
          onClick={(e) => { e.stopPropagation(); onToggleLock(); }}
          title={annotation.locked ? (isZh ? '解锁' : 'Unlock') : (isZh ? '锁定' : 'Lock')}
        >
          {annotation.locked ? '🔒' : '🔓'}
        </button>
        <button
          className="ann-v2-layer-action"
          onClick={(e) => { e.stopPropagation(); onFocus(); }}
          title={isZh ? '定位' : 'Focus'}
        >
          ◎
        </button>
        {isEditing && (
          <button
            className="ann-v2-layer-action ann-v2-layer-action-del"
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
            title={isZh ? '删除' : 'Delete'}
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}

// ============================================================
// 子组件：属性分组 & 字段
// ============================================================

function PropSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="ann-v2-prop-section">
      <div className="ann-v2-prop-section-title">{title}</div>
      <div className="ann-v2-prop-section-body">{children}</div>
    </div>
  );
}

function PropField({ label, children, narrow }: { label: string; children: React.ReactNode; narrow?: boolean }) {
  return (
    <div className={`ann-v2-prop-field ${narrow ? 'ann-v2-prop-field-narrow' : ''}`}>
      <label className="ann-v2-prop-label">{label}</label>
      <div className="ann-v2-prop-value">{children}</div>
    </div>
  );
}

function PropToggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="ann-v2-prop-toggle-row">
      <span className="ann-v2-prop-label">{label}</span>
      <button
        className={`ann-v2-toggle ${checked ? 'ann-v2-toggle-on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span className="ann-v2-toggle-thumb" />
      </button>
    </div>
  );
}

// ============================================================
// CSS 样式系统（工业级暗色主题）
// ============================================================

const ANN_V2_CSS = `
/* ========== 全局容器 ========== */
.ann-editor-v2 {
  --ann-bg-deep: #0b0f19;
  --ann-bg: #111827;
  --ann-bg-elevated: #1a2234;
  --ann-bg-hover: rgba(255,255,255,0.06);
  --ann-bg-active: rgba(99,102,241,0.18);
  --ann-border: rgba(255,255,255,0.08);
  --ann-border-strong: rgba(255,255,255,0.15);
  --ann-text: #f1f5f9;
  --ann-text-secondary: #94a3b8;
  --ann-text-muted: #64748b;
  --ann-accent: #6366f1;
  --ann-accent-soft: rgba(99,102,241,0.25);
  --ann-success: #22c55e;
  --ann-success-soft: rgba(34,197,94,0.2);
  --ann-danger: #ef4444;
  --ann-danger-soft: rgba(239,68,68,0.2);
  --ann-warning: #f59e0b;
  --ann-radius: 10px;
  --ann-radius-sm: 6px;
  --ann-shadow: 0 4px 20px rgba(0,0,0,0.4);
  --ann-transition: 0.18s cubic-bezier(.4,0,.2,1);

  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  background: var(--ann-bg-deep);
  color: var(--ann-text);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
  user-select: none;
}

/* ========== 顶部操作栏 ========== */
.ann-v2-topbar {
  position: relative;
  z-index: 900;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 16px;
  background: var(--ann-bg);
  border-bottom: 1px solid var(--ann-border);
  gap: 16px;
  flex-shrink: 0;
}
.ann-v2-topbar-left, .ann-v2-topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-shrink: 1;
}
.ann-v2-topbar-center {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.ann-v2-logo { font-size: 18px; line-height: 1; }
.ann-v2-title { font-size: 14px; font-weight: 700; white-space: nowrap; }
.ann-v2-model-name {
  font-size: 12px; color: var(--ann-text-secondary);
  background: var(--ann-bg-hover);
  padding: 2px 10px; border-radius: 20px;
  max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ann-v2-banner {
  font-size: 11px; color: var(--ann-text-secondary);
  animation: ann-fade-in 0.3s ease-out;
}
.ann-v2-status-badge { font-size: 11px; font-weight: 600; padding: 2px 10px; border-radius: 12px; animation: ann-fade-in 0.3s ease-out; }
.ann-v2-status-loading { background: rgba(99,102,241,0.12); color: #6366f1; }
.ann-v2-status-error { background: var(--ann-danger-soft); color: var(--ann-danger); }
@keyframes ann-fade-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }

/* 按钮 */
.ann-v2-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  padding: 5px 12px; border-radius: var(--ann-radius-sm);
  border: 1px solid var(--ann-border-strong);
  background: var(--ann-bg-elevated);
  color: var(--ann-text-secondary);
  font-size: 12px; font-weight: 500;
  cursor: pointer; transition: all var(--ann-transition);
  white-space: nowrap;
}
.ann-v2-btn:hover:not(:disabled) { background: var(--ann-bg-hover); color: var(--ann-text); border-color: rgba(255,255,255,0.25); }
.ann-v2-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.ann-v2-btn-primary { border-color: rgba(34,197,94,0.5); background: var(--ann-success-soft); color: #86efac; }
.ann-v2-btn-primary:hover:not(:disabled) { background: rgba(34,197,94,0.3); }
.ann-v2-btn-danger { border-color: rgba(239,68,68,0.4); background: var(--ann-danger-soft); color: #fca5a5; }
.ann-v2-btn-danger:hover:not(:disabled) { background: rgba(239,68,68,0.3); }
.ann-v2-btn-icon { padding: 5px 8px !important; font-size: 14px; }
.ann-v2-btn-icon-sm { padding: 2px 6px !important; font-size: 11px; }
.ann-v2-btn-danger-sm { border-color: rgba(239,68,68,0.3); background: transparent; color: #fca5a5; font-size: 11px; padding: 2px 8px; }
.ann-v2-btn-danger-sm:hover { background: var(--ann-danger-soft); }
.ann-v2-btn-label { cursor: pointer; }
.ann-v2-btn-active { background: var(--ann-accent-soft); border-color: var(--ann-accent); color: #a5b4fc; }
.ann-v2-sep { width: 1px; height: 20px; background: var(--ann-border); }

/* 帮助条 */
.ann-v2-help-bar {
  padding: 6px 16px;
  background: rgba(99,102,241,0.08);
  border-bottom: 1px solid rgba(99,102,241,0.15);
  font-size: 11px; color: var(--ann-text-secondary);
  display: flex; align-items: center; gap: 6px;
  flex-shrink: 0;
  animation: ann-slide-down 0.25s ease-out;
}
@keyframes ann-slide-down { from { opacity: 0; transform: translateY(-100%); } to { opacity: 1; transform: translateY(0); } }

/* ========== 拾取放置模式覆盖层 ========== */
.ann-v2-placing-overlay {
  position: absolute; inset: 0; z-index: 40;
  cursor: crosshair;
  background: rgba(34,197,94,0.04);
  pointer-events: none;
}
.ann-v2-placing-toast {
  position: absolute; top: 16px; left: 50%; transform: translateX(-50%);
  background: var(--ann-success); color: #fff;
  font-size: 13px; font-weight: 600; padding: 8px 18px; border-radius: 20px;
  box-shadow: 0 8px 24px rgba(34,197,94,0.4);
  animation: ann-pop-in 0.2s ease-out;
  pointer-events: none; white-space: nowrap;
}
@keyframes ann-pop-in { from { opacity: 0; transform: translateX(-50%) translateY(-8px); } to { opacity: 1; transform: translateX(-50%) translateY(0); } }

/* ========== 主体三栏 ========== */
.ann-v2-main {
  display: flex; flex: 1; overflow: hidden; position: relative;
}

/* ========== 左侧工具栏 (48px) ========== */
.ann-v2-toolbar {
  position: relative;
  z-index: 900;
  width: 48px; background: var(--ann-bg);
  border-right: 1px solid var(--ann-border);
  display: flex; flex-direction: column; align-items: center;
  padding: 8px 0; gap: 4px; flex-shrink: 0; overflow-y: auto;
}
.ann-v2-toolbar-group { display: flex; flex-direction: column; gap: 2px; width: 100%; align-items: center; }
.ann-v2-toolbar-spacer { flex: 1; }

.ann-v2-tool-btn {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  width: 38px; height: 38px; margin: 1px 5px;
  border-radius: var(--ann-radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--ann-text-muted);
  cursor: pointer; transition: all var(--ann-transition);
  gap: 1px;
}
.ann-v2-tool-btn:hover { background: var(--ann-bg-hover); color: var(--ann-text-secondary); }
.ann-v2-tool-active {
  background: var(--ann-accent-soft) !important;
  color: #a5b4fc !important;
  border-color: rgba(99,102,241,0.3) !important;
}
.ann-v2-tool-icon { font-size: 16px; line-height: 1; }
.ann-v2-tool-label { font-size: 9px; line-height: 1; letter-spacing: 0.02em; }

/* ========== 中间画布 ========== */
.ann-v2-canvas { flex: 1; position: relative; overflow: hidden; background: #000; }
.ann-v2-viewer { position: absolute; inset: 0; }
.ann-v2-empty-canvas {
  position: absolute; inset: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
  color: var(--ann-text-muted); font-size: 13px;
}
.ann-v2-empty-icon { font-size: 40px; opacity: 0.4; }

/* ========== 右侧属性面板 (320px) ========== */
.ann-v2-panel {
  width: 320px; background: var(--ann-bg);
  border-left: 1px solid var(--ann-border);
  display: flex; flex-direction: column; flex-shrink: 0; overflow: hidden;
}
.ann-v2-panel-tabs {
  display: flex; border-bottom: 1px solid var(--ann-border); flex-shrink: 0;
}
.ann-v2-panel-tab {
  flex: 1; padding: 10px; text-align: center; font-size: 12px; font-weight: 600;
  color: var(--ann-text-muted); cursor: pointer; transition: all var(--ann-transition);
  border-bottom: 2px solid transparent; display: flex; align-items: center; justify-content: center; gap: 4px;
}
.ann-v2-panel-tab:hover { color: var(--ann-text-secondary); background: var(--ann-bg-hover); }
.ann-v2-panel-tab-active { color: var(--ann-text); border-bottom-color: var(--ann-accent); }
.ann-v2-panel-tab-count {
  background: var(--ann-bg-elevated); padding: 0 6px; border-radius: 10px; font-size: 10px;
}
.ann-v2-panel-content { flex: 1; overflow-y: auto; padding: 0; }

/* 占位符 */
.ann-v2-panel-placeholder {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  height: 100%; gap: 8px; color: var(--ann-text-muted); font-size: 12px; padding: 24px; text-align: center;
}
.ann-v2-panel-placeholder-icon { font-size: 28px; opacity: 0.4; }

/* ========== 属性编辑器 ========== */
.ann-v2-props { display: flex; flex-direction: column; }
.ann-v2-props-header {
  display: flex; align-items: center; gap: 8px; padding: 12px 14px;
  border-bottom: 1px solid var(--ann-border); flex-shrink: 0;
}
.ann-v2-props-title-input {
  flex: 1; background: transparent; border: none; outline: none;
  color: var(--ann-text); font-size: 14px; font-weight: 700;
  min-width: 0;
}
.ann-v2-props-title-input::placeholder { color: var(--ann-text-muted); }
.ann-v2-props-actions { display: flex; gap: 4px; flex-shrink: 0; }

/* 属性分组 */
.ann-v2-prop-section { border-bottom: 1px solid var(--ann-border); }
.ann-v2-prop-section-title {
  padding: 10px 14px 6px; font-size: 11px; font-weight: 700;
  color: var(--ann-text-muted); text-transform: uppercase; letter-spacing: 0.06em;
}
.ann-v2-prop-section-body { padding: 4px 14px 12px; display: flex; flex-direction: column; gap: 8px; }

/* 属性字段 */
.ann-v2-prop-field { display: flex; flex-direction: column; gap: 3px; }
.ann-v2-prop-field-narrow { flex: 1; min-width: 0; }
.ann-v2-prop-label { font-size: 11px; color: var(--ann-text-secondary); font-weight: 500; }
.ann-v2-prop-value { display: flex; align-items: center; }

/* 输入控件 */
.ann-v2-props-input {
  width: 100%; padding: 6px 8px; border-radius: var(--ann-radius-sm);
  border: 1px solid var(--ann-border-strong); background: var(--ann-bg-deep);
  color: var(--ann-text); font-size: 12px; box-sizing: border-box;
  transition: border-color var(--ann-transition);
}
.ann-v2-props-input:focus { border-color: var(--ann-accent); outline: none; box-shadow: 0 0 0 2px var(--ann-accent-soft); }
.ann-v2-props-number { width: 100%; padding: 5px 6px; border-radius: var(--ann-radius-sm);
  border: 1px solid var(--ann-border-strong); background: var(--ann-bg-deep);
  color: var(--ann-text); font-size: 12px; text-align: right;
  transition: border-color var(--ann-transition);
}
.ann-v2-props-number:focus { border-color: var(--ann-accent); outline: none; }
.ann-v2-props-textarea {
  width: 100%; padding: 6px 8px; border-radius: var(--ann-radius-sm);
  border: 1px solid var(--ann-border-strong); background: var(--ann-bg-deep);
  color: var(--ann-text); font-size: 12px; resize: vertical; min-height: 48px;
  box-sizing: border-box; font-family: inherit;
  transition: border-color var(--ann-transition);
}
.ann-v2-props-textarea:focus { border-color: var(--ann-accent); outline: none; }
.ann-v2-props-range { flex: 1; accent-color: var(--ann-accent); height: 4px; }
.ann-v2-props-range-sm { accent-color: var(--ann-accent); height: 4px; width: 60px; }
.ann-v2-props-row { display: flex; align-items: center; gap: 8px; }
.ann-v2-props-unit { font-size: 11px; color: var(--ann-text-muted); min-width: 32px; text-align: right; }

/* 颜色 */
.ann-v2-color-row { display: flex; align-items: center; gap: 6px; }
.ann-v2-color-picker { width: 28px; height: 28px; border: none; border-radius: var(--ann-radius-sm); cursor: pointer; background: transparent; }
.ann-v2-color-picker-sm { width: 22px; height: 22px; border: none; border-radius: 4px; cursor: pointer; background: transparent; }
.ann-v2-color-hex { width: 72px !important; flex: none; font-family: monospace; text-transform: uppercase; }
.ann-v2-color-presets { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 4px; }
.ann-v2-color-preset {
  width: 20px; height: 20px; border-radius: 4px; border: 2px solid transparent;
  cursor: pointer; transition: all var(--ann-transition);
}
.ann-v2-color-preset:hover { transform: scale(1.2); }
.ann-v2-color-preset-active { border-color: #fff; box-shadow: 0 0 0 1px var(--ann-accent); }

/* Chip 按钮 */
.ann-v2-prop-chips { display: flex; gap: 4px; flex-wrap: wrap; }
.ann-v2-prop-chip {
  padding: 3px 10px; border-radius: 20px; font-size: 11px;
  border: 1px solid var(--ann-border-strong); background: var(--ann-bg-deep);
  color: var(--ann-text-secondary); cursor: pointer; transition: all var(--ann-transition);
}
.ann-v2-prop-chip:hover { border-color: rgba(255,255,255,0.3); color: var(--ann-text); }
.ann-v2-prop-chip-active { background: var(--ann-accent-soft); border-color: var(--ann-accent); color: #a5b4fc; }

/* Toggle 开关 */
.ann-v2-prop-toggle-row { display: flex; align-items: center; justify-content: space-between; }
.ann-v2-toggle {
  width: 36px; height: 20px; border-radius: 10px; padding: 2px;
  border: 1px solid var(--ann-border-strong); background: var(--ann-bg-deep);
  cursor: pointer; transition: all var(--ann-transition); position: relative;
}
.ann-v2-toggle-on { background: var(--ann-accent-soft); border-color: var(--ann-accent); }
.ann-v2-toggle-thumb {
  width: 14px; height: 14px; border-radius: 50%;
  background: var(--ann-text-muted); transition: all var(--ann-transition);
  display: block;
}
.ann-v2-toggle-on .ann-v2-toggle-thumb { transform: translateX(16px); background: #a5b4fc; }

/* ========== 图层列表 ========== */
.ann-v2-layers-header { display: flex; gap: 6px; padding: 8px 10px; border-bottom: 1px solid var(--ann-border); }
.ann-v2-search {
  flex: 1; padding: 5px 8px; border-radius: var(--ann-radius-sm);
  border: 1px solid var(--ann-border-strong); background: var(--ann-bg-deep);
  color: var(--ann-text); font-size: 11px; outline: none; box-sizing: border-box;
}
.ann-v2-search:focus { border-color: var(--ann-accent); }
.ann-v2-search::placeholder { color: var(--ann-text-muted); }
.ann-v2-layers-list { overflow-y: auto; padding: 4px; }

.ann-v2-layer-item {
  display: flex; align-items: center; gap: 8px; padding: 6px 8px;
  border-radius: var(--ann-radius-sm); cursor: pointer;
  transition: all var(--ann-transition);
}
.ann-v2-layer-item:hover { background: var(--ann-bg-hover); }
.ann-v2-layer-selected { background: var(--ann-bg-active); }
.ann-v2-layer-hovered { background: var(--ann-bg-hover); }
.ann-v2-layer-dragover { border-top: 2px solid var(--ann-accent); background: var(--ann-accent-soft); }
.ann-v2-layer-item[draggable='true'] { cursor: grab; }
.ann-v2-layer-item[draggable='true']:active { cursor: grabbing; }

.ann-v2-layer-color {
  width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0;
  transition: opacity var(--ann-transition);
}
.ann-v2-layer-title {
  flex: 1; font-size: 12px; font-weight: 500;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  min-width: 0;
}
.ann-v2-layer-actions { display: flex; gap: 2px; flex-shrink: 0; }
.ann-v2-layer-action {
  width: 22px; height: 22px; border-radius: 4px; border: none;
  background: transparent; color: var(--ann-text-muted);
  font-size: 11px; cursor: pointer; display: flex; align-items: center; justify-content: center;
  transition: all var(--ann-transition);
}
.ann-v2-layer-action:hover { background: var(--ann-bg-hover); color: var(--ann-text); }
.ann-v2-layer-action-dim { opacity: 0.4; }
.ann-v2-layer-action-active { color: var(--ann-warning); }
.ann-v2-layer-action-del:hover { background: var(--ann-danger-soft); color: #fca5a5; }

/* ========== 底部状态栏 ========== */
.ann-v2-statusbar {
  display: flex; align-items: center; height: 26px; padding: 0 12px;
  background: var(--ann-bg); border-top: 1px solid var(--ann-border);
  font-size: 11px; color: var(--ann-text-muted); gap: 8px; flex-shrink: 0;
}
.ann-v2-statusbar-sep { width: 1px; height: 12px; background: var(--ann-border); }
.ann-v2-statusbar-spacer { flex: 1; }

/* ========== 滚动条美化 ========== */
.ann-v2-panel-content::-webkit-scrollbar,
.ann-v2-layers-list::-webkit-scrollbar,
.ann-v2-toolbar::-webkit-scrollbar { width: 4px; }
.ann-v2-panel-content::-webkit-scrollbar-thumb,
.ann-v2-layers-list::-webkit-scrollbar-thumb,
.ann-v2-toolbar::-webkit-scrollbar-thumb {
  background: rgba(255,255,255,0.12); border-radius: 2px;
}
.ann-v2-panel-content::-webkit-scrollbar-thumb:hover,
.ann-v2-layers-list::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.2); }

/* ========== 响应式布局 ========== */
/* 中等屏幕：收窄右侧面板，给画布更多空间 */
@media (max-width: 1100px) {
  .ann-v2-panel { width: 280px; }
}
/* 平板：工具栏收窄，面板 240px */
@media (max-width: 900px) {
  .ann-v2-toolbar { width: 44px; }
  .ann-v2-tool-btn { width: 34px; height: 34px; margin: 1px 3px; }
  .ann-v2-panel { width: 240px; }
  .ann-v2-panel-tab { padding: 8px; font-size: 11px; }
  .ann-v2-props-header { padding: 10px 12px; }
}
/* 手机/窄屏：右侧面板变为覆盖层浮于画布之上，避免挤压画布 */
@media (max-width: 768px) {
  .ann-v2-panel {
    position: absolute; top: 0; right: 0; bottom: 0; width: min(320px, 78vw);
    z-index: 40; box-shadow: -8px 0 24px rgba(0,0,0,0.35);
  }
  .ann-v2-toolbar { width: 42px; }
  .ann-v2-tool-label { display: none; }
  .ann-v2-tool-btn { width: 32px; height: 32px; }
}
/* 超窄屏：顶部工具按钮文字隐藏，工具栏精简 */
@media (max-width: 480px) {
  .ann-v2-toolbar { width: 38px; }
  .ann-v2-tool-btn { width: 30px; height: 30px; font-size: 13px; }
}
/* 极窄屏：顶部操作按钮图标化、压缩间距 */
@media (max-width: 360px) {
  .ann-v2-header { flex-wrap: wrap; }
  .ann-v2-btn { font-size: 12px; padding: 4px 8px; }
}

/* ========== 背景/装饰面板 ========== */
.ann-v2-mode-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
}
.ann-v2-mode-btn {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  padding: 10px 6px; gap: 4px;
  border-radius: var(--ann-radius-sm);
  background: var(--ann-bg-elevated);
  border: 1px solid var(--ann-border);
  color: var(--ann-text-secondary);
  cursor: pointer;
  transition: all var(--ann-transition);
  font-size: 11px;
}
.ann-v2-mode-btn:hover { background: var(--ann-bg-hover); border-color: var(--ann-accent-soft); }
.ann-v2-mode-btn-active {
  background: var(--ann-accent-soft);
  border-color: var(--ann-accent);
  color: var(--ann-text);
  box-shadow: 0 0 0 2px var(--ann-accent-soft);
}
.ann-v2-mode-icon { font-size: 18px; }
.ann-v2-mode-label { font-weight: 600; }

.ann-v2-bg-row {
  display: flex; align-items: center; gap: 8px;
  padding: 4px 0;
}
.ann-v2-color-picker-lg {
  width: 56px; height: 36px;
  border: 1px solid var(--ann-border-strong);
  border-radius: var(--ann-radius-sm);
  background: transparent;
  cursor: pointer;
  padding: 2px;
}
.ann-v2-color-picker-sm {
  width: 40px; height: 28px;
  border: 1px solid var(--ann-border-strong);
  border-radius: var(--ann-radius-sm);
  background: transparent;
  cursor: pointer;
  padding: 1px;
}
.ann-v2-color-presets {
  display: grid; grid-template-columns: repeat(8, 1fr); gap: 4px;
  margin-top: 6px;
}
.ann-v2-color-preset {
  width: 100%; aspect-ratio: 1;
  border: 1px solid var(--ann-border);
  border-radius: 4px; cursor: pointer;
  transition: transform var(--ann-transition);
}
.ann-v2-color-preset:hover { transform: scale(1.15); border-color: var(--ann-accent); }
.ann-v2-color-preset-lg {
  width: 100%; height: 28px;
  border: 1px solid var(--ann-border);
  border-radius: 4px; cursor: pointer;
  transition: transform var(--ann-transition);
}
.ann-v2-color-preset-lg:hover { transform: scale(1.05); border-color: var(--ann-accent); }

.ann-v2-bg-gradient-preview {
  width: 100%; height: 40px;
  border-radius: var(--ann-radius-sm);
  border: 1px solid var(--ann-border);
  margin: 8px 0;
}

.ann-v2-bg-image-preview {
  width: 100%; height: 80px;
  border-radius: var(--ann-radius-sm);
  border: 1px solid var(--ann-border);
  margin-top: 8px;
  background-color: var(--ann-bg-deep);
}

.ann-v2-upload-btn {
  display: flex; align-items: center; justify-content: center; gap: 6px;
  padding: 8px 12px;
  border-radius: var(--ann-radius-sm);
  background: var(--ann-bg-elevated);
  border: 1px dashed var(--ann-border-strong);
  color: var(--ann-text-secondary);
  cursor: pointer;
  font-size: 12px;
  margin-top: 8px;
  transition: all var(--ann-transition);
}
.ann-v2-upload-btn:hover { background: var(--ann-bg-hover); border-color: var(--ann-accent); color: var(--ann-text); }

.ann-v2-toggle {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 0;
  cursor: pointer;
  font-size: 12px;
  color: var(--ann-text);
}
.ann-v2-toggle input { width: 16px; height: 16px; accent-color: var(--ann-accent); cursor: pointer; }

.ann-v2-prop-hint {
  margin: 4px 0 0 24px;
  font-size: 10px;
  color: var(--ann-text-muted);
  line-height: 1.4;
}

.ann-v2-prop-row {
  display: grid;
  grid-template-columns: 60px 1fr 40px;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.ann-v2-prop-value {
  text-align: right;
  font-size: 11px;
  color: var(--ann-text-secondary);
  font-variant-numeric: tabular-nums;
}
.ann-v2-prop-row input[type="range"] {
  width: 100%;
  accent-color: var(--ann-accent);
}

.ann-v2-fog-controls {
  margin-top: 6px;
  padding-left: 24px;
  border-left: 2px solid var(--ann-border);
  display: flex; flex-direction: column; gap: 2px;
}

.ann-v2-btn-full { width: 100%; justify-content: center; }

/* 装饰：粒子叠加层（仅在 globalParticles=true 时挂载） */
.ann-v2-particles-layer {
  position: absolute; inset: 0;
  pointer-events: none;
  z-index: 5;
  overflow: hidden;
}
.ann-v2-particle {
  position: absolute;
  width: 4px; height: 4px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(255,255,255,0.9), rgba(255,255,255,0));
  animation: ann-particle-float 6s infinite ease-in-out;
}
@keyframes ann-particle-float {
  0% { transform: translateY(100vh) scale(0); opacity: 0; }
  20% { opacity: 1; }
  80% { opacity: 1; }
  100% { transform: translateY(-20vh) scale(1); opacity: 0; }
}

/* 标注光晕（annotationHalo=true 时启用） */
.ann-v2-halo-on .ann-v2-layer-item,
.ann-v2-halo-on .ann-v2-tool-btn {
  box-shadow: 0 0 8px rgba(99, 102, 241, 0.3);
}

/* 顶部背景/装饰快捷按钮 */
.ann-v2-quick-btn-active {
  background: var(--ann-accent-soft) !important;
  border-color: var(--ann-accent) !important;
  color: var(--ann-text) !important;
}

/* ========== 富属性面板：数字/标准/内容/图片/装饰 ========== */
.ann-v2-props-select-sm {
  padding: 4px 6px; font-size: 11px;
  border: 1px solid var(--ann-border-strong);
  border-radius: var(--ann-radius-sm);
  background: var(--ann-bg-deep);
  color: var(--ann-text);
  min-width: 60px;
  cursor: pointer;
}
.ann-v2-props-hint-inline {
  font-size: 10px;
  color: var(--ann-text-muted);
  margin-left: 6px;
}
.ann-v2-props-badge {
  display: inline-flex; align-items: center; justify-content: center;
  padding: 2px 8px;
  background: var(--ann-accent-soft);
  color: var(--ann-text);
  border-radius: 10px;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.ann-v2-props-textarea-rich {
  font-family: 'Menlo', 'Consolas', monospace;
  font-size: 11px;
  line-height: 1.6;
}

/* 严重度色块 */
.ann-v2-severity-chip {
  display: inline-flex; align-items: center; gap: 3px;
  padding: 4px 8px;
  border: 1px solid var(--ann-border);
  border-radius: var(--ann-radius-sm);
  background: var(--ann-bg-elevated);
  color: var(--ann-text-secondary);
  cursor: pointer;
  font-size: 11px;
  transition: all var(--ann-transition);
}
.ann-v2-severity-chip:hover { background: var(--ann-bg-hover); }
.ann-v2-severity-info.ann-v2-chip-active { background: rgba(59,130,246,0.18); color: #60a5fa; border-color: #3b82f6; }
.ann-v2-severity-low.ann-v2-chip-active { background: rgba(34,197,94,0.18); color: #4ade80; border-color: #22c55e; }
.ann-v2-severity-medium.ann-v2-chip-active { background: rgba(234,179,8,0.18); color: #facc15; border-color: #eab308; }
.ann-v2-severity-high.ann-v2-chip-active { background: rgba(249,115,22,0.18); color: #fb923c; border-color: #f97316; }
.ann-v2-severity-critical.ann-v2-chip-active { background: rgba(239,68,68,0.22); color: #f87171; border-color: #ef4444; animation: ann-pulse-danger 1.5s infinite; }
@keyframes ann-pulse-danger {
  0%, 100% { box-shadow: 0 0 0 0 rgba(239,68,68,0); }
  50% { box-shadow: 0 0 0 4px rgba(239,68,68,0.18); }
}

/* 评分 */
.ann-v2-rating-stars {
  display: flex; align-items: center; gap: 2px;
}
.ann-v2-star {
  background: transparent;
  border: none;
  color: var(--ann-text-muted);
  font-size: 18px;
  cursor: pointer;
  padding: 0 2px;
  transition: transform var(--ann-transition);
}
.ann-v2-star:hover { transform: scale(1.2); }
.ann-v2-star-active { color: #fbbf24; text-shadow: 0 0 6px rgba(251,191,36,0.5); }

/* 优先级格子 */
.ann-v2-priority-bar {
  display: flex; align-items: center; gap: 3px;
}
.ann-v2-priority-cell {
  width: 18px; height: 24px;
  border: 1px solid var(--ann-border);
  border-radius: 3px;
  background: var(--ann-bg-elevated);
  cursor: pointer;
  transition: all var(--ann-transition);
}
.ann-v2-priority-cell:hover { transform: translateY(-2px); }
.ann-v2-priority-cell-active { border-color: rgba(255,255,255,0.4); }

/* 标签 chips */
.ann-v2-tags-row {
  display: flex; flex-wrap: wrap; gap: 4px;
  padding: 4px 6px;
  border: 1px solid var(--ann-border-strong);
  border-radius: var(--ann-radius-sm);
  background: var(--ann-bg-deep);
  min-height: 32px;
}
.ann-v2-tag-chip {
  display: inline-flex; align-items: center; gap: 2px;
  padding: 2px 8px;
  background: var(--ann-accent-soft);
  color: var(--ann-text);
  border-radius: 10px;
  font-size: 11px;
}
.ann-v2-tag-remove {
  background: transparent;
  border: none;
  color: var(--ann-text-muted);
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0;
  margin-left: 2px;
}
.ann-v2-tag-remove:hover { color: #ff6b6b; }
.ann-v2-tag-input {
  flex: 1;
  min-width: 80px;
  border: none;
  background: transparent;
  color: var(--ann-text);
  font-size: 11px;
  outline: none;
  padding: 2px 4px;
}

/* 模板 chips */
.ann-v2-tpl-chips {
  display: flex; flex-wrap: wrap; gap: 4px;
}

/* 图片墙 */
.ann-v2-image-wall {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
  gap: 6px;
  margin-top: 4px;
}
.ann-v2-image-thumb {
  position: relative;
  aspect-ratio: 1;
  border: 1px solid var(--ann-border);
  border-radius: var(--ann-radius-sm);
  overflow: hidden;
  background: var(--ann-bg-deep);
}
.ann-v2-image-thumb img {
  width: 100%; height: 100%; object-fit: cover;
}
.ann-v2-image-remove {
  position: absolute; top: 2px; right: 2px;
  width: 20px; height: 20px;
  background: rgba(0,0,0,0.6);
  color: #fff;
  border: none;
  border-radius: 50%;
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  display: flex; align-items: center; justify-content: center;
}
.ann-v2-image-remove:hover { background: rgba(239,68,68,0.8); }
.ann-v2-image-add {
  aspect-ratio: 1;
  display: flex; align-items: center; justify-content: center;
  border: 2px dashed var(--ann-border-strong);
  border-radius: var(--ann-radius-sm);
  color: var(--ann-text-muted);
  font-size: 20px;
  cursor: pointer;
  transition: all var(--ann-transition);
}
.ann-v2-image-add:hover { background: var(--ann-bg-hover); border-color: var(--ann-accent); color: var(--ann-accent); }

/* 背景装饰预览 */
.ann-v2-decor-preview {
  padding: 8px 12px;
  color: #fff;
  text-align: center;
  font-weight: 600;
  margin-top: 4px;
}

/* 数值差异 */
.ann-v2-value-diff {
  margin-top: 4px;
  font-variant-numeric: tabular-nums;
}

/* 通用 chip-active（兼容通用 chip） */
.ann-v2-chip-active {
  background: var(--ann-accent-soft) !important;
  border-color: var(--ann-accent) !important;
  color: var(--ann-text) !important;
}

/* ========== 工具设置面板 ========== */
.ann-v2-tool-header {
  display: flex; align-items: flex-start; gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--ann-border);
  background: linear-gradient(180deg, var(--ann-bg-hover), transparent);
}
.ann-v2-tool-header-icon {
  font-size: 26px;
  line-height: 1;
  width: 40px; height: 40px;
  display: flex; align-items: center; justify-content: center;
  background: var(--ann-accent-soft);
  border-radius: var(--ann-radius-sm);
  flex-shrink: 0;
}
.ann-v2-tool-header-info { flex: 1; min-width: 0; }
.ann-v2-tool-header-title {
  font-size: 14px; font-weight: 700;
  color: var(--ann-text);
  margin-bottom: 3px;
}
.ann-v2-tool-header-desc {
  font-size: 11px;
  color: var(--ann-text-muted);
  line-height: 1.5;
}
.ann-v2-tool-empty {
  display: flex; flex-direction: column; align-items: center; gap: 8px;
  padding: 20px 16px;
  text-align: center;
  color: var(--ann-text-secondary);
  font-size: 12px;
}
.ann-v2-tool-empty-icon { font-size: 24px; opacity: 0.5; }
.ann-v2-tool-empty-text { line-height: 1.6; }

/* 工具栏美化：分组 + tooltip + 视图组 */
.ann-v2-tool-group-label {
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--ann-text-muted);
  padding: 8px 0 3px;
  text-align: center;
  width: 100%;
  user-select: none;
}
.ann-v2-tool-btn {
  position: relative;
}
/* 右侧 tooltip */
.ann-v2-tool-btn::after {
  content: attr(data-tip);
  position: absolute;
  left: calc(100% + 8px);
  top: 50%;
  transform: translateY(-50%) translateX(-4px);
  background: var(--ann-bg-elevated);
  color: var(--ann-text);
  border: 1px solid var(--ann-border-strong);
  border-radius: var(--ann-radius-sm);
  padding: 4px 8px;
  font-size: 11px;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  z-index: 60;
  box-shadow: 0 4px 12px rgba(0,0,0,0.4);
  transition: opacity var(--ann-transition), transform var(--ann-transition);
}
.ann-v2-tool-btn:hover::after {
  opacity: 1;
  transform: translateY(-50%) translateX(0);
}

/* 背景预设 */
.ann-v2-bg-presets {
  display: grid; grid-template-columns: repeat(5, 1fr); gap: 4px;
  margin-top: 6px;
}
.ann-v2-bg-preset {
  padding: 4px 6px;
  border: 1px solid var(--ann-border);
  border-radius: var(--ann-radius-sm);
  font-size: 10px;
  cursor: pointer;
  font-weight: 600;
  transition: all var(--ann-transition);
}
.ann-v2-bg-preset:hover { transform: scale(1.05); }

/* ========== 标注 DOM 渲染层（叠加在 3D 画布上） ========== */
.ann-v2-annotations-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 10;
  overflow: hidden;
}
.ann-v2-annotations-overlay > div {
  pointer-events: auto;
  position: absolute;
  cursor: pointer;
}

/* ---- Pin 点标注 ---- */
.ann-v2-3d-pin {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.ann-v2-pin-dot {
  border-radius: 50%;
  flex-shrink: 0;
  transition: transform var(--ann-transition);
}
.ann-v2-pin-dot:hover { transform: scale(1.25); }
.ann-v2-3d-pin-selected .ann-v2-pin-dot {
  box-shadow: 0 0 0 3px rgba(99,102,241,0.4), 0 0 16px rgba(99,102,241,0.3) !important;
}
.ann-v2-halo .ann-v2-pin-dot { animation: ann-halo-glow 2s ease-in-out infinite alternate !important; }
@keyframes ann-halo-glow {
  from { box-shadow: 0 0 4px currentColor40; }
  to { box-shadow: 0 0 14px currentColor70, 0 0 24px currentColor30; }
}
@keyframes ann-pin-pulse {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(1.3); opacity: 0.7; }
}
@keyframes ann-pin-bounce {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-6px); }
}
@keyframes ann-pin-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* Pin 标签卡 */
.ann-v2-pin-label {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  padding: 4px 10px;
  border-radius: 6px;
  white-space: nowrap;
  font-size: 11px;
  line-height: 1.3;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  pointer-events: none;
}
.ann-v2-pin-number {
  font-size: 9px;
  font-weight: 700;
  opacity: 0.7;
  letter-spacing: 0.02em;
}
.ann-v2-pin-title {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---- Text 文字标牌 ---- */
.ann-v2-3d-text {
  display: flex;
  flex-direction: column;
  align-items: center;
}
.ann-v2-text-placard {
  padding: 8px 12px;
  min-width: 120px;
  max-width: 280px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  pointer-events: auto;
}
.ann-v2-text-title { font-size: 13px; }
.ann-v2-text-desc { font-size: 11px; color: #94a3b8; margin-top: 2px; }
.ann-v2-text-rich { font-size: 11px; color: #94a3b8; margin-top: 4px; }
.ann-v2-text-rich p { margin: 2px 0; }
.ann-v2-leader-line {
  width: 1px;
  margin-bottom: -2px;
  border-radius: 1px;
}

/* ---- Measure 测距 ---- */
.ann-v2-3d-measure {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.ann-v2-measure-point {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid #fff;
  flex-shrink: 0;
}
.ann-v2-measure-label {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 20px;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.ann-v2-measure-value {
  background: rgba(0,0,0,0.3);
  padding: 1px 6px;
  border-radius: 10px;
  font-size: 10px;
}

/* ---- Shape 区域 ---- */
.ann-v2-3d-shape {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.ann-v2-shape-region {
  position: relative;
  transition: all var(--ann-transition);
}
.ann-v2-shape-region:hover { filter: brightness(1.3); }
.ann-v2-shape-label {
  padding: 2px 8px;
  border-radius: 10px;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}
`;
