/**
 * 本地存储封装
 * 提供统一的读写接口，处理 JSON 序列化
 */

/**
 * 获取存储值
 * @param {string} key
 * @param {*} defaultValue
 * @returns {*}
 */
function get(key, defaultValue = null) {
  try {
    const value = wx.getStorageSync(key);
    if (value === '' || value === undefined) {
      return defaultValue;
    }
    // 尝试解析 JSON
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  } catch (err) {
    console.warn(`[Storage] 读取失败: ${key}`, err);
    return defaultValue;
  }
}

/**
 * 设置存储值
 * @param {string} key
 * @param {*} value
 */
function set(key, value) {
  try {
    const str = typeof value === 'string' ? value : JSON.stringify(value);
    wx.setStorageSync(key, str);
  } catch (err) {
    console.warn(`[Storage] 写入失败: ${key}`, err);
  }
}

/**
 * 删除存储值
 * @param {string} key
 */
function remove(key) {
  try {
    wx.removeStorageSync(key);
  } catch (err) {
    console.warn(`[Storage] 删除失败: ${key}`, err);
  }
}

/**
 * 清除所有存储
 */
function clear() {
  try {
    wx.clearStorageSync();
  } catch (err) {
    console.warn('[Storage] 清空失败', err);
  }
}

/**
 * 本地存储封装
 * 提供统一的读写接口，处理 JSON 序列化
 * sensitive 方法提供 XOR 混淆，用于 token 等敏感数据
 */

/**
 * 生成设备绑定密钥（XOR 混淆用，非加密强度）
 */
function _obfuscateKey() {
  try {
    const sys = wx.getSystemInfoSync();
    return (sys.brand + sys.model + 'web3d_salt').slice(0, 32);
  } catch(e) { return 'web3d_default_obfuscate_key'; }
}

function _xor(str, key) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    out += String.fromCharCode(str.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  }
  return out;
}

/**
 * 安全写入（XOR 混淆），用于 token 等敏感数据
 */
function setSecure(key, value) {
  try {
    const plain = typeof value === 'string' ? value : JSON.stringify(value);
    const obfuscated = _xor(plain, _obfuscateKey());
    wx.setStorageSync('_sec_' + key, obfuscated);
  } catch (err) {
    console.warn(`[Storage] 安全写入失败: ${key}`, err);
  }
}

/**
 * 安全读取（XOR 反混淆）
 */
function getSecure(key, defaultValue = null) {
  try {
    const raw = wx.getStorageSync('_sec_' + key);
    if (!raw) return defaultValue;
    const plain = _xor(raw, _obfuscateKey());
    try { return JSON.parse(plain); } catch { return plain; }
  } catch (err) {
    console.warn(`[Storage] 安全读取失败: ${key}`, err);
    return defaultValue;
  }
}

/**
 * 安全删除
 */
function removeSecure(key) {
  try {
    wx.removeStorageSync('_sec_' + key);
  } catch (err) {
    console.warn(`[Storage] 安全删除失败: ${key}`, err);
  }
}

module.exports = { get, set, remove, clear, setSecure, getSecure, removeSecure };
