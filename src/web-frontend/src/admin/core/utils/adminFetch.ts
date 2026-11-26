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
import { getApiBase } from '@/utils/apiConfig';

function apiBase(): string {
  const base = getApiBase().replace(/\/+$/, '');
  if (!base) return '/api/v1';
  return base.endsWith('/api/v1') ? base : `${base}/api/v1`;
}

let refreshing: Promise<string> | null = null;

async function refreshAccessToken(): Promise<string> {
  const rt = localStorage.getItem('refresh_token');
  if (!rt) throw new Error('no refresh token');
  const res = await fetch(`${apiBase()}/auth/refresh`, {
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
  const target = /^https?:\/\//.test(url) ? url : `${apiBase()}${url}`;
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
      if (body?.detail?.errors?.length) {
        detail = `${body.detail.message || '请求未通过'}: ${body.detail.errors.join('；')}`;
      } else if (typeof body?.detail === 'string') {
        detail = body.detail;
      } else if (body?.detail) {
        detail = JSON.stringify(body.detail);
      } else if (typeof body?.message === 'string') {
        detail = body.message;
      }
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export default adminFetch;
