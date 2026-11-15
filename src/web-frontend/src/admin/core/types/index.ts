/**
 * Web3D Admin - 全局类型定义
 * 
 * 包含所有模块共享的类型、接口和枚举
 */

// ==================== 用户相关类型 ====================

export type UserRole = 'super_admin' | 'admin' | 'editor' | 'viewer';

export type UserStatus = 'active' | 'inactive' | 'suspended';

export interface IUser {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  avatar?: string;
  phone?: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export interface IUserCreateDTO {
  username: string;
  email: string;
  password: string;
  role: UserRole;
  phone?: string;
}

export interface IUserUpdateDTO extends Partial<IUserCreateDTO> {
  status?: UserStatus;
}

// ==================== 模型相关类型 ====================

export type ModelStatus = 'pending' | 'approved' | 'rejected' | 'archived' | 'disabled';

// 内置类别 + 允许自定义类别（后端 ModelUpdate.category 接受任意 <=20 字字符串）
export type ModelCategory = 'character' | 'scene' | 'prop' | 'vehicle' | 'box' | 'animation' | 'nature' | 'animal' | 'architecture' | 'food' | 'industry' | 'art' | 'other' | (string & {});

export interface IModel {
  id: string;
  name: string;
  description?: string;
  category: ModelCategory;
  status: ModelStatus;
  thumbnailUrl?: string;
  modelUrl: string;
  // ★ 与后端 ModelFormatEnum 对齐（backend/app/schemas/model.py：sog/streaming 为合法枚举值）
  format: 'glb' | 'gltf' | 'fbx' | 'obj' | 'ply' | 'splat' | 'spz' | 'stl' | 'sog' | 'streaming';
  fileSize: number; // bytes
  polygonCount?: number;
  textureCount?: number;
  createdBy: string; // user id
  createdAt: string;
  updatedAt: string;
  reviewedBy?: string; // user id
  reviewedAt?: string;
  rejectionReason?: string;
  tags?: string[];
  metadata?: Record<string, any>;
  // 首页展示字段
  displayName?: string;
  icon?: string;
  colorHex?: string;
  showOnHomepage?: boolean;
  homepageAdded?: boolean;  // 是否已加入首页配置（关闭后仍保留在官网套件管理）
  showInMobile?: boolean;   // ★ 是否同步到手机端 App（admin「手机端」开关控制）
  sortOrder?: number;
  modelUrlFallback?: string;
  streamUrl?: string;        // 流式渲染URL (meta.json)
  hasStreaming?: boolean;    // 是否有流式渲染文件
  streamFormat?: string;     // ★ 流式子类型：'lod-sog'(分片LOD) / 'sog-bundle'(打包SOG)，列表渲染徽标用
  // ★ 2026-10-18：LOD 转换任务状态（后端 convert_tasks.model_id 聚合，单一真源）
  //   覆盖上传自动/行内单模型/批量三条建造路径；列表「流式渲染」列据此展示「转换中/失败」。
  lodTask?: {
    taskId?: string;
    status: string;          // running/queued/partial/paused/failed
    progress: number;
    message: string;
  };
  cameraParams?: string;     // ★ 镜头坐标 JSON: { position: [x,y,z], target: [x,y,z], zoom: n }
  // ★ 2026-10-29 碰撞体（引擎行走模式 walk 的前置产物，splat-transform --voxel-carve 产出）
  collisionUrl?: string;     // 已就绪时的 ?collision= URL（scene.voxel.json / .collision.glb）
  hasCollision?: boolean;    // 磁盘上是否已有碰撞体产物
  collisionMeta?: {          // 候选探针结果（上传时分析，缓存在 metadata_json.collision）
    eligible?: boolean;
    reason?: string;         // ready / ready_to_generate / horizontal_too_small / no_source / no_bounds
    horizontal?: [number, number];  // 水平占地 [x, z]（米），引擎门槛 ≥5m
    size?: [number, number, number];
    suggestFill?: string;
    generatedAt?: string;
    probedAt?: string;
  };
  // 碰撞体生成任务状态（ConvertTask.target_format='collision'，与 lodTask 同构）
  collision_task?: {
    task_id?: string;
    taskId?: string;
    status: string;          // running/queued/partial/paused/failed
    progress: number;
    message: string;
  };
}

export interface IModelCreateDTO {
  name: string;
  description?: string;
  category: ModelCategory;
  modelUrl: string;
  format: IModel['format'];
  tags?: string[];
}

export interface IModelReviewDTO {
  status: 'approved' | 'rejected';
  rejectionReason?: string;
}

// ==================== 模板相关类型 ====================

export type TemplateStatus = 'draft' | 'published' | 'archived';

export type TemplateCategory = 'landing' | 'gallery' | 'editor' | 'custom';

export interface ITemplateLayout {
  type: 'grid' | 'flex' | 'absolute';
  columns?: number;
  rows?: number;
  gap?: number;
  components: ITemplateComponent[];
}

export interface ITemplateComponent {
  id: string;
  type: string;
  props: Record<string, any>;
  position?: { x: number; y: number };
  size?: { width: number; height: number };
  children?: ITemplateComponent[];
}

export interface ITemplate {
  id: string;
  name: string;
  description?: string;
  category: TemplateCategory;
  status: TemplateStatus;
  thumbnailUrl?: string;
  layout: ITemplateLayout;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
  usageCount: number;
}

export interface ITemplateCreateDTO {
  name: string;
  description?: string;
  category: TemplateCategory;
  layout: ITemplateLayout;
}

export interface ITemplateVersion {
  id: string;
  templateId: string;
  version: number;
  layout: ITemplateLayout;
  createdBy: string;
  createdAt: string;
  changeLog?: string;
}

// ==================== API 响应类型 ====================

export interface IPaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface IApiResponse<T = any> {
  success: boolean;
  data?: T;
  message?: string;
  error?: string;
  code?: number;
}

// ==================== 通用类型 ====================

export type SortOrder = 'asc' | 'desc';

export interface ISortConfig {
  field: string;
  order: SortOrder;
}

export interface IFilterConfig {
  field: string;
  operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in';
  value: any;
}

export interface IListParams {
  page?: number;
  pageSize?: number;
  sort?: ISortConfig;
  filters?: IFilterConfig[];
  search?: string;
}

// ==================== 权限类型 ====================

export type Permission = 
  | 'user:list'
  | 'user:create'
  | 'user:update'
  | 'user:delete'
  | 'user:view'
  | 'model:list'
  | 'model:create'
  | 'model:update'
  | 'model:delete'
  | 'model:review'
  | 'model:view'
  | 'template:list'
  | 'template:create'
  | 'template:update'
  | 'template:delete'
  | 'template:publish'
  | 'template:view';

export interface IRole {
  id: string;
  name: string;
  description?: string;
  permissions: Permission[];
}

// ==================== 日志类型 ====================

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface IOperationLog {
  id: string;
  userId: string;
  action: string;
  resource: string;
  resourceId?: string;
  details?: Record<string, any>;
  ipAddress?: string;
  userAgent?: string;
  level: LogLevel;
  createdAt: string;
}
