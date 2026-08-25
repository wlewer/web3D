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
export type ToolType = 'select' | 'pin' | 'text' | 'measure' | 'shape' | 'rect' | 'layer';

/** 标注类型（由工具栏选择决定；rect=楼栋框两点绘制） */
export type AnnotationType = 'pin' | 'text' | 'measure' | 'shape' | 'rect';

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

export const DEFAULT_TOOL_DEFAULTS: ToolDefaults = {
  pin: { size: 24, color: '', animation: 'pulse', showNumber: true },
  text: { fontSize: 13, bg: 'rgba(15,17,23,0.92)', align: 'left', bold: false },
  measure: { unit: 'cm', decimals: 2, showPoints: true, showValue: true },
  shape: { fill: '', stroke: '', borderStyle: 'solid', fillOpacity: 0.15 },
  rect: { fill: '', stroke: '', borderStyle: 'solid', fillOpacity: 0.15 },
};

/** 标注扩展属性（PS 级） */
export interface ExtendedAnnotation extends ModelAnnotation {
  size?: number;
  opacity?: number;
  shadow?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  animation?: 'none' | 'pulse' | 'bounce' | 'rotate';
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
