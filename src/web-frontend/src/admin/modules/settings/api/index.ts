/**
 * 系统设置模块 - API 调用
 */

import { axiosInstance } from '@/admin/core/providers';

export interface ApiKeyItem {
  id: string;
  category: string;
  configKey: string;
  value: string;
  label: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
  source: 'db' | 'env' | 'none';
  updatedAt: string | null;
}

export interface ApiKeyCategory {
  label: string;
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
export const settingsApi = {
  /**
   * 获取所有 API 密钥配置
   */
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
  gaussian_count: number | null;
  compressed_size: number | null;
  ply_size: number | null;
  ply_path: string | null;
  output_dir: string | null;
  error_detail: string | null;
  downloaded_files: number | null;
  imported: boolean;
  imported_model_id: string | null;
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
  gaussian_count: number;
  generator: string;
  bounds: {
    min: number[];
    max: number[];
  };
  preview_url: string;
}

export const supersplatApi = {
  /** 提交下载任务 */
  startDownload: (modelId: string, version = 1, title?: string) =>
    axiosInstance.post<{ task: SuperSplatTask; message: string }>(
      '/settings/supersplat/download',
      { model_id: modelId, version, title },
    ),

  /** 获取任务列表 */
  getTasks: (params?: { status?: string; page?: number; page_size?: number }) =>
    axiosInstance.get<SuperSplatTaskListResponse>('/settings/supersplat/tasks', { params }),

  /** 获取单个任务 */
  getTask: (taskId: string) =>
    axiosInstance.get<SuperSplatTask>(`/settings/supersplat/tasks/${taskId}`),

  /** 按模型ID获取任务 */
  getTaskByModel: (modelId: string) =>
    axiosInstance.get<SuperSplatTask>(`/settings/supersplat/tasks/by-model/${modelId}`),

  /** 删除模型 */
  deleteModel: (modelId: string) =>
    axiosInstance.delete<{ message: string }>(`/settings/supersplat/models/${modelId}`),

  /** 重试失败任务 */
  retryTask: (modelId: string) =>
    axiosInstance.post<{ task: SuperSplatTask; message: string }>(
      `/settings/supersplat/retry/${modelId}`,
    ),

  /** 预览模型信息 */
  previewModel: (modelId: string, version = 1) =>
    axiosInstance.post<SuperSplatPreview>('/settings/supersplat/preview', {
      model_id: modelId,
      version,
    }),

  /** 从任意链接/ID 解析模型（含预览信息） */
  resolveUrl: (url: string) =>
    axiosInstance.post<SuperSplatPreview & { success: boolean; resolved_from: string | null }>(
      '/settings/supersplat/resolve',
      { url },
    ),

  /** 手动触发 PLY 转换 */
  convertToPly: (taskId: string) =>
    axiosInstance.post<{ success: boolean; message: string }>(
      `/settings/supersplat/tasks/${taskId}/convert`,
    ),

  /** 导入模型到模型管理 */
  importToModelList: (modelId: string) =>
    axiosInstance.post<{ message: string; model: any }>(
      `/settings/supersplat/models/${modelId}/import`,
    ),

  /** 更新任务信息 */
  updateTask: (taskId: string, data: { title?: string; remark?: string }) =>
    axiosInstance.put<{ task: SuperSplatTask; message: string }>(
      `/settings/supersplat/tasks/${taskId}`,
      data,
    ),

  /** 环境健康检查 */
  healthCheck: () =>
    axiosInstance.get<{ healthy: boolean; checks: Record<string, any> }>(
      '/settings/supersplat/health',
    ),
};

export default settingsApi;
