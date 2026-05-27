// api/request.js - 统一请求封装
const BASE_URL = 'http://localhost:8000'; // 后端地址，生产环境改为实际域名

// 获取 token（如果有登录功能）
function getToken() {
  return uni.getStorageSync('access_token') || '';
}

// 统一请求方法
export function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    uni.request({
      url: `${BASE_URL}${url}`,
      method: options.method || 'GET',
      data: options.data || {},
      header: {
        'Content-Type': 'application/json',
        ...(getToken() ? { 'Authorization': `Bearer ${getToken()}` } : {}),
        ...options.header,
      },
      success: (res) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data);
        } else {
          reject({ status: res.statusCode, data: res.data });
        }
      },
      fail: (err) => {
        reject(err);
      },
    });
  });
}

// 快捷方法
export function get(url, params = {}) {
  const query = Object.keys(params)
    .filter(k => params[k] !== undefined && params[k] !== '')
    .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join('&');
  const fullUrl = query ? `${url}?${query}` : url;
  return request(fullUrl, { method: 'GET' });
}

export function post(url, data = {}) {
  return request(url, { method: 'POST', data });
}

export function put(url, data = {}) {
  return request(url, { method: 'PUT', data });
}

export function del(url) {
  return request(url, { method: 'DELETE' });
}
