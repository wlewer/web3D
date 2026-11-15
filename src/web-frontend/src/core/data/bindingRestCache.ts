/**
 * bindingRestCache - REST 取数的「按 URL 共享」客户端（中立层）
 *
 * 解决（S1–S2 质量审查 P1）：每个看板区块各自 `setInterval(5s)` 轮询 →
 * 20 区块 = 20 请求/5s，同源同 URL 重复取数，浪费带宽与服务端。
 *
 * 三层机制：
 *  1. **TTL 结果缓存**（默认 2s）：同一 URL 在 TTL 内直接复用，不打后端；
 *  2. **并发去重**（in-flight merge）：多个区块同时取同一 URL 只发一次请求；
 *  3. **中止隔离**：某个调用方 abort 只影响自己的等待，**不影响**共享请求与其他调用方
 *     （否则一个区块卸载会把其他区块的取数一起打断）。
 *
 * 与 `bindingWsClient` 同思路（按 URL 复用）：实时推送走 WS，拉取刷新走本层。
 */
import { buildApiUrl } from '../../utils/apiConfig';

/** 结果缓存 TTL：小于最小轮询间隔，保证「轮询仍能拿到新数据」但同秒内不重复打后端 */
const DEFAULT_TTL_MS = 2000;
/** 缓存条目上限（防长跑内存增长） */
const MAX_ENTRIES = 100;

interface CacheEntry {
  data: unknown;
  at: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

function readToken(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem('access_token') : null;
  } catch {
    return null;
  }
}

/**
 * 规范化 URL 作为缓存键（同时也是实际 fetch 目标）。
 * - 已是绝对地址 → 原样
 * - 相对路径 → 交 `buildApiUrl` 解析（同源根相对 或 配置的 API 基址，两种都可用于 fetch）
 *
 * ⚠️ 刻意不做「剥主域再拼回 window.location.origin」——那会在 API 域名与前端域名
 *    不同的部署下把请求打到错误域名。
 */
function normalize(url: string): string {
  const raw = (url || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  return buildApiUrl(raw) || raw;
}

/** 调用方中止只影响自己：与共享 Promise 竞速 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    // ★ 补检：addEventListener 与上面的 aborted 检查之间存在竞态窗口
    //   （若期间已 abort，事件已派发完毕，监听器永远不会触发 → promise 永不 reject）
    if (signal.aborted) {
      signal.removeEventListener('abort', onAbort);
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function evictIfNeeded(): void {
  if (cache.size <= MAX_ENTRIES) return;
  const overflow = cache.size - MAX_ENTRIES;
  const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, overflow);
  oldest.forEach(([key]) => cache.delete(key));
}

/**
 * 共享取数：TTL 内命中缓存直接返回；并发同 URL 只发一次请求。
 *
 * @param url 绝对或相对地址（相对会经 buildApiUrl 补 base）
 * @param opts.ttlMs 覆盖默认 TTL
 * @param opts.signal 调用方中止信号（隔离，不影响共享请求）
 * @param opts.force 跳过 TTL 缓存强制取新（S3 联动「点 3D → 看板立即刷新」用）
 */
export async function fetchBindingShared(
  url: string,
  opts?: { ttlMs?: number; signal?: AbortSignal; force?: boolean },
): Promise<unknown> {
  const key = normalize(url);
  if (!key) throw new Error('rest binding 缺少 endpoint');

  if (opts?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const ttl = opts?.ttlMs ?? DEFAULT_TTL_MS;
  if (opts?.force) {
    cache.delete(key); // 强制取新：先失效本地缓存（在途请求仍复用，避免重复打后端）
  } else {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttl) {
      return hit.data;
    }
  }

  let pending = inflight.get(key);
  if (!pending) {
    // ★ 共享请求不绑定任何调用方的 signal（中止隔离）
    pending = (async () => {
      const headers: Record<string, string> = { Accept: 'application/json' };
      const token = readToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(key, { headers });
      if (!resp.ok) throw new Error(`rest ${resp.status}`);
      const data = await resp.json();
      cache.set(key, { data, at: Date.now() });
      evictIfNeeded();
      return data;
    })();
    inflight.set(key, pending);
    // 无论成败都释放 in-flight 槽位（失败不缓存，下次重试）
    void pending.finally(() => inflight.delete(key)).catch(() => undefined);
  }

  return opts?.signal ? raceAbort(pending, opts.signal) : pending;
}

/** 清空缓存与在途请求（登出/测试用） */
export function clearBindingRestCache(): void {
  cache.clear();
  inflight.clear();
}
