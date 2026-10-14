/**
 * 全局配置
 * 支持运行时通过 storage 修改 API 地址
 */
const storage = require('./storage');
const { COLORS } = require('./color-map');

// 可运行时覆盖的 API 地址 key
const STORAGE_KEY_API_URL = 'web3d_api_url';

// ★ 发布前必须替换的真实生产域名（https + 已备案 + 已在小程序后台登记为「业务域名」）
//   未替换时 isProdPlaceholder() 会返回 true，「连接」面板会显式告警。
const PROD_API_BASE = 'https://REPLACE-ME.example.com/api/v1';

// 真机调试默认：电脑在局域网里的 IP（不同网络环境会变，所以面板里可改）
// ⚠ 这里只是"上一次开发时的值"，不是契约；真机跑不通时请在【我的 → 服务器连接】里改。
const LAN_API_BASE = 'http://10.18.16.32:8000/api/v1';

const DEVTOOLS_API_BASE = 'http://localhost:8000/api/v1';

/** 小程序运行版本：develop（开发版/开发者工具）| trial（体验版）| release（正式版） */
function envVersion() {
  try {
    const info = wx.getAccountInfoSync();
    return (info && info.miniProgram && info.miniProgram.envVersion) || 'release';
  } catch (e) {
    return 'release';
  }
}

function isDevtools() {
  try { return wx.getSystemInfoSync().platform === 'devtools'; } catch (e) { return false; }
}

/** 生产地址是否仍是占位符（未配置就发版 ⇒ 一定连不上） */
function isProdPlaceholder() {
  return PROD_API_BASE.indexOf('REPLACE-ME') >= 0;
}

// 自动检测：开发版用 localhost/局域网，正式版用 https 生产域名
function getDefaultApiBase() {
  const v = envVersion();
  if (v === 'release' || v === 'trial') return PROD_API_BASE;
  return isDevtools() ? DEVTOOLS_API_BASE : LAN_API_BASE;
}

const DEFAULT_API_BASE = getDefaultApiBase();

/**
 * 获取当前 API 基地址
 * 优先级：用户手动设置的 storage > 按环境自动检测的默认地址
 *
 * ⚠ 2026-10-11 修正：原来"storage 里只要含 localhost 就丢弃"，导致
 *   **开发者工具里用户手动填的 localhost 也被吞掉**（真机调试想改回 localhost 不可能）。
 *   正确口径：localhost/127.0.0.1 只在【非 devtools】环境下才有害（真机访问不到电脑），
 *   在 devtools 下它恰恰是唯一正确值。
 */
function getApiBase() {
  const saved = storage.get(STORAGE_KEY_API_URL);
  if (saved) {
    const isLoopback = saved.includes('localhost') || saved.includes('127.0.0.1');
    // 真机上 loopback 永远连不通 ⇒ 忽略；devtools 下允许
    if (!isLoopback || isDevtools()) return saved;
  }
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

/** 规范化用户输入的地址：去尾部斜杠、补协议、拒绝空值 */
function normalizeApiBase(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  s = s.replace(/\/+$/, '');
  // 允许填 host 或 host/api/v1，统一成 host/api/v1
  if (!/\/api\/v1$/i.test(s)) s = s + '/api/v1';
  return s;
}

module.exports = {
  isDev,
  get API_BASE_URL() {
    return getApiBase();
  },
  STORAGE_KEY_API_URL,
  DEFAULT_API_BASE,
  DEVTOOLS_API_BASE,
  LAN_API_BASE,
  PROD_API_BASE,
  envVersion,
  isDevtools,
  isProdPlaceholder,
  normalizeApiBase,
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
