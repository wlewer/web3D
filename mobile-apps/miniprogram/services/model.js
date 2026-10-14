/**
 * 模型服务 - 对接 FastAPI /api/v1/models
 */
const http = require('../utils/request');
const config = require('../utils/config');
const { COLORS } = require('../utils/color-map');

const modelService = {

  /**
   * 获取公开模型列表
   * @param {Object} params - { page, pageSize, category, keyword, sortBy }
   * @returns {Promise<Object>}
   */
  getPublicModels(params = {}) {
    // 后端限制 page_size ≤ 100
    const pageSize = Math.min(params.pageSize || 20, 100);
    const query = {
      page: params.page || 1,
      page_size: pageSize,
    };
    if (params.category) query.category = params.category;
    return http.get('/models/public', query);
  },

  /**
   * 获取首页推荐模型
   */
  getHomepageModels() {
    return http.get('/models/homepage');
  },

  /**
   * 获取模型列表（需认证）
   */
  getModels(params = {}) {
    return http.get('/models/', {
      page: params.page || 1,
      page_size: params.pageSize || 20,
      category: params.category || '',
      status: params.status || ''
    });
  },

  /**
   * 获取模型详情
   * @param {string|number} modelId
   */
  getModelDetail(modelId, options = {}) {
    return http.get(`/models/${modelId}`, {}, options);
  },

  /**
   * 获取降采样点云预览数据（无认证）
   * 用于 viewer-native 兼容模式：web-view 主链路不可用时的 WebGL1 点云兜底。
   */
  getPreview(modelId) {
    return http.get(`/models/${modelId}/preview`, {}, { skipErrorToast: true });
  },

  /**
   * 获取轻量级查看器URL
   * 后端自动降采样 400MB PLY → ~2MB，然后返回 SuperSplat viewer URL
   */
  getLightweightViewerUrl(modelId) {
    return http.get(`/models/${modelId}/lightweight-viewer`, {}, { skipErrorToast: true });
  },

  /**
   * 更新模型信息
   * @param {string|number} modelId
   * @param {Object} data
   */
  updateModel(modelId, data) {
    return http.put(`/models/${modelId}`, data);
  },

  /**
   * 删除模型
   * @param {string|number} modelId
   */
  deleteModel(modelId) {
    return http.delete(`/models/${modelId}`);
  },

  /**
   * 上传模型文件
   * @param {string} filePath - 本地文件路径
   * @param {Object} formData - { name, description, category, tags }
   * @param {Function} onProgress - 进度回调
   */
  uploadModel(filePath, formData = {}, onProgress = null) {
    return http.upload('/models/upload', filePath, formData, 'file', onProgress);
  },

  /**
   * 通过文件路径导入模型
   * @param {string} filePath - 服务器端文件路径
   */
  importModel(filePath) {
    return http.post('/models/import', { file_path: filePath });
  },

  /**
   * 切换模型可见性
   * @param {string|number} modelId
   */
  toggleVisibility(modelId) {
    return http.patch(`/models/${modelId}/toggle-visibility`);
  },

  /**
   * 归档模型
   * @param {string|number} modelId
   */
  archiveModel(modelId) {
    return http.patch(`/models/${modelId}/archive`);
  },

  /**
   * 切换点赞（无需登录）
   * @param {string|number} modelId
   */
  toggleLike(modelId) {
    return http.post(`/models/${modelId}/like`, {}, { skipErrorToast: true });
  },

  /**
   * 记录观看（无需登录）
   * @param {string|number} modelId
   */
  addView(modelId) {
    return http.post(`/models/${modelId}/view`, {}, { skipErrorToast: true });
  },

  /**
   * 格式化模型文件大小
   * @param {number} bytes
   * @returns {string}
   */
  formatFileSize(bytes) {
    if (!bytes) return '未知';
    const units = ['B', 'KB', 'MB', 'GB'];
    let size = bytes;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex++;
    }
    return `${size.toFixed(1)} ${units[unitIndex]}`;
  },

  /**
   * 格式化模型格式标签
   * @param {string} format - glb/gltf/spz/stl/ply/obj
   * @returns {{label: string, color: string}}
   */
  getFormatTag(format) {
    return config.MODEL_FORMATS[format?.toLowerCase()] || { label: format?.toUpperCase() || '未知', color: COLORS.fallback };
  },

  /**
   * 获取模型预览图 URL
   * @param {Object} model - 模型对象
   * @returns {string}
   */
  getThumbnailUrl(model) {
    // 后端字段: thumbnail_url（与Web端一致）
    return model.thumbnail_url || model.thumbnail || '';
  }
};

module.exports = modelService;
