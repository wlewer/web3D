/**
 * ModelAnnotationTypes - 3D模型热点标注系统类型定义
 *
 * 功能：定义热点标注的数据模型、组件配置接口、命令式ref接口
 *
 * 设计原则：
 * - 纯类型，零依赖，可被任意模块引用
 * - 坐标使用「模型局部坐标系」存储（非裸世界坐标），确保标注跟随模型变换
 * - 支持后台预设 + 前端编辑 + JSON导入导出 三种数据来源
 *
 * @version 1.0.0
 */

import type * as THREE from 'three';

/** 热点标注数据 */
export interface ModelAnnotation {
  /** 唯一ID */
  id: string;
  /** 标题（弹窗标题） */
  title: string;
  /** 详细描述 */
  description: string;
  /**
   * 3D空间坐标（模型局部坐标系）
   * 记录的是模型变换前的原始坐标，显示时经 localToWorld 转换为世界坐标
   */
  position: [number, number, number];
  /** Pin颜色（默认 #ff4757） */
  color?: string;
  /** 图标（emoji 或文本，可选） */
  icon?: string;
  /** 外链列表（可选） */
  links?: { label: string; url: string }[];
  /** 关联图片URL（可选） */
  image?: string;
  /** 创建时间 */
  createdAt?: string;
  /** 最后更新时间 */
  updatedAt?: string;
}

/** 数据保存策略 */
export type AnnotationSaveMode =
  | 'none'        // 不持久化（纯展示/临时）
  | 'callback'    // 每次变更回调 onSave（上层写数据库）
  | 'json'        // 手动导出/导入 JSON 文件（离线/配置）
  | 'both';       // callback + 手动导入导出（推荐，最灵活）

/** 组件Props（供 ModelAnnotationEditor 使用） */
export interface ModelAnnotationEditorProps {
  /** 模型URL */
  modelUrl: string;
  /** 模型格式（spz/glb/ply/stl/obj） */
  modelFormat?: string;
  /** 后台/数据库预设标注（模型库打开时自动带出） */
  initialAnnotations?: ModelAnnotation[];
  /** 是否允许编辑（默认 false = 只查看） */
  editable?: boolean;
  /** 默认是否进入编辑模式（默认 false） */
  defaultEditMode?: boolean;

  // ========== 渲染体验（面向未来） ==========
  /** 是否启用遮挡检测（Pin被模型挡住时变半透明，默认 true） */
  enableOcclusion?: boolean;
  /** 是否启用背面隐藏（Pin在模型背面时淡出，默认 true） */
  enableBackfaceCull?: boolean;
  /** 标注距离相机超过该值时淡出（默认 20，0=不限制） */
  maxDisplayDistance?: number;
  /** Pin尺寸（px，默认 28） */
  pinSize?: number;
  /** 默认Pin颜色（默认 #ff4757） */
  pinColor?: string;
  /** 是否显示Pin编号（默认 true） */
  showNumbers?: boolean;
  /** 语言（默认 zh-CN） */
  language?: 'zh-CN' | 'en-US';

  // ========== 数据持久化 ==========
  /** 保存策略（默认 'both'） */
  saveMode?: AnnotationSaveMode;
  /** 标注变更回调（用于写回后台） */
  onSave?: (annotations: ModelAnnotation[], meta: { modelUrl: string }) => void;
  /** 标注内容变化回调（任何CRUD） */
  onChange?: (annotations: ModelAnnotation[]) => void;

  /** children：作为 viewer 容器（通常传入 Base3DViewer 或 UniversalGaussianCardV3） */
  children?: React.ReactNode;
  className?: string;
}

/** 命令式ref接口（动态调控复用） */
export interface ModelAnnotationEditorRef {
  // ========== 模式控制 ==========
  setEditMode: (on: boolean) => void;
  toggleEditMode: () => boolean;
  isEditMode: () => boolean;

  // ========== CRUD ==========
  addAnnotation: (a: Partial<ModelAnnotation>) => ModelAnnotation;
  updateAnnotation: (id: string, patch: Partial<ModelAnnotation>) => void;
  removeAnnotation: (id: string) => void;
  clearAnnotations: () => void;

  // ========== 数据 ==========
  getAnnotations: () => ModelAnnotation[];
  setAnnotations: (list: ModelAnnotation[]) => void;
  exportJSON: () => string;
  importJSON: (json: string) => void;

  // ========== 视角 ==========
  /** 相机平滑飞到指定标注（需配合 focus 回调） */
  focusAnnotation: (id: string) => void;

  // ========== 渲染 ==========
  setVisibility: (show: boolean) => void;
  /** 手动刷新投影（如容器尺寸变化时） */
  refresh: () => void;
}

/** 标注Pin的屏幕投影结果 */
export interface AnnotationScreenPos {
  /** 屏幕X（容器内相对坐标） */
  x: number;
  /** 屏幕Y（容器内相对坐标） */
  y: number;
  /** 是否在相机前方（背面=false，应隐藏） */
  inFront: boolean;
  /** 是否被模型遮挡 */
  occluded: boolean;
  /** 与相机距离（用于距离淡出） */
  distance: number;
}

/** 外部提供给Layer的viewer句柄（从children viewer ref 提取） */
export interface AnnotationViewerHandle {
  /** 获取模型对象 */
  getModel: () => THREE.Object3D | null;
  /** 获取相机对象 */
  getCamera: () => THREE.Camera | null;
  /** 获取模型当前世界缩放值（供 Pin 自然缩放） */
  getModelScale?: () => number;
  /** 获取容器尺寸 */
  getSize: () => { width: number; height: number };
  /** 世界坐标拾取（点击模型表面返回世界坐标） */
  pickPoint: (clientX: number, clientY: number) => THREE.Vector3 | null;
  /** 监听相机变化（每帧回调） */
  onFrame?: (cb: () => void) => () => void;
  /** 相机飞行到指定标注（可选，需viewer支持） */
  focus?: (annotationId: string) => void;
}
