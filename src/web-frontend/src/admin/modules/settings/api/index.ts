/**
 * 系统设置模块 - API 调用
 */

import axios from 'axios';
import { axiosInstance } from '@/admin/core/providers';

// 为 SuperSplat API 创建专用实例（不经过 camelCase 响应转换）
// 后端返回 snake_case，前端 SuperSplatTask 接口也使用 snake_case
const rawAxios = axios.create({
  baseURL: '/api/v1',
  timeout: 30000,
  headers: { 'Content-Type': 'application/json' },
});

// 只添加 token 请求拦截器（不添加响应转换）
rawAxios.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token');
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export interface ApiKeyItemOption {
  label: string;
  value: string;
}

export interface ApiKeyItem {
  id: string;
  category: string;
  configKey: string;
  value: string;
  label: string;
  description: string;
  placeholder?: string;
  isSecret?: boolean;
  /** 后端驱动的动态输入类型：secret / bool / enum / url / text（单一真源） */
  inputType?: 'secret' | 'bool' | 'enum' | 'url' | 'text';
  /** enum 类型的候选项 */
  options?: ApiKeyItemOption[];
  sortOrder: number;
  isActive: boolean;
  source: 'db' | 'env' | 'none';
  updatedAt: string | null;
}

export interface ApiKeyCategory {
  label: string;
  modelHint?: string;
  items: ApiKeyItem[];
}

export interface ApiKeysResponse {
  categories: Record<string, ApiKeyCategory>;
}

export interface ApiKeyUpdateItem {
  id: string;
  value: string | null;
  isActive: boolean | null;
}

/**
 * 系统设置 API
 */
export interface EndpointItem {
  key: string;
  value: string;
  label: string;
  placeholder: string;
  description?: string;
  source: 'db' | 'env' | 'default';
  sortOrder?: number;
}

export interface EndpointUpdatePayload {
  key: string;
  value: string;
}

export interface EndpointsResponse {
  items: EndpointItem[];
  updatedAt: string | null;
}

/** AI 参数顾问连通测试结果（后端不返回 Key） */
export interface AiLlmTestResult {
  ok: boolean;
  provider: string;
  model: string;
  enabled?: boolean;
  status?: number;
  latency_ms?: number;
  error?: string;
  retryable?: boolean;
}

export const settingsApi = {
  /**
   * 获取所有 API 密钥配置   */
  getApiKeys: () => {
    return axiosInstance.get<ApiKeysResponse>('/settings/api-keys');
  },

  /**
   * 批量更新 API 密钥配置
   */
  batchUpdateApiKeys: (items: ApiKeyUpdateItem[]) => {
    return axiosInstance.put<{ message: string; updatedCount: number }>(
      '/settings/api-keys/batch',
      { items },
    );
  },

  /**
   * 同步预定义密钥配置项
   */
  syncApiKeyDefinitions: () => {
    return axiosInstance.post<{ message: string; added: number; updated: number }>(
      '/settings/api-keys/sync',
    );
  },

  /**
   * 测试「AI 大模型参数顾问」配置（按库里已保存的配置真发 1 token）
   * 注意：只探 /models 会误判（Key 有效但模型未开通），所以后端直接打 chat。
   */
  testAiLlmConfig: () => {
    return axiosInstance.post<AiLlmTestResult>('/settings/api-keys/ai-llm/test', {});
  },

  /**
   * 获取服务端点配置（后端API地址等）
   */
  getServiceEndpoints: () => {
    return axiosInstance.get<EndpointsResponse>('/settings/service-endpoints');
  },

  /**
   * 保存服务端点配置（仅传需要更新的 key/value）
   */
  saveServiceEndpoints: (items: EndpointUpdatePayload[]) => {
    return axiosInstance.put<{ message: string; items: { key: string; value: string }[] }>(
      '/settings/service-endpoints',
      { items },
    );
  },

  /** 获取全局渲染默认配置 */
  getRenderDefaults: () => {
    return axiosInstance.get<{ value: any }>('/settings/render-defaults');
  },

  /** 保存全局渲染默认配置 */
  saveRenderDefaults: (value: any) => {
    return axiosInstance.put<{ message: string }>('/settings/render-defaults', { value });
  },

  /** ★ 编辑器外观：画布背景配色盘（公开读 / 管理员写） */
  getEditorAppearance: () => {
    return axiosInstance.get<{ value: { version?: number; defaultId: string; backgrounds: { id: string; label: string; color: string }[] } }>('/settings/editor-appearance');
  },
  saveEditorAppearance: (value: { defaultId: string; backgrounds: { id: string; label: string; color: string }[] }) => {
    return axiosInstance.put<{ message?: string }>('/settings/editor-appearance', { value });
  },

};

// ========== SuperSplat 模型下载 ==========

export interface SuperSplatTask {
  id: string;
  model_id: string;
  title: string;
  remark: string | null;
  status: string;
  progress: number;
  message: string | null;
  /** 元数据格式：standard=meta.json / lod=lod-meta.json（LOD 八叉树） */
  format_kind?: 'standard' | 'lod' | null;
  gaussian_count: number | null;
  compressed_size: number | null;
  ply_size: number | null;
  ply_path: string | null;
  output_dir: string | null;
  error_detail: string | null;
  downloaded_files: number | null;
  imported: boolean;
  imported_model_id: string | null;
  /** 来源平台：supersplat / explorerglobal */
  platform?: string;
  created_at: string | null;
  updated_at: string | null;
}

export interface SuperSplatTaskListResponse {
  items: SuperSplatTask[];
  total: number;
  page: number;
  page_size: number;
}

export interface SuperSplatPreview {
  model_id: string;
  version: number;
  /** 元数据格式：standard=meta.json 标准流式 / lod=lod-meta.json LOD 八叉树流式 / sog=知天下单文件 */
  format_kind?: 'standard' | 'lod' | 'sog';
  gaussian_count: number;
  generator: string;
  bounds: {
    min: number[];
    max: number[];
  };
  preview_url: string;
  /** 知天下平台扩展字段 */
  platform?: string;
  title?: string;
  formats?: string[];
  splat_size_mb?: number;
}

export const supersplatApi = {
  /** 提交下载任务；version=0 表示自动探测（推荐），1/2/3 指定优先版本 */
  startDownload: (modelId: string, version = 0, title?: string, platform = 'supersplat') =>
    rawAxios.post<{ task: SuperSplatTask; message: string }>(
      '/settings/supersplat/download',
      { model_id: modelId, version, title, platform },
    ),

  /** 获取任务列表 */
  getTasks: (params?: { status?: string; page?: number; page_size?: number }) =>
    rawAxios.get<SuperSplatTaskListResponse>('/settings/supersplat/tasks', { params }),

  /** 获取单个任务 */
  getTask: (taskId: string) =>
    rawAxios.get<SuperSplatTask>(`/settings/supersplat/tasks/${taskId}`),

  /** 按模型ID获取任务 */
  getTaskByModel: (modelId: string) =>
    rawAxios.get<SuperSplatTask>(`/settings/supersplat/tasks/by-model/${modelId}`),

  /** 删除模型 */
  deleteModel: (modelId: string) =>
    rawAxios.delete<{ message: string }>(`/settings/supersplat/models/${modelId}`),

  /** 重试失败任务 */
  retryTask: (modelId: string) =>
    rawAxios.post<{ task: SuperSplatTask; message: string }>(
      `/settings/supersplat/retry/${modelId}`,
    ),

  /** 预览模型信息；version=0 表示自动探测（推荐），1/2/3 指定优先版本 */
  previewModel: (modelId: string, version = 0, platform = 'supersplat') =>
    rawAxios.post<SuperSplatPreview>('/settings/supersplat/preview', {
      model_id: modelId,
      version,
      platform,
    }),

  /** 从任意链接/ID 解析模型（含预览信息） */
  resolveUrl: (url: string) =>
    rawAxios.post<SuperSplatPreview & { success: boolean; resolved_from: string | null }>(
      '/settings/supersplat/resolve',
      { url },
    ),

  /** 手动触发 PLY 转换 */
  convertToPly: (taskId: string) =>
    rawAxios.post<{ success: boolean; message: string }>(
      `/settings/supersplat/tasks/${taskId}/convert`,
    ),

  /** 导入模型到模型管理 */
  importToModelList: (modelId: string) =>
    rawAxios.post<{ message: string; model: any }>(
      `/settings/supersplat/models/${modelId}/import`,
    ),

  /** 更新任务信息 */
  updateTask: (taskId: string, data: { title?: string; remark?: string }) =>
    rawAxios.put<{ task: SuperSplatTask; message: string }>(
      `/settings/supersplat/tasks/${taskId}`,
      data,
    ),

  /** 环境健康检查 */
  healthCheck: () =>
    rawAxios.get<{ healthy: boolean; checks: Record<string, any> }>(
      '/settings/supersplat/health',
    ),
};

export default settingsApi;

// ========== 数据库迁移（SQLite -> PostgreSQL） ==========

export interface MigrateTableResult {
  table: string;
  status: 'ok' | 'skipped_no_source' | 'read_error' | 'write_error' | 'truncate_skip';
  rows: number;
  error?: string;
}

export interface MigrateResponse {
  source: string;
  target: string;
  mode: string;
  totalRows: number;
  total_rows?: number;
  tables: MigrateTableResult[];
}

export const dbMigrateApi = {
  /** 迁移开发机 SQLite 全量数据到目标 PostgreSQL */
  migrateSqliteToPg: (payload: {
    sqlite_path?: string;
    pg_url?: string;
    mode?: 'upsert' | 'overwrite';
    tables?: string[];
  }) => axiosInstance.post<MigrateResponse>('/system/db/migrate/sqlite-to-pg', payload),

  /** 迁移前预览（表与行数） */
  previewMigration: (payload: { sqlite_path?: string; pg_url?: string }) =>
    axiosInstance.post('/system/db/migrate/preview', payload),
};
