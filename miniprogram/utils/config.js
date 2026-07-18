/**
 * 全局配置
 * 支持运行时通过 storage 修改 API 地址
 */
const storage = require('./storage');
const { COLORS } = require('./color-map');

// 可运行时覆盖的 API 地址 key
const STORAGE_KEY_API_URL = 'web3d_api_url';

// 自动检测：模拟器用 localhost，真机用局域网IP
function getDefaultApiBase() {
  try {
    const sys = wx.getSystemInfoSync();
    // 开发者工具模拟器
    if (sys.platform === 'devtools') {
      return 'http://localhost:8000/api/v1';
    }
    // 真机（iOS/Android）用电脑的局域网IP
    // 从微信开发者工具「真机调试」面板获取正确IP
    return 'http://10.18.16.32:8000/api/v1';
  } catch (e) {
    return 'http://localhost:8000/api/v1';
  }
}

const DEFAULT_API_BASE = getDefaultApiBase();

/**
 * 获取当前 API 基地址
 * 优先级：用户手动设置的 storage > 自动检测的默认地址
 * 但 storage 中若存了 localhost 则用 default（避免真机误用）
 */
function getApiBase() {
  const saved = storage.get(STORAGE_KEY_API_URL);
  // 如果用户手动存了有效IP，用它
  if (saved && !saved.includes('localhost') && !saved.includes('127.0.0.1')) {
    return saved;
  }
  // 否则用自动检测的地址
  return DEFAULT_API_BASE;
}

/**
 * 设置 API 基地址（真机调试时修改）
 */
function setApiBase(url) {
  storage.set(STORAGE_KEY_API_URL, url);
}

/**
 * 重置为默认地址
 */
function resetApiBase() {
  storage.remove(STORAGE_KEY_API_URL);
}

// 环境检测：devtools = 开发，其他 = 生产
const isDev = (() => {
  try { return wx.getSystemInfoSync().platform === 'devtools'; } catch(e) { return false; }
})();

module.exports = {
  isDev,
  get API_BASE_URL() {
    return getApiBase();
  },
  STORAGE_KEY_API_URL,
  DEFAULT_API_BASE,
  getApiBase,
  setApiBase,
  resetApiBase,

  // Token 存储 Key
  STORAGE_KEY_TOKEN: 'web3d_access_token',
  STORAGE_KEY_REFRESH_TOKEN: 'web3d_refresh_token',
  STORAGE_KEY_USER_INFO: 'web3d_user_info',
  STORAGE_KEY_TOKEN_EXPIRY: 'web3d_token_expiry',

  // Token 过期时间（秒），与后端一致
  ACCESS_TOKEN_EXPIRE: 60 * 60,
  REFRESH_TOKEN_EXPIRE: 7 * 24 * 60 * 60,

  // 上传配置
  UPLOAD_MAX_SIZE: 50 * 1024 * 1024,
  UPLOAD_ALLOWED_TYPES: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4'],

  // AI 引擎列表
  AI_ENGINES: [
    { id: 'hunyuan3d',   name: '腾讯混元3D',     description: '云端AI生成，支持图生3D',          modes: ['standard', 'fast'],    modesLabel: { standard: '标准版', fast: '极速版' }, inputTypes: ['image'] },
    { id: 'triposr',     name: 'TripoSR',         description: '单图快速生成3D模型',              modes: ['standard'],            modesLabel: { standard: '标准' },                  inputTypes: ['image'] },
    { id: 'sf3d',        name: 'SF3D',            description: '高质量3D模型生成',                modes: ['standard'],            modesLabel: { standard: '标准' },                  inputTypes: ['image'] },
    { id: 'instantmesh', name: 'InstantMesh',     description: '即时网格生成',                    modes: ['standard'],            modesLabel: { standard: '标准' },                  inputTypes: ['image'] }
  ],

  // 模型格式标签
  MODEL_FORMATS: {
    glb:  { label: 'GLB', color: COLORS.format.glb },
    gltf: { label: 'glTF', color: COLORS.format.gltf },
    spz:  { label: 'SPZ', color: COLORS.format.spz },
    stl:  { label: 'STL', color: COLORS.format.stl },
    ply:  { label: 'PLY', color: COLORS.format.ply },
    obj:  { label: 'OBJ', color: COLORS.format.obj }
  },

  // 模型分类中文映射
  CATEGORY_MAP: {
    character: '角色',     scene: '场景',         prop: '道具',
    vehicle: '载具',       box: '盒子',          animation: '动画',
    nature: '自然',        animal: '动物',        architecture: '建筑',
    food: '食物',          industry: '工业',      art: '艺术',
    other: '其他'
  }
};
