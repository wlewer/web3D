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
 * 引擎/模型文件基础地址：直连后端，绕过 Vite 开发代理。
 *
 * 关键性能问题：模型 .webp（单个 20~25MB）若经 Vite 代理（:5173 → :8000）传输，
 * 因 http-proxy 对大二进制开销极大，单文件需 1.4s；直连后端仅 0.13s（快 11 倍）。
 * 故模型/引擎资源必须直连后端端口，不走代理。
 *
 * 解析优先级：
 *   1. getApiBase() 含 host（如 http://localhost:8000/api/v1）→ 去掉 /api/v1 得 http://localhost:8000
 *   2. getApiBase() 为绝对地址 → 直接使用
 *   3. 兜底：http://<当前hostname>:8000（后端 main.py 默认端口）
 */
export function getEngineBase(): string {
  const base = getApiBase();
  if (base) {
    const stripped = base.replace(/\/api\/v1\/?$/, '');
    if (stripped && stripped !== base) return stripped;
    if (/^https?:\/\//.test(base)) return base;
  }
  const host = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
  return `http://${host}:8000`;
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

// ─── 后端公开只读端点（前端 bootstrap 动态发现后端地址）───
const PUBLIC_ENDPOINTS_URL = '/api/v1/settings/service-endpoints/public';

/**
 * 启动时从后端拉取 api_base_url 并动态应用。
 *
 * 设计：
 *   1. 先请求同域公开端点（未登录亦可，走 Nginx 同源反代）
 *   2. 若后端返回了 api_base_url，先用 /health 探活；通过才 setApiBase（写 localStorage）
 *   3. 探活失败 / 网络错误 / 返回空 → 不写，回退到 getApiBase 默认（同域代理）
 *
 * 安全阀：绝不会因为配置错误导致前端全站白屏或模型路径错乱。
 * 仅追加写入逻辑，不修改 getApiBase / getEngineBase / axios 三处核心解析。
 */
export async function applyServerEndpoint(): Promise<void> {
  try {
    const resp = await fetch(PUBLIC_ENDPOINTS_URL, { method: 'GET', cache: 'no-store' });
    if (!resp.ok) return;
    const data = await resp.json();
    const serverBase = (data?.api_base_url || '').trim();
    if (!serverBase) return; // 后端未配置 → 保持默认的同源代理

    // 探活：避免把错误的 IP 写死导致全站挂
    try {
      const healthResp = await fetch(`${serverBase.replace(/\/api\/v1\/?$/, '')}/health`, {
        method: 'GET',
        cache: 'no-store',
      });
      if (!healthResp.ok && healthResp.status >= 500) {
        logger?.warn?.(`[apiConfig] 后端探活失败 status=${healthResp.status}，回退同源`);
        return;
      }
    } catch {
      // 探活网络错误 → 不应用，回退默认
      return;
    }

    setApiBase(serverBase);
  } catch {
    // 任何异常都不影响启动，使用默认同域
  }
}

// 轻量日志（避免引入额外依赖，兼容无 console 环境）
const logger = typeof console !== 'undefined' ? console : undefined;

/**
 * 获取当前应用环境
 */
export function getAppEnv(): string {
  return _getEnv('VITE_APP_ENV', 'development');
}
