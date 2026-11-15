/**
 * panelFrameSocket —— 面板活帧的 WebSocket 批量订阅（M3，2026-11-07）
 * ============================================================================
 * 为什么必须做：REST 是"每面板一条 setTimeout 链"（审查项 #4）。参考帧里一条辊道旁
 * 就有几十个圆牌，REST 轮询会把连接池与限流一起打穿；后端早已提供 WS 泵帧
 * （`/api/v1/scenes/public/{id}/ws`，每 2s 推一次，**已部署但前端零消费者**）。
 *
 * 协议（与后端 scenes.py 对齐，勿自创）：
 *   客户端 → `{action:"subscribe", panel_ids:[...]}` / `{action:"ping"}`
 *   服务端 → `{type:"subscribed", panel_ids, rejected}` / `{type:"frame", panel_id, data}`
 *
 * ★ 只订阅**面板**：后端白名单目前只含 `manifest.panels`（不含 cards），
 *   卡片要取活得先把后端白名单扩到 cards —— 这是已登记的后续项，不在这里假装支持。
 *
 * @date 2026-11-07
 */
import { getWsUrl } from '@/utils/apiConfig';
import type { PanelFramePayload } from './panelFrameUtils';

/** 重连退避：1s 起，翻倍，封顶 15s（服务端重启/网络切换后能自愈又不至于刷屏） */
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 15_000;

export function panelWsUrl(sceneId: string, token?: string | null): string {
  const base = getWsUrl().replace(/\/+$/, '');
  const q = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${base}/api/v1/scenes/public/${encodeURIComponent(sceneId)}/ws${q}`;
}

export type WsMessage =
  | { type: 'subscribed'; panelIds: string[]; rejected: string[] }
  | { type: 'frame'; panelId: string; payload: PanelFramePayload }
  | { type: 'pong' }
  | { type: 'error'; error: string };

/**
 * 解析一条服务端消息（纯函数，可单测）。
 * ★ 对未知/畸形消息一律返回 null 而不是抛错：一条坏消息不该炸掉整个实时通道，
 *   但也不能静默当成"没有数据"——调用方按 null 处理并计数即可。
 */
export function parseWsMessage(raw: string): WsMessage | null {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, unknown>;
  if (m.type === 'frame' && typeof m.panel_id === 'string') {
    const data = (m.data ?? null) as PanelFramePayload | null;
    if (!data) return null;
    return { type: 'frame', panelId: m.panel_id, payload: data };
  }
  if (m.type === 'subscribed') {
    const ids = Array.isArray(m.panel_ids) ? m.panel_ids.filter((x): x is string => typeof x === 'string') : [];
    const rej = Array.isArray(m.rejected) ? m.rejected.filter((x): x is string => typeof x === 'string') : [];
    return { type: 'subscribed', panelIds: ids, rejected: rej };
  }
  if (m.type === 'pong') return { type: 'pong' };
  if (m.type === 'error') return { type: 'error', error: String(m.error ?? 'unknown') };
  return null;
}

export interface PanelSocketOptions {
  sceneId: string;
  token?: string | null;
  panelIds: string[];
  onFrame: (panelId: string, payload: PanelFramePayload) => void;
  /** 首帧订阅确认后回调（宿主据此可以关掉 REST 回退） */
  onSubscribed?: (panelIds: string[], rejected: string[]) => void;
  /** 通道不可用（被拒/连续断开）——宿主据此永久退回 REST，不要两边同时跑 */
  onUnavailable?: (reason: string) => void;
}

export interface PanelSocketHandle {
  close: () => void;
}

export function openPanelSocket(opts: PanelSocketOptions): PanelSocketHandle {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let timer: number | undefined;
  let gotSubscribed = false;

  const connect = () => {
    if (closed) return;
    try {
      ws = new WebSocket(panelWsUrl(opts.sceneId, opts.token));
    } catch (e) {
      opts.onUnavailable?.(`WebSocket 构造失败：${(e as Error).message}`);
      return;
    }

    ws.onopen = () => {
      retry = 0;
      try {
        ws?.send(JSON.stringify({ action: 'subscribe', panel_ids: opts.panelIds }));
      } catch { /* 下一轮重连再试 */ }
    };

    ws.onmessage = (ev) => {
      const msg = parseWsMessage(typeof ev.data === 'string' ? ev.data : '');
      if (!msg) return;
      if (msg.type === 'frame') { gotSubscribed = true; opts.onFrame(msg.panelId, msg.payload); return; }
      if (msg.type === 'subscribed') {
        gotSubscribed = true;
        opts.onSubscribed?.(msg.panelIds, msg.rejected);
        return;
      }
      if (msg.type === 'error') console.warn('[panel-ws] 服务端提示', msg.error);
    };

    ws.onclose = (ev) => {
      ws = null;
      if (closed) return;
      // 4403/4404 = 令牌不符/场景未发布 → 重连无意义，直接宣告不可用（宿主退 REST）
      if (ev.code === 4403 || ev.code === 4404) {
        opts.onUnavailable?.(`close ${ev.code}`);
        return;
      }
      // 从未拿到订阅确认就断了 → 多半是环境不支持（代理未透传 WS），尽早退 REST
      if (!gotSubscribed && retry === 0) {
        opts.onUnavailable?.(`首连未订阅成功（code ${ev.code}）`);
        return;
      }
      retry += 1;
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (retry - 1));
      timer = window.setTimeout(connect, delay);
    };
  };

  connect();

  return {
    close: () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      try { ws?.close(); } catch { /* 已关闭 */ }
      ws = null;
    },
  };
}
