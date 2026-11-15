/**
 * 模型管理模块 - 类型定义
 */

import type { IModel, IModelCreateDTO, IModelReviewDTO, ModelStatus, ModelCategory } from '@/admin/core/types';

// 重新导出核心类型
export type { IModel, IModelCreateDTO, IModelReviewDTO, ModelStatus, ModelCategory };

// 模型列表查询参数
export interface IModelListParams {
  page?: number;
  pageSize?: number;
  name?: string;
  category?: ModelCategory;
  status?: ModelStatus;
  format?: string;
  createdBy?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  /** 多字段搜索（名称+标签+描述） */
  tags?: string;
  description?: string;
  /** 流式渲染筛选 */
  hasStreaming?: boolean;
  /** 碰撞体筛选（行走模式 walk 前置产物，磁盘上是否有 scene.voxel.json+.bin / .collision.glb） */
  hasCollision?: boolean;
  /** 转换中筛选（有 running/queued/paused 转换任务：碰撞体 / LOD / 流式） */
  converting?: boolean;
}

// 模型统计信息
export interface IModelStats {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
  archived: number;
  disabled: number;
  /** 流式模型数量（已就绪） */
  streaming?: number;
  /** 碰撞体模型数量（已就绪，可直接走行走模式） */
  collision?: number;
  /** 转换中模型数量（有 running/queued/paused 任务的模型，去重） */
  converting?: number;
  byCategory: Record<ModelCategory, number>;
  totalSize: number; // bytes
}

// 批量审核参数
export interface IModelBatchReview {
  ids: string[];
  status: 'approved' | 'rejected';
  rejectionReason?: string;
}

// 模型筛选选项
export interface IModelFilterOptions {
  categories: Array<{ value: ModelCategory; label: string }>;
  statuses: Array<{ value: ModelStatus; label: string }>;
  formats: Array<{ value: string; label: string }>;
}
