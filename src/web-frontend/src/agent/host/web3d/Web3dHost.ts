/**
 * Web3dHost —— web3D 后台适配器（可移植 ACS §16.4 首个宿主实现）
 * ------------------------------------------------------------------
 * 接入 web3D 后台：统一网关 = 后端 /api/v1（LLM 代理 /api/v1/llm/deepseek，
 * Key 留服务端；资源执行 /api/v1/resource/* 待 Phase 1 落地）。
 * 未来接入其他系统后台 = 复制本文件为 XxxHost，改 callGateway 指向即可。
 */
import type { Host } from '../types';

const API_PREFIX = '/api/v1';

export class Web3dHost implements Host {
  id = 'web3d-admin';
  mountPoint = '/admin/ai/assistant';

  async callGateway<T = unknown>(path: string, body?: unknown, opts?: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' }): Promise<T> {
    // ★ 2026-11-11：补鉴权 + 401 刷新重试。
    //   旧实现不带 Authorization ⇒ 任何受保护的工具调用（kb.search 等）必然 401。
    const method = opts?.method || 'POST';
    const run = (token?: string) =>
      fetch(`${API_PREFIX}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      });

    const at = typeof localStorage !== 'undefined' ? localStorage.getItem('access_token') : null;
    let res = await run(at || undefined);

    if (res.status === 401) {
      const rt = typeof localStorage !== 'undefined' ? localStorage.getItem('refresh_token') : null;
      if (rt) {
        try {
          const rr = await fetch(`${API_PREFIX}/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: rt }),
          });
          if (rr.ok) {
            const j = await rr.json().catch(() => ({}));
            const d = (j && j.data) || j || {};
            if (d.access_token) {
              localStorage.setItem('access_token', d.access_token);
              if (d.refresh_token) localStorage.setItem('refresh_token', d.refresh_token);
              res = await run(d.access_token);
            }
          }
        } catch {
          /* 刷新失败则按 401 返回，调用方自行处理 */
        }
      }
    }

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`网关错误 ${res.status}: ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  }

  getContext(): Record<string, unknown> {
    return {
      host: 'web3d',
      route: typeof window !== 'undefined' ? window.location.pathname : '',
      ts: Date.now(),
    };
  }
}

/** 单例（后台 SPA 一次加载） */
export const web3dHost = new Web3dHost();
