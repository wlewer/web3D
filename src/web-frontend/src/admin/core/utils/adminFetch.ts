/**
 * 后台统一 raw-fetch 助手（明确不经过 axios 的 snake→camel 转换）
 *
 * 为什么单独一份：部分设置面板（LOD 参数 / 模型保护 / Viewer 路径 / 导航菜单）
 * 依赖后端原始 snake_case 字段，不能用共享 axios（会被驼峰化）。但它们原先各自
 * 用裸 fetch + localStorage.access_token：**access_token 过期后 401 不会自动刷新**，
 * 导致整块面板报 "Could not validate credentials"（与健康巡检页同一类故障）。
 *
 * 本助手在保持"原始 JSON 不做转换"的前提下，补上：
 *   401 → 用 refresh_token 刷新 → 用新 token 重试一次（并发去重）；刷新失败则登出跳转。
 *
 * 用法：`import { adminFetch as apiFetch } from '@/admin/core/utils/adminFetch'`
 *      签名与原生 `fetch(url, options)` 保持一致，直接替换旧 apiFetch 即可。
 */
import { message } from '@/shared/message';

const RAW_API_BASE = import.meta.env.VITE_API_BASE_URL || '/api/v1';
// ★ 2026-11-23：`.env.development` 把 VITE_API_BASE_URL 设成 `http://localhost:8000`
//   （**只有主机，没有 /api/v1**），原先直接 `${API_BASE}${url}` 拼接会把 `/settings/...`
//   打到 `http://localhost:8000/settings/...` ⇒ 404「Not Found」（上传向导切 LOD 开关时实锤：
//   GET 静默失败显示成"默认手动"，PUT 直接弹「保存失败：Not Found」）。
//   统一归一化：已带 `/api/vN` 的原样用，否则补 `/api/v1`。
//   注意本文件所有调用方传的都是 `/settings/...`、`/system/...` 这类相对路径，不含 /api/v1。
const API_BASE = /\/api\/v\d+\/?$/.test(RAW_API_BASE)
  ? RAW_API_BASE.replace(/\/+$/, '')
  : `${RAW_API_BASE.replace(/\/+$/, '')}/api/v1`;

let refreshing: Promise<string> | null = null;

async function refreshAccessToken(): Promise<string> {
  const rt = localStorage.getItem('refresh_token');
  if (!rt) throw new Error('no refresh token');
  const res = await fetch(`${API_BASE}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: rt }),
  });
  if (!res.ok) throw new Error(`refresh ${res.status}`);
  const j = await res.json().catch(() => ({}));
  const d = (j && j.data) || j || {};
  const at: string | undefined = d.access_token;
  if (!at) throw new Error('refresh missing access_token');
  localStorage.setItem('access_token', at);
  if (d.refresh_token) localStorage.setItem('refresh_token', d.refresh_token);
  return at;
}

function doLogout() {
  localStorage.removeItem('access_token');
  localStorage.removeItem('refresh_token');
  localStorage.removeItem('user_info');
  if (!window.location.pathname.includes('/admin/login')) {
    message.warning('登录已过期，请重新登录');
    window.location.href = '/admin/login';
  }
}

function buildHeaders(options: RequestInit, token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

export async function adminFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const target = /^https?:\/\//.test(url) ? url : `${API_BASE}${url}`;
  const send = (token?: string) => fetch(target, { ...options, headers: buildHeaders(options, token) });

  let res = await send(localStorage.getItem('access_token') || undefined);

  if (res.status === 401) {
    try {
      refreshing = refreshing || refreshAccessToken();
      const at = await refreshing;
      refreshing = null;
      res = await send(at); // 用新 token 重试一次
    } catch {
      refreshing = null;
      doLogout();
      throw new Error('认证已过期，请重新登录');
    }
  }

  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export default adminFetch;
