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
/** ★ 分享链接基础地址（二维码/嵌入代码用，手机扫码可访问的域名或IP:端口） */
export const STORAGE_KEY_SHARE_BASE = 'web3d_share_base';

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

/** 后端端口（可经 VITE_API_PORT 覆盖，默认 8000），仅本地开发兜底直连用 */
function _getApiPort(): string {
  return _getEnv('VITE_API_PORT', '8000') || '8000';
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
    // 本地开发且未配置后台地址：回退直连 :<port>（Vite proxy 也会兜底 /api，但大文件直连更快）
    const host = window.location.hostname;
    return `http://${host}:${_getApiPort()}`;
  }
  return `http://localhost:${_getApiPort()}`;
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
 * 获取分享链接基础地址（二维码/嵌入代码用）。
 *
 * 优先级：localStorage（后台设置） > VITE_SHARE_BASE_URL 环境变量 > window.location.origin
 *
 * 开发环境若未配置，fallback 到 localhost:5173 导致手机扫码无法访问；
 * 生产环境部署后应在后台「部署访问地址」中配置实际域名/IP:端口。
 */
export function getShareBase(): string {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_SHARE_BASE);
    if (stored) return stored.trim();
  } catch { /* ignore */ }

  // 环境变量
  const envVal = _getEnv('VITE_SHARE_BASE_URL');
  if (envVal) return envVal.trim();

  // 兜底：当前 origin
  if (typeof window !== 'undefined') return window.location.origin;
  return '';
}

/**
 * 设置分享链接基础地址（管理后台保存时调用）
 * 同时派发自定义事件，通知所有已打开的 ShareModal 等组件实时更新
 */
export function setShareBase(url: string): void {
  try {
    if (url.trim()) {
      localStorage.setItem(STORAGE_KEY_SHARE_BASE, url.trim());
    } else {
      localStorage.removeItem(STORAGE_KEY_SHARE_BASE);
    }
  } catch { /* ignore */ }
  // ★ 派发事件，让已打开的 ShareModal / 引用该地址的组件实时刷新
  try {
    window.dispatchEvent(new CustomEvent('sharebase-changed', { detail: url.trim() }));
  } catch { /* ignore */ }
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
  // 后端返回值是权威来源：每次启动都以它为准，避免 localStorage 残留旧 IP 污染。
  // - 后端返回空 → 清空 localStorage，回退同源代理（Vite proxy / Nginx 反代）
  // - 后端返回非空 → 探活通过才写，否则清空回退同源
  try {
    const resp = await fetch(PUBLIC_ENDPOINTS_URL, { method: 'GET', cache: 'no-store' });
    if (!resp.ok) {
      // 端点不可达：保留本地值（可能是离线开发），但不主动污染
      return;
    }
    const data = await resp.json();
    const serverBase = (data?.api_base_url || '').trim();

    // ★ 同时应用分享链接基础地址（二维码/嵌入代码用）
    //   注意：share_base_url 在开发环境允许填 IP（手机扫码场景），
    //   所以不像 api_base_url 那样做环境感知过滤。
    const serverShareBase = (data?.share_base_url || '').trim();
    if (serverShareBase) {
      setShareBase(serverShareBase);
      logger?.info?.(`[apiConfig] 已应用后端配置的 share_base_url: ${serverShareBase}`);
    }
    // 后端返回空时不主动清除——保留 localStorage 中可能存在的本地配置
    // （避免开发环境保存后被启动探活清掉）

    // 后端未配置 → 强制回退同源，并清除任何历史脏值
    if (!serverBase) {
      try {
        const local = localStorage.getItem(STORAGE_KEY_API_BASE);
        if (local && local.trim()) {
          localStorage.removeItem(STORAGE_KEY_API_BASE);
          logger?.info?.('[apiConfig] 后端未配置 api_base_url，已清除本地残留地址，回退同源');
        }
      } catch { /* ignore */ }
      return;
    }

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
        // 探活失败 → 清除可能污染的本地值，回退同源
        try { localStorage.removeItem(STORAGE_KEY_API_BASE); } catch { /* ignore */ }
        return;
      }
    } catch {
      // 探活网络错误 / 超时 → 不应用，清除本地残留，回退默认
      try { localStorage.removeItem(STORAGE_KEY_API_BASE); } catch { /* ignore */ }
      return;
    }

    // 探活通过后、写入前：★ 环境感知保护
    // localhost 开发环境不接受 IP/局域网地址（即使探活通过也不写），
    // 避免同一台机器开发时 192.168.x.x 探活偶然通过 → 写入 localStorage → 换网络后全站挂
    if (isLocalDevEnv() && isHardcodedIpHost(serverBase)) {
      logger?.warn?.(`[apiConfig] 本地开发环境忽略后端硬编码 IP 地址: ${serverBase}，回退同源 proxy`);
      try { localStorage.removeItem(STORAGE_KEY_API_BASE); } catch { /* ignore */ }
      return;
    }

    setApiBase(serverBase);
    logger?.info?.(`[apiConfig] 已应用后端配置的 api_base_url: ${serverBase}`);
  } catch {
    // 任何异常都不影响启动，使用默认同域
  }
}

// 轻量日志（避免引入额外依赖，兼容无 console 环境）
const logger = typeof console !== 'undefined' ? console : undefined;

/** 检测是否为「硬编码 IP / 局域网地址」 */
function isHardcodedIpHost(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const hostname = new URL(trimmed).hostname;
    return /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[\da-fA-F:]+:[\da-fA-F:]+)/.test(hostname);
  } catch {
    return true;
  }
}

/** 检测当前是否在本地开发环境 */
function isLocalDevEnv(): boolean {
  if (typeof window === 'undefined') return false;
  const origin = window.location.origin || '';
  return /(localhost|127\.0\.0\.1|::1)(:\d+)?$/.test(origin);
}

/**
 * 获取当前应用环境
 */
export function getAppEnv(): string {
  return _getEnv('VITE_APP_ENV', 'development');
}
