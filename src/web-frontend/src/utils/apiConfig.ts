/**
 * 统一 API 地址配置工具
 * 
 * 优先级：localStorage 运行时配置 > 环境变量 > 同域代理默认值
 */
export function getApiBase(): string {
  // 1. 运行时覆盖（管理后台设置的端点）
  try {
    const stored = localStorage.getItem('web3d_api_base');
    if (stored) return stored;
  } catch {
    // localStorage 不可用时忽略
  }

  // 2. Vite 环境变量
  if (import.meta.env.VITE_API_BASE_URL) {
    return import.meta.env.VITE_API_BASE_URL as string;
  }

  // 3. 默认：同域代理（开发时 Vite proxy）
  return '';
}

export function getWsUrl(): string {
  try {
    const stored = localStorage.getItem('web3d_ws_url');
    if (stored) return stored;
  } catch {
    // ignore
  }

  if (import.meta.env.VITE_WS_URL) {
    return import.meta.env.VITE_WS_URL as string;
  }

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
    localStorage.setItem('web3d_api_base', url);
  } catch {
    // ignore
  }
}

export function setWsUrl(url: string): void {
  try {
    localStorage.setItem('web3d_ws_url', url);
  } catch {
    // ignore
  }
}

/**
 * 获取当前应用环境
 */
export function getAppEnv(): string {
  return (import.meta.env.VITE_APP_ENV as string) || 'development';
}
