/**
 * 快捷入口点击量存储（纯逻辑，无 JSX/组件）
 *
 * 真源：按用户存后端 PUT/GET /users/me/column-settings/admin_quick_entry_clicks
 *      （复用既有 UserSettings KV 表，无需新建表/迁移；换浏览器、换设备都跟着人走）
 * 镜像：localStorage 同一份计数，用于首屏秒出 + 后端不可达时不丢点击
 * 合并：计数单调递增，服务端 / 本地逐项取最大值，多端并存不会互相覆盖或翻倍
 */
import { axiosInstance } from '@/admin/core/providers';

export type Counts = Record<string, number>;

export const STORE_KEY = 'admin_quick_entry_clicks';
const LS_KEY = 'admin_quick_entry_clicks';
const FLUSH_DELAY = 1200;

/** 计数事件：点击后让仪表盘立即重排（同页生效） */
export const QUICK_ENTRIES_EVENT = 'quick-entries:changed';

/** 计数全为 0 时（新账号）的兜底顺序：沿用改造前的 5 个入口 */
export const DEFAULT_ROUTES = [
  '/admin/models',
  '/admin/templates',
  '/admin/templates/official',
  '/admin/templates/nav-menus',
  '/admin/settings/api-keys',
];

let localCounts: Counts | null = null;
let flushTimer: number | null = null;

function readLocal(): Counts {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    return raw && typeof raw === 'object' ? (raw as Counts) : {};
  } catch {
    return {};
  }
}

function writeLocal(counts: Counts) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(counts)); } catch { /* 存储不可用忽略 */ }
}

export function ensureCounts(): Counts {
  if (!localCounts) localCounts = readLocal();
  return localCounts;
}

async function flushNow() {
  const counts = ensureCounts();
  try {
    await axiosInstance.put(`/users/me/column-settings/${STORE_KEY}`, { value: counts });
  } catch {
    // 后端不可达：保留本地增量，下一次点击/下次进入页面再推
  }
}

export function scheduleFlush() {
  if (flushTimer) window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => { flushTimer = null; void flushNow(); }, FLUSH_DELAY);
}

/** 用服务端计数更新本地（逐项取大）。返回本地是否比服务端新（需要回推） */
export function mergeServerCounts(server: Counts): { merged: Counts; localNewer: boolean } {
  const local = ensureCounts();
  const merged: Counts = { ...server };
  let localNewer = false;
  Object.keys(local).forEach((k) => {
    const v = Math.max(server[k] || 0, local[k] || 0);
    if (v > (server[k] || 0)) localNewer = true;
    merged[k] = v;
  });
  localCounts = merged;
  writeLocal(merged);
  return { merged, localNewer };
}

/** 记录一次入口点击（侧边栏菜单、仪表盘快捷入口都调用它） */
export function recordRouteClick(route?: string | null) {
  if (!route || !route.startsWith('/admin')) return;
  const counts = ensureCounts();
  counts[route] = (counts[route] || 0) + 1;
  writeLocal(counts);
  scheduleFlush();
  window.dispatchEvent(new CustomEvent(QUICK_ENTRIES_EVENT));
}
