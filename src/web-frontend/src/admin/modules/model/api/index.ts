/**
 * 模型管理模块 - API 调用
 */

import { axiosInstance } from '@/admin/core/providers';
import type {
  IModel,
  IModelCreateDTO,
  IModelReviewDTO,
  IModelListParams,
  IModelStats,
  IModelBatchReview,
} from '../types';
import type { IPaginatedResponse } from '@/admin/core/types';

/**
 * 模型 API
 */
export const modelApi = {
  /**
   * 获取模型列表（分页）
   *
   * ★ 修复 2026-10-08：前端参数是 camelCase（pageSize/createdBy/sortBy），
   *   后端 FastAPI 只认 snake_case（page_size/created_by/sort_by）。
   *   此前原样下发被后端静默忽略 → 分页恒为默认 10 条，
   *   「模型库选择」弹窗只能看到最新 10 个模型 —— 155 个模型里第 11 名
   *   以后的永远选不到（含新导入模型），转换 LOD 时只能被迫走文件上传。
   */
  getList: (params?: IModelListParams) => {
    const mapped: Record<string, unknown> | undefined = params
      ? Object.fromEntries(
          Object.entries({
            page: params.page,
            page_size: params.pageSize,
            name: params.name,
            category: params.category,
            status: params.status,
            format: params.format,
            created_by: params.createdBy,
            sort_by: params.sortBy,
            sort_order: params.sortOrder,
            // ★ 修复 2026-10-10：漏传 has_streaming → 「可流式」筛选被后端静默忽略，
            //   列表恒为全量（与 2026-10-08 漏 page_size 同类断链）
            has_streaming: params.hasStreaming,
          }).filter(([, v]) => v !== undefined && v !== ''),
        )
      : undefined;
    return axiosInstance.get<IPaginatedResponse<IModel>>('/models/', { params: mapped });
  },

  /**
   * 获取单个模型
   */
  getById: (id: string) => {
    return axiosInstance.get<IModel>(`/models/${id}`);
  },

  /**
   * 创建模型
   */
  create: (data: IModelCreateDTO) => {
    return axiosInstance.post<IModel>('/models/', data);
  },

  /**
   * 更新模型
   */
  update: (id: string, data: Partial<IModel>) => {
    return axiosInstance.put<IModel>(`/models/${id}`, data);
  },

  /**
   * 删除模型
   */
  delete: (id: string) => {
    return axiosInstance.delete(`/models/${id}`);
  },

  /**
   * 审核模型
   */
  review: (id: string, data: IModelReviewDTO) => {
    return axiosInstance.post<IModel>(`/models/${id}/review`, data);
  },

  /**
   * 批量删除模型
   */
  batchDelete: (ids: string[]) => {
    return axiosInstance.post('/models/batch-delete', { ids });
  },

  /**
   * 批量审核
   */
  batchReview: (data: IModelBatchReview) => {
    return axiosInstance.post('/models/batch-review', data);
  },

  /**
   * 获取模型统计
   */
  getStats: () => {
    return axiosInstance.get<IModelStats>('/models/stats');
  },

  /**
   * 归档模型
   */
  archive: (id: string) => {
    return axiosInstance.patch(`/models/${id}/archive`);
  },

  /**
   * 切换模型可见性（启用/禁用）
   */
  toggleVisibility: (id: string) => {
    return axiosInstance.patch<{ message: string; status: string }>(`/models/${id}/toggle-visibility`);
  },

  /**
   * 替换模型文件（管理员）
   */
  replaceFile: (id: string, file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return axiosInstance.post<IModel>(`/models/${id}/file`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  /**
   * 上传模型文件（管理员）
   */
  upload: (file: File, category?: string, extraFields?: {
    displayName?: string;
    icon?: string;
    colorHex?: string;
    showOnHomepage?: boolean;
    sortOrder?: number;
    autoLod?: boolean;
  }) => {
    const formData = new FormData();
    formData.append('file', file);
    if (category) formData.append('category', category);
    if (extraFields?.displayName) formData.append('display_name', extraFields.displayName);
    if (extraFields?.icon) formData.append('icon', extraFields.icon);
    if (extraFields?.colorHex) formData.append('color_hex', extraFields.colorHex);
    if (extraFields?.showOnHomepage) {
      formData.append('show_on_homepage', 'true');
      formData.append('homepage_added', 'true');
    }
    if (extraFields?.sortOrder !== undefined) formData.append('sort_order', String(extraFields.sortOrder));
    // ★ 单传(autoLod=true)入库即自动建 LOD；批量(autoLod=false)走快速单文件，
    //   留待「批量转 LOD」按钮统一触发，避免占用通道拖慢批量入库。
    formData.append('auto_lod', extraFields?.autoLod === false ? 'false' : 'true');
    return axiosInstance.post<IModel>('/models/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  /**
   * 一键建造分级 LOD 流式（服务端后台顺序执行）
   * 复用 settings/model-convert/batch-lod 端点：与批量转换共用同一套源解析
   * （优先原始 PLY，无则降级到压缩源），逻辑零重复。
   * body: { model_ids: [id], only_missing: false }
   * —— 单模型按钮是用户显式指定，语义为「建/重建」：目录里残留上次建的 lod-meta.json
   *    （转换记录已删但产物还在）时必须强制重建，否则 only_missing=true 会静默跳过，
   *    出现"已提交却没有任何转换记录"的假死（2026-10-11 实锤）。批量转换仍传 true 保持幂等。
   */
  buildLod: (id: string) => {
    return axiosInstance.post<{ batch_id: string; message: string; total: number }>(
      '/settings/model-convert/batch-lod',
      { model_ids: [id], only_missing: false },
    );
  },

  /**
   * 查询 batch-lod 批次实时状态（前端轮询，显示建造中/完成/失败）
   * 返回 { batches: [{ batch_id, status, total, done, skipped, failed, current, last_error, summary }] }
   */
  lodStatus: () => {
    return axiosInstance.get<{ batches: Array<Record<string, unknown>> }>(
      '/settings/model-convert/batch-lod/status',
    );
  },

  /** 打开模型文件所在目录（系统文件管理器，仅 /static-models/ 下路径） */
  openModelDir: (path: string) => {
    return axiosInstance.get<{ success: boolean; message: string }>(
      '/settings/model-convert/open-static-dir',
      { params: { path } },
    );
  },
};

export default modelApi;
