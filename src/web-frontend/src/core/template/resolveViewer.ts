/**
 * resolveViewer — 统一版本解析层（OK 渲染引擎插件化方案 §3.9.4 / §3.12.1）
 *
 * 职责：所有官网页面（Gallery / Showcase / StreamModelCard / LegacyPage 桥接）统一从
 * 本方法取 viewer 路径，杜绝各页面各自硬编码 viewer 路径导致的"官网渲染不一致"。
 *
 * 优先级链（严格一致）：
 *   ?engine= URL 强制  >  菜单 config.render_engine  >  后台全局 stable 策略  >  内置兜底
 *
 * 稳定性原则：只暴露 status='stable' 版本的 viewer_path（§3.9.5）。
 * 兼容性：旧菜单无 config.render_engine → 走全局 stable；指定 engine_key 非法 → 忽略菜单层回退全局。
 *
 * 路径规范：一律返回相对路径（/app/...），由 Vite proxy / Nginx 反代，禁止拼绝对路径
 * （Docker/WSL2 下 localhost 可能解析到虚拟网卡 IP 超时，今日 Showcase 已踩坑）。
 */

import { getEngineBase } from '../../utils/apiConfig';

/** 后端 render_engines 表记录的精简视图（对齐 RenderEngineSchema） */
export interface RenderEngineRecord {
  engine_key: string;
  version: string;
  status: 'stable' | 'beta' | 'disabled' | string;
  priority: number;
  viewer_path: string;
  engine_kind: 'iframe' | 'spark' | 'threepipe' | string;
  entry_params?: Record<string, unknown> | null;
}

export interface ViewerResolution {
  /** 引擎类型（iframe/spark/threepipe...） */
  engineType: string;
  /** 最终使用的 viewer 相对路径 */
  viewerPath: string;
  /** 解析出的版本号（可能来自菜单/全局 stable） */
  version: string;
  /** 是否来自后台配置（false = 内置兜底） */
  fromBackend: boolean;
}

export interface ResolveViewerOptions {
  /** 模型格式（用于内置兜底选择） */
  format?: string;
  fileSize?: number;
  deviceTier?: 'high' | 'medium' | 'low';
  /** 来自 nav_menus.config.render_engine 的菜单级选配 */
  menuEngine?: { engine_key: string; version?: string; viewer_path?: string } | null;
  /** URL ?engine= 强制覆盖（最高优先级） */
  urlEngineKey?: string | null;
}

// 内置兜底路径（与后端初始 seed 的 iframe@supersplat-viewer26 一致；相对路径，走 proxy）
const FALLBACK_VIEWER_PATH = `${getEngineBase()}/app/supersplat-viewer26/index.html`;

// 引擎类型 -> 内置兜底默认路径（离线/未配置时使用）
const BUILTIN_FALLBACK: Record<string, string> = {
  iframe: FALLBACK_VIEWER_PATH,
  spark: FALLBACK_VIEWER_PATH,
  threepipe: FALLBACK_VIEWER_PATH,
  playcanvas: FALLBACK_VIEWER_PATH,
  cesium: FALLBACK_VIEWER_PATH,
  osm: FALLBACK_VIEWER_PATH,
};

/** 全局缓存后端引擎列表，避免每次渲染都请求 */
let cachedEngines: RenderEngineRecord[] | null = null;
let cacheTime = 0;
const CACHE_TTL = 30_000; // 30s

async function loadEngines(force = false): Promise<RenderEngineRecord[]> {
  const now = Date.now();
  if (!force && cachedEngines && now - cacheTime < CACHE_TTL) {
    return cachedEngines;
  }
  try {
    const resp = await fetch('/api/v1/render-engines');
    if (!resp.ok) throw new Error(`render-engines ${resp.status}`);
    const json = await resp.json();
    const list: RenderEngineRecord[] = (json.data || json) as RenderEngineRecord[];
    cachedEngines = list;
    cacheTime = now;
    return list;
  } catch (e) {
    console.warn('[resolveViewer] 拉取后端引擎列表失败，使用内置兜底:', e);
    return [];
  }
}

/** 取某 engine_key 的 stable 且 priority 最高版本 */
function pickStable(engines: RenderEngineRecord[], engineKey: string): RenderEngineRecord | null {
  const candidates = engines
    .filter((e) => e.engine_key === engineKey && e.status === 'stable' && e.viewer_path)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  return candidates[0] ?? null;
}

/** 取全局 stable 且 priority 最高的引擎（策略表空时的兜底来源） */
function pickGlobalStable(engines: RenderEngineRecord[]): RenderEngineRecord | null {
  const candidates = engines
    .filter((e) => e.status === 'stable' && e.viewer_path)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  return candidates[0] ?? null;
}

/**
 * 统一解析 viewer 路径（唯一取路径入口）
 */
export async function resolveViewer(opts: ResolveViewerOptions): Promise<ViewerResolution> {
  const { menuEngine, urlEngineKey, format } = opts;

  // 1. URL ?engine= 强制（最高优先级）
  if (urlEngineKey) {
    const engines = await loadEngines();
    const hit = pickStable(engines, urlEngineKey);
    if (hit) {
      return { engineType: hit.engine_kind || urlEngineKey, viewerPath: hit.viewer_path, version: hit.version, fromBackend: true };
    }
    // 强制但后端无 stable → 退回到该 engine 的内置兜底路径
    const builtin = BUILTIN_FALLBACK[urlEngineKey] || FALLBACK_VIEWER_PATH;
    return { engineType: urlEngineKey, viewerPath: builtin, version: 'builtin', fromBackend: false };
  }

  // 2. 菜单 config.render_engine 指定（含显式 viewer_path 直接采用）
  if (menuEngine?.engine_key) {
    // 显式路径优先（仍要求相对路径）
    if (menuEngine.viewer_path) {
      return { engineType: menuEngine.engine_key, viewerPath: menuEngine.viewer_path, version: menuEngine.version || 'explicit', fromBackend: false };
    }
    const engines = await loadEngines();
    // 2a. 指定了具体 version
    if (menuEngine.version) {
      const exact = engines.find(
        (e) => e.engine_key === menuEngine.engine_key && e.version === menuEngine.version
      );
      // 版本存在且 stable → 采用；否则回退该 engine_key 的 stable 最高 priority（§3.12.6）
      if (exact && exact.status === 'stable' && exact.viewer_path) {
        return { engineType: exact.engine_kind || menuEngine.engine_key, viewerPath: exact.viewer_path, version: exact.version, fromBackend: true };
      }
      const stable = pickStable(engines, menuEngine.engine_key);
      if (stable) {
        return { engineType: stable.engine_kind || menuEngine.engine_key, viewerPath: stable.viewer_path, version: stable.version, fromBackend: true };
      }
    } else {
      // 2b. 仅指定 engine_key，未指定 version → 用该 engine_key 的 stable 最高 priority
      const stable = pickStable(engines, menuEngine.engine_key);
      if (stable) {
        return { engineType: stable.engine_kind || menuEngine.engine_key, viewerPath: stable.viewer_path, version: stable.version, fromBackend: true };
      }
    }
    // engine_key 非法/无 stable → 忽略菜单层，继续走全局 stable
  }

  // 3. 后台全局 stable 策略（render_strategy 空时也走这里）
  const engines = await loadEngines();
  const global = pickGlobalStable(engines);
  if (global) {
    return { engineType: global.engine_kind || global.engine_key, viewerPath: global.viewer_path, version: global.version, fromBackend: true };
  }

  // 4. 内置兜底（离线 / 后端无数据）
  const builtinKey = (format === 'stream' ? 'iframe' : 'iframe');
  const builtin = BUILTIN_FALLBACK[builtinKey] || FALLBACK_VIEWER_PATH;
  return { engineType: builtinKey, viewerPath: builtin, version: 'builtin', fromBackend: false };
}

/** 同步读取菜单引擎配置（无网络请求，供组件快速初始化） */
export function readMenuEngine(config: Record<string, unknown> | null | undefined): { engine_key: string; version?: string; viewer_path?: string } | null {
  const re = (config as any)?.render_engine;
  if (re && typeof re.engine_key === 'string') {
    return {
      engine_key: re.engine_key,
      version: typeof re.version === 'string' ? re.version : undefined,
      viewer_path: typeof re.viewer_path === 'string' ? re.viewer_path : undefined,
    };
  }
  return null;
}

/** 主动失效缓存（后台版本切换后调用，使下次 resolveViewer 立即拉新） */
export function invalidateEngineCache(): void {
  cachedEngines = null;
  cacheTime = 0;
}
