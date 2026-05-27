// api/model.js - 模型相关接口
import { get } from './request';

/**
 * 获取首页模型列表
 * GET /api/v1/models/homepage
 * 返回：{ data: [...], total: number }
 */
export function getHomepageModels() {
  return get('/api/v1/models/homepage');
}

/**
 * 获取模型列表（画廊）
 * GET /api/v1/models?page=1&page_size=20&category=xxx
 * 返回：{ data: [...], total: number }
 */
export function getModelList(params = {}) {
  return get('/api/v1/models', {
    page: params.page || 1,
    page_size: params.pageSize || 20,
    category: params.category || undefined,
  });
}

/**
 * 获取模型统计
 * GET /api/v1/models/stats
 */
export function getModelStats() {
  return get('/api/v1/models/stats');
}

/**
 * 获取单个模型详情
 * GET /api/v1/models/:id
 */
export function getModelDetail(id) {
  return get(`/api/v1/models/${id}`);
}

/**
 * 获取首页设置（轮播图等）
 * GET /api/v1/settings/homepage_settings
 */
export function getHomepageSettings() {
  return get('/api/v1/settings/homepage_settings');
}
