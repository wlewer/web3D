/**
 * 认证模块 - 微信静默登录 + JWT Token 管理
 * 复用 FastAPI 后端 /api/v1/auth
 */
const request = require('./request');
const storage = require('./storage');
const config = require('./config');

/**
 * 微信静默登录
 * wx.login → code → 后端 /auth/wx-login → JWT
 * @returns {Promise<Object>} 用户信息
 */
async function login() {
  try {
    // Step 1: 微信登录获取 code
    const { code } = await wxLogin();

    // Step 2: 用 code 换后端 JWT（无需携带Token，此时尚未登录）
    const res = await request.post('/auth/wx-login', { code }, { needAuth: false });

    // Step 3: 存储 Token
    saveTokens(res.data.access_token, res.data.refresh_token);
    saveUserInfo(res.data.user);

    return res.data.user;
  } catch (err) {
    console.error('[Auth] 登录失败', err);
    throw err;
  }
}

/**
 * 邮箱密码登录（兼容现有web端用户）
 * @param {string} email
 * @param {string} password
 * @returns {Promise<Object>}
 */
async function loginWithEmail(email, password) {
  try {
    const res = await request.post('/auth/login', {
      username: email,
      password: password
    });

    saveTokens(res.data.access_token, res.data.refresh_token);
    saveUserInfo(res.data.user);

    return res.data.user;
  } catch (err) {
    console.error('[Auth] 邮箱登录失败', err);
    throw err;
  }
}

/**
 * 刷新 Token
 * @returns {Promise<boolean>} 是否刷新成功
 */
async function refreshToken() {
  const refresh_token = storage.get(config.STORAGE_KEY_REFRESH_TOKEN);
  if (!refresh_token) return false;

  try {
    const res = await request.post('/auth/refresh', {
      refresh_token: refresh_token
    });
    saveTokens(res.data.access_token, res.data.refresh_token);
    return true;
  } catch (err) {
    console.warn('[Auth] Token刷新失败', err);
    clearTokens();
    return false;
  }
}

/**
 * 退出登录
 */
async function logout() {
  try {
    await request.post('/auth/logout');
  } catch (err) {
    console.warn('[Auth] 登出请求失败', err);
  } finally {
    clearTokens();
    clearUserInfo();
  }
}

/**
 * 获取当前用户信息（从后端同步）
 * @returns {Promise<Object|null>}
 */
async function fetchUserInfo() {
  try {
    const res = await request.get('/auth/me');
    saveUserInfo(res.data);
    return res.data;
  } catch (err) {
    console.warn('[Auth] 获取用户信息失败', err);
    return null;
  }
}

// ===== 内部工具函数 =====

function wxLogin() {
  return new Promise((resolve, reject) => {
    wx.login({
      success: (res) => {
        if (res.code) {
          resolve({ code: res.code });
        } else {
          reject(new Error('wx.login 未返回 code'));
        }
      },
      fail: (err) => reject(err)
    });
  });
}

function saveTokens(access_token, refresh_token) {
  storage.setSecure(config.STORAGE_KEY_TOKEN, access_token);
  storage.setSecure(config.STORAGE_KEY_REFRESH_TOKEN, refresh_token);
  const expiry = Date.now() + config.ACCESS_TOKEN_EXPIRE * 1000;
  storage.set(config.STORAGE_KEY_TOKEN_EXPIRY, expiry);
}

function clearTokens() {
  storage.removeSecure(config.STORAGE_KEY_TOKEN);
  storage.removeSecure(config.STORAGE_KEY_REFRESH_TOKEN);
  storage.remove(config.STORAGE_KEY_TOKEN_EXPIRY);
}

function saveUserInfo(user) {
  storage.set(config.STORAGE_KEY_USER_INFO, user);
}

function clearUserInfo() {
  storage.remove(config.STORAGE_KEY_USER_INFO);
}

/**
 * 获取存储的 Token
 * @returns {string|null}
 */
function getToken() {
  return storage.getSecure(config.STORAGE_KEY_TOKEN);
}

/**
 * 检查 Token 是否有效
 * @returns {boolean}
 */
function isTokenValid() {
  const token = getToken();
  if (!token) return false;

  const expiry = storage.get(config.STORAGE_KEY_TOKEN_EXPIRY);
  if (!expiry) return true; // 无法判断则假设有效

  return Date.now() < expiry - 5 * 60 * 1000; // 提前5分钟过期
}

module.exports = {
  login,
  loginWithEmail,
  refreshToken,
  logout,
  fetchUserInfo,
  getToken,
  isTokenValid
};
