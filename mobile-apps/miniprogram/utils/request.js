/**
 * 统一网络请求封装
 * - 自动携带 JWT Token
 * - 401 自动刷新 Token
 * - 统一错误处理
 * - 请求/响应拦截
 */
const storage = require('./storage');
const config = require('./config');

// 请求队列，用于 401 并发处理
let isRefreshing = false;
let refreshQueue = [];
let requestId = 0;

/**
 * 发起 HTTP 请求
 * @param {Object} options
 * @param {string} options.url - 接口路径（拼接 API_BASE_URL）
 * @param {string} options.method - GET | POST | PUT | DELETE | PATCH
 * @param {Object} options.data - 请求数据
 * @param {Object} options.header - 额外请求头
 * @param {boolean} options.needAuth - 是否需要认证（默认 true）
 * @param {boolean} options.skipErrorToast - 是否跳过错误提示（默认 false）
 * @returns {Promise<Object>} { statusCode, data, headers }
 */
function request(options = {}) {
  const {
    url,
    method = 'GET',
    data = {},
    header = {},
    needAuth = true,
    skipErrorToast = false
  } = options;

  const rid = ++requestId;

  return new Promise((resolve, reject) => {
    const doRequest = (retryCount = 0) => {
      const headers = { ...header };

      // 自动携带 Token
      if (needAuth) {
        const token = storage.get(config.STORAGE_KEY_TOKEN);
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }
      }

      // 非 GET 请求设置 Content-Type
      if (method !== 'GET' && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }

      wx.request({
        url: `${config.API_BASE_URL}${url}`,
        method: method,
        data: data,
        header: headers,
        timeout: 30000,

        success: async (res) => {
          // 401 未授权 → 尝试刷新 Token
          if (res.statusCode === 401 && needAuth && retryCount === 0) {
            const refreshed = await handleTokenRefresh(rid);

            if (refreshed) {
              // 刷新成功，重试请求
              console.log(`[Request#${rid}] Token刷新成功，重试 ${method} ${url}`);
              doRequest(1);
              return;
            }
          }

          // 2xx 成功
          if (res.statusCode >= 200 && res.statusCode < 300) {
            // 自动解包后端的 ResponseModel 包裹层
            // 后端统一返回 { code: 200, message: "...", data: {...} }
            // 这里直接返回 data 字段，服务层直接用业务数据
            let responseData = res.data;
            if (responseData && typeof responseData === 'object'
                && 'code' in responseData && 'data' in responseData) {
              responseData = responseData.data;
            }
            resolve({ statusCode: res.statusCode, data: responseData, headers: res.header });
            return;
          }

          // 业务错误
          if (!skipErrorToast) {
            const msg = res.data?.detail || res.data?.message || `请求失败 (${res.statusCode})`;
            showError(msg);
          }
          reject({
            code: res.statusCode,
            message: res.data?.detail || res.data?.message || '请求失败',
            data: res.data
          });
        },

        fail: (err) => {
          if (!skipErrorToast) {
            showNetworkError(err);
          }
          reject({
            code: -1,
            message: '网络连接失败，请检查网络',
            detail: err
          });
        }
      });
    };

    doRequest();
  });
}

/**
 * 处理 Token 刷新（防并发）
 * @param {number} rid 请求ID
 * @returns {Promise<boolean>}
 */
async function handleTokenRefresh(rid) {
  if (isRefreshing) {
    // 其他请求正在刷新，排队等待
    return new Promise((resolve) => {
      refreshQueue.push(resolve);
    });
  }

  isRefreshing = true;

  try {
    const { refreshToken } = require('./auth');

    const success = await refreshToken();
    if (success) {
      // 通知所有排队请求
      refreshQueue.forEach(cb => cb(true));
      refreshQueue = [];
      return true;
    } else {
      // 刷新失败，清除 Token，跳转登录
      refreshQueue.forEach(cb => cb(false));
      refreshQueue = [];
      handleAuthExpired();
      return false;
    }
  } catch (err) {
    refreshQueue.forEach(cb => cb(false));
    refreshQueue = [];
    handleAuthExpired();
    return false;
  } finally {
    isRefreshing = false;
  }
}

/**
 * Token 失效处理
 */
function handleAuthExpired() {
  const storage = require('./storage');
  storage.remove(config.STORAGE_KEY_TOKEN);
  storage.remove(config.STORAGE_KEY_REFRESH_TOKEN);
  storage.remove(config.STORAGE_KEY_USER_INFO);
  storage.remove(config.STORAGE_KEY_TOKEN_EXPIRY);

  // 跳转到首页让用户重新登录
  wx.reLaunch({ url: '/pages/index/index' });
}

/**
 * 业务错误提示
 */
function showError(msg) {
  wx.showToast({
    title: msg || '操作失败',
    icon: 'none',
    duration: 2500
  });
}

/**
 * 网络错误提示
 */
function showNetworkError(err) {
  const msg = err.errMsg?.includes('timeout')
    ? '请求超时，请重试'
    : '网络连接失败，请检查网络';
  wx.showToast({ title: msg, icon: 'none', duration: 2500 });
}

// ===== 便捷方法 =====

const http = {
  get(url, params = {}, options = {}) {
    return request({ ...options, url, method: 'GET', data: params });
  },

  post(url, data = {}, options = {}) {
    return request({ ...options, url, method: 'POST', data, needAuth: options.needAuth !== false });
  },

  put(url, data = {}, options = {}) {
    return request({ ...options, url, method: 'PUT', data });
  },

  delete(url, data = {}, options = {}) {
    return request({ ...options, url, method: 'DELETE', data });
  },

  patch(url, data = {}, options = {}) {
    return request({ ...options, url, method: 'PATCH', data });
  },

  /**
   * 上传文件
   * @param {string} url
   * @param {string} filePath - 本地文件路径
   * @param {Object} formData - 额外表单数据
   * @param {string} fileKey - 文件字段名（默认 file）
   * @param {Function} onProgress - 上传进度回调
   * @returns {Promise<Object>}
   */
  upload(url, filePath, formData = {}, fileKey = 'file', onProgress = null) {
    return new Promise((resolve, reject) => {
      const token = storage.get(config.STORAGE_KEY_TOKEN);

      const uploadTask = wx.uploadFile({
        url: `${config.API_BASE_URL}${url}`,
        filePath: filePath,
        name: fileKey,
        formData: formData,
        header: {
          'Authorization': token ? `Bearer ${token}` : ''
        },
        timeout: 120000,

        success: (res) => {
          try {
            const rawData = JSON.parse(res.data);
            // 解包 ResponseModel
            let data = rawData;
            if (data && typeof data === 'object'
                && 'code' in data && 'data' in data) {
              data = data.data;
            }
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve({ data, statusCode: res.statusCode });
            } else {
              reject({ code: res.statusCode, message: rawData.detail || '上传失败', data: rawData });
            }
          } catch (err) {
            reject({ code: -1, message: '响应解析失败' });
          }
        },

        fail: (err) => {
          showNetworkError(err);
          reject({ code: -1, message: '上传失败', detail: err });
        }
      });

      // 监听上传进度
      if (onProgress) {
        uploadTask.onProgressUpdate((res) => {
          onProgress(res.progress);
        });
      }
    });
  }
};

module.exports = http;
