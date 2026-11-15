/**
 * errorReporter —— 前端运行时异常采集（总控台"全局感知"入口）
 * ------------------------------------------------------------------
 * 为什么需要：巡检是周期体检，抓不到用户当场遇到的运行时异常（白屏、组件炸、未捕获 Promise）。
 * 这里把 error / unhandledrejection 统一归并后打到 `POST /api/v1/system/errors/report`，
 * 后端按指纹聚合、脱敏入库，再由 `error.recent` 工具喂给智能体。
 *
 * 纪律（与后端一致）：
 *  · 绝不阻塞、绝不抛错：采集失败一律吞掉（控制台 warn 一次）；
 *  · 本地先去重：同指纹 60s 内只报一次，避免错误风暴把网络/后端打满；
 *  · 只报摘要：message/stack 截断，不报 DOM、不报请求体；
 *  · 页面卸载用 sendBeacon 兜底，不丢最后一批。
 */

const ENDPOINT = '/api/v1/system/errors/report';
const MAX_STACK = 1200;
const MAX_MESSAGE = 500;
const DEDUPE_MS = 60_000;
const FLUSH_MS = 3_000;
const FLUSH_SIZE = 10;
const MAX_QUEUE = 50;

export type ErrKind = 'error' | 'unhandledrejection' | 'resource' | 'api' | 'perf';

interface ErrPayload {
  kind: ErrKind;
  message: string;
  stack?: string;
  route?: string;
  component?: string;
  /** 仅本地用于去重，不上报 */
  ts?: number;
}

let installed = false;
let queue: ErrPayload[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let warned = false;
const seen = new Map<string, number>();

function route(): string {
  try {
    return `${window.location.pathname}${window.location.hash ? '#/' : ''}`.slice(0, 300);
  } catch {
    return '';
  }
}

function clip(s: unknown, n: number): string {
  const v = typeof s === 'string' ? s : s == null ? '' : String(s);
  return v.length > n ? `${v.slice(0, n)}…` : v;
}

function keyOf(p: ErrPayload): string {
  return `${p.kind}|${clip(p.message, 180)}|${p.route || ''}`;
}

/**
 * 开发期 HMR 噪声：改文件时热更会替换组件模块，React 可能报
 * "Rendered more hooks than during the previous render"（hooks 数量变了）。
 * 这是开发热更的必然产物、生产不存在，也不可行动——只在 DEV 忽略，生产照常采集。
 */
const DEV_HMR_NOISE = /Rendered more hooks than during the previous render|Should have a queue/i;

/**
 * 第三方库的"弃用提示"不是故障：antd 5 在 React StrictMode 下会打
 * `findDOMNode is deprecated…`、`[antd: Modal] destroyOnClose is deprecated…` 等 warning。
 * 它们不代表页面出错、也不可行动（等 antd 升级），**不能进运行时异常台账**，
 * 否则告警面板被噪声淹没（用户实测：控制台全是这些，反而看不到真正错误）。
 */
const LIB_DEPRECATION_NOISE = /is deprecated(\.|\s|$)|\[antd: [^\]]+\]/i;


/**
 * 请求被"主动取消"不是故障：路由切换/组件卸载/重复请求会 abort 掉在途请求，
 * axios 会抛 `ERR_CANCELED` / CanceledError。这类绝不能再按"网络错误(high)"上报，
 * 否则用户正常切页就会刷异常（实测：一次 E2E 产生了 3 条假 api 异常）。
 */
export function isCanceledError(e: any): boolean {
  try {
    const code = e?.code || e?.cause?.code;
    const name = e?.name || e?.cause?.name;
    const msg = String(e?.message || '');
    return code === 'ERR_CANCELED' || name === 'CanceledError' || name === 'AbortError'
      || /aborted|canceled|cancelled/i.test(msg);
  } catch {
    return false;
  }
}

/** 手动上报（axios 5xx、ErrorBoundary 等也可调用） */
export function reportError(kind: ErrKind, err: unknown, extra?: { component?: string }): void {
  try {
    const msg =
      typeof err === 'string'
        ? err
        : (err as any)?.message || (err as any)?.reason?.message || String(err ?? '未知错误');
    const stack = (err as any)?.stack || (err as any)?.reason?.stack || '';
    if (import.meta.env?.DEV && (DEV_HMR_NOISE.test(msg) || LIB_DEPRECATION_NOISE.test(msg))) {
      return; // 开发热更 / 三方弃用提示：不占异常台账（控制台仍可见）
    }
    enqueue({
      kind,
      message: clip(msg, MAX_MESSAGE),
      stack: clip(stack, MAX_STACK),
      route: route(),
      component: extra?.component,
      ts: Date.now(),
    });
  } catch {
    /* 采集失败不影响业务 */
  }
}

function enqueue(p: ErrPayload): void {
  try {
    const k = keyOf(p);
    const now = Date.now();
    const last = seen.get(k) || 0;
    if (now - last < DEDUPE_MS) return; // 同指纹 60s 内只报一次
    seen.set(k, now);
    if (seen.size > 200) {
      // 防止 Map 无限增长
      const cutoff = now - DEDUPE_MS * 5;
      for (const [kk, tt] of seen) if (tt < cutoff) seen.delete(kk);
    }
    queue.push(p);
    if (queue.length >= MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
    if (queue.length >= FLUSH_SIZE) void flush();
    else schedule();
  } catch {
    /* ignore */
  }
}

function schedule(): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, FLUSH_MS);
}

function token(): string | null {
  try {
    return localStorage.getItem('access_token');
  } catch {
    return null;
  }
}

/** 发送队列（失败静默；页面卸载时用 sendBeacon） */
export async function flush(useBeacon = false): Promise<void> {
  if (!queue.length) return;
  const items = queue;
  queue = [];
  const body = JSON.stringify({ items: items.map(({ ts: _ts, ...rest }) => rest) });
  try {
    if (useBeacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
      navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }));
      return;
    }
    const t = token();
    await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) },
      body,
      keepalive: true,
    });
  } catch (e) {
    if (!warned) {
      warned = true;
      // 只提示一次：这是采集通道，不是业务错误
      console.warn('[errorReporter] 上报失败（不影响业务）:', (e as Error)?.message);
    }
  }
}

/** 安装全局监听（幂等） */
export function installErrorReporter(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  try {
    window.addEventListener(
      'error',
      (ev: ErrorEvent) => {
        try {
          const target: any = ev.target as any;
          // 资源加载失败（img/script/link）不会带 message，按 resource 归并
          if (!ev.message && target && target !== window && target.tagName) {
            reportError('resource', `资源加载失败: <${String(target.tagName).toLowerCase()}> ${target.src || target.href || ''}`);
            return;
          }
          reportError('error', ev.error || new Error(ev.message || '未知运行时错误'));
        } catch {
          /* ignore */
        }
      },
      true, // capture：才能接住资源错误
    );
    window.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
      try {
        reportError('unhandledrejection', (ev as any).reason ?? new Error('未处理的 Promise 拒绝'));
      } catch {
        /* ignore */
      }
    });
    // 页面隐藏/卸载：把剩余队列发出去（beacon 不阻塞卸载）
    const onLeave = () => void flush(true);
    window.addEventListener('pagehide', onLeave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flush(true);
    });
  } catch {
    /* 安装失败也不影响页面 */
  }
}

/** 测试用：重置内部状态 */
export function __resetErrorReporterForTest(): void {
  installed = false;
  queue = [];
  seen.clear();
  if (timer) clearTimeout(timer);
  timer = null;
}
