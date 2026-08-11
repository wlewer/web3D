/**
 * 用户服务 - 对接 FastAPI /api/v1/users, /api/v1/quota
 */
const http = require('../utils/request');

const userService = {

  /**
   * 获取当前用户信息
   */
  getProfile() {
    return http.get('/auth/me');
  },

  /**
   * 获取用户详情
   * @param {string|number} userId
   */
  getUserById(userId) {
    return http.get(`/users/${userId}`);
  },

  /**
   * 更新用户信息
   * @param {Object} data - { nickname, avatar_url, ... }
   */
  updateProfile(data) {
    const userId = this._getUserId();
    return http.put(`/users/${userId}`, data);
  },

  /**
   * 获取额度使用统计
   */
  getQuotaBalance() {
    return http.get('/quota/balance');
  },

  /**
   * 获取用户统计
   */
  getUserStats() {
    return http.get('/users/stats');
  },

  /**
   * 获取用户模型列表
   * @param {Object} params
   */
  getUserModels(params = {}) {
    return http.get('/models/', {
      page: params.page || 1,
      page_size: params.pageSize || 20
    });
  },

  /**
   * 获取用户生成历史
   * 注意：此接口需后端支持，当前假设通过模型列表筛选
   */
  async getGenerationHistory(page = 1, pageSize = 20) {
    return http.get('/models/', {
      page: page,
      page_size: pageSize,
      category: 'ai-generated',
      sort_by: 'created_at',
      sort_order: 'desc'
    });
  },

  // ===== 内部 =====
  _getUserId() {
    const { get } = require('../utils/storage');
    const UserInfo = get('web3d_user_info');
    return UserInfo?.id || '';
  }
};

module.exports = userService;
