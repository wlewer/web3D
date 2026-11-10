/**
 * 模型类型字典 API（与后端 /api/v1/model-categories 对应）
 */
import { axiosInstance } from '@/admin/core/providers';

export interface ModelCategoryItem {
  id?: string;
  code: string;
  label: string;
  sortOrder: number;
  enabled: boolean;
  isBuiltin?: boolean;
  usage?: number;
}

export const modelCategoriesApi = {
  list: (includeDisabled = false) => axiosInstance.get<{ data: ModelCategoryItem[] }>(
    '/model-categories',
    { params: { include_disabled: includeDisabled } },
  ),

  create: (payload: { label: string; code?: string; sort_order?: number }) =>
    axiosInstance.post<ModelCategoryItem>('/model-categories', payload),

  update: (id: string, payload: { label?: string; sort_order?: number; enabled?: boolean }) =>
    axiosInstance.put<ModelCategoryItem>(`/model-categories/${id}`, payload),

  remove: (id: string) => axiosInstance.delete(`/model-categories/${id}`),
};
