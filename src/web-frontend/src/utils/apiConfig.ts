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
  // base 为空（未配置后台地址）→ 走相对路径，由同域 Nginx/Vite 反代 /api
  return base ? `${base}${path}` : path;
}

/**
 * 获取模型/引擎资源的基础地址（运行时解析，避免模块顶层求值早于 bootstrap）。
 *
 * 与 getEngineBase 同策略：优先后台配置的 api_base_url；否则同域前缀。
 * 此处每次调用实时取，确保 Vite 开发（localhost 回退 :8000）与
 * Nginx 部署（同域走反代）两种场景都能正确加载大体积模型/引擎资源。
 */
export function getModelBase(): string {
  return getEngineBase();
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
  // ★ 回退策略（无 localStorage / 未配置后台地址时）：
  //   优先用「同域前缀」——即当前网页 origin 本身（部署后由 Nginx 反代 /api、/static-models 等）。
  //   这样手机访问 your-domain.com 时，引擎/模型资源也走 your-domain.com（反代），不会错误拼 :8000。
  //   仅当确实在本地开发、且同域 origin 是 localhost 这类开发主机时，才回退 :8000 直连。
  if (typeof window !== 'undefined') {
    const origin = window.location.origin; // 如 https://your-domain.com 或 http://192.168.1.4:5173
    // 若非 localhost / 127.0.0.1（即已部署到真实域名/IP），直接用当前 origin 走反代
    if (!/(localhost|127\.0\.0\.1)/.test(origin)) {
      return origin;
    }
    // 本地开发且未配置后台地址：回退直连 :8000（Vite proxy 也会兜底 /api，但大文件直连更快）
    const host = window.location.hostname;
    return `http://${host}:8000`;
  }
  return 'http://localhost:8000';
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
  // 信任本地已保存的配置：管理员在后台保存过即已写入 localStorage，
  // 刷新时直接复用，不再用后端返回值反向覆盖，杜绝回弹到旧地址。
  try {
    const local = localStorage.getItem(STORAGE_KEY_API_BASE);
    if (local && local.trim()) return;
  } catch {
    // ignore
  }

  try {
    const resp = await fetch(PUBLIC_ENDPOINTS_URL, { method: 'GET', cache: 'no-store' });
    if (!resp.ok) return;
    const data = await resp.json();
    const serverBase = (data?.api_base_url || '').trim();
    if (!serverBase) return; // 后端未配置 → 保持默认的同源代理

    // 探活：避免把错误的 IP 写死导致全站挂
    // 加超时：填错/不可达的 IP 不应阻塞前端启动（曾因旧 IP 192.168.1.4 致黑屏 10+ 秒）
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      const healthResp = await fetch(`${serverBase.replace(/\/api\/v1\/?$/, '')}/health`, {
        method: 'GET',
        cache: 'no-store',
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!healthResp.ok && healthResp.status >= 500) {
        logger?.warn?.(`[apiConfig] 后端探活失败 status=${healthResp.status}，回退同源`);
        return;
      }
    } catch {
      // 探活网络错误 / 超时 → 不应用，回退默认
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
