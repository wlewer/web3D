/**
 * 统一颜色映射
 * 所有 JS 文件中的颜色应引用此模块，确保与 theme.js CSS 变量一致
 *
 * 使用说明：
 *   const COLORS = require('../../utils/color-map');
 *   const tagColor = COLORS.success;  // '#00b894'
 */
const COLORS = {
  // === 语义色（与 theme.js 完全一致） ===
  primary: '#6c5ce7',
  primaryLight: '#a29bfe',
  primaryDark: '#4834d4',
  accent: '#00cec9',
  accentLight: '#81ecec',
  success: '#00b894',
  warning: '#fdcb6e',
  error: '#e17055',
  info: '#74b9ff',

  // === 文本色 ===
  textPrimary: '#ede7f6',
  textSecondary: '#b2b2cc',
  textMuted: '#6a6a8a',

  // === 格式徽章色 ===
  format: {
    // GLB / glTF → 绿色系
    glb: '#00b894',
    gltf: '#00cec9',
    // SPZ → 紫色系（主色）
    spz: '#6c5ce7',
    // STL → 红橙系（错误色）
    stl: '#e17055',
    // PLY → 黄色系（警告色）
    ply: '#fdcb6e',
    // OBJ / FBX → 蓝色系（信息色）
    obj: '#74b9ff',
    fbx: '#74b9ff',
    // SPLAT → 紫色系
    splat: '#6c5ce7',
  },

  // === 任务状态色 ===
  status: {
    pending: '#fdcb6e',
    queued: '#fdcb6e',
    processing: '#74b9ff',
    completed: '#00b894',
    done: '#00b894',
    success: '#00b894',
    failed: '#e17055',
    error: '#e17055',
    partial: '#fdcb6e',
  },

  // === 默认回退色 ===
  fallback: '#6a6a8a',
};

/**
 * 获取格式颜色
 * @param {string} fmt - 格式名 (glb/gltf/spz/stl/ply/obj/fbx/splat)
 * @returns {{ label: string, color: string }}
 */
function getFormatColor(fmt) {
  const name = (fmt || '').toLowerCase();
  return COLORS.format[name] || COLORS.fallback;
}

/**
 * 获取状态颜色
 * @param {string} status - 状态名
 * @returns {string} 颜色 hex
 */
function getStatusColor(status) {
  return COLORS.status[status] || COLORS.fallback;
}

module.exports = {
  COLORS,
  getFormatColor,
  getStatusColor,
};
