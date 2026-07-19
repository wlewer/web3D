/**
 * 统一 API 地址配置工具
 *
 * 优先级：localStorage 运行时配置 > 环境变量 > 同域代理默认值
 *
 * 安全：对 import.meta.env 做存在性检查，兼容非 Vite 构建环境
 */

// ─── 常量 ───
export const STORAGE_KEY_API_BASE = 'web3d_api_base';
const STORAGE_KEY_WS_URL = 'web3d_ws_url';

// ─── 安全获取环境变量 ───
function _getEnv(key: string, fallback = ''): string {
  try {
    // import.meta 仅在 Vite/ESM 环境中可用
    if (typeof import.meta !== 'undefined' && import.meta?.env) {
      return (import.meta.env as Record<string, string>)[key] ?? fallback;
    }
  } catch {
    // 非 ESM 环境（UMD/CommonJS 等）忽略
  }
  return fallback;
}

export function getApiBase(): string {
  // 1. 运行时覆盖（管理后台设置的端点）
  try {
    const stored = localStorage.getItem(STORAGE_KEY_API_BASE);
    if (stored) return stored;
  } catch {
    // localStorage 不可用时忽略
  }

  // 2. Vite 环境变量（安全访问）
  const envUrl = _getEnv('VITE_API_BASE_URL');
  if (envUrl) return envUrl;

  // 3. 默认：同域代理（开发时 Vite proxy）
  return '';
}

export function getWsUrl(): string {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_WS_URL);
    if (stored) return stored;
  } catch {
    // ignore
  }

  const envWs = _getEnv('VITE_WS_URL');
  if (envWs) return envWs;

  // 默认：同域 wss
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}/ws`;
}

/**
 * 构建完整 API URL
 * @example buildApiUrl('/api/v1/generation/submit') → 'http://localhost:8000/api/v1/generation/submit'
 */
export function buildApiUrl(path: string): string {
  const base = getApiBase();
  return base ? `${base}${path}` : path;
}

/**
 * 设置运行时 API 地址（管理后台端点配置调用）
 */
export function setApiBase(url: string): void {
  try {
    localStorage.setItem(STORAGE_KEY_API_BASE, url);
  } catch {
    // ignore
  }
}

export function setWsUrl(url: string): void {
  try {
    localStorage.setItem(STORAGE_KEY_WS_URL, url);
  } catch {
    // ignore
  }
}

/**
 * 获取当前应用环境
 */
export function getAppEnv(): string {
  return _getEnv('VITE_APP_ENV', 'development');
}
