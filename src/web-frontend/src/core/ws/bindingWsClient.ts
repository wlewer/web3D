/**
 * bindingWsClient - 数据源实时通道通用客户端（中立层）
 *
 * ★ 定位：标注侧（`components/3d/annotations/binding`）与看板侧
 *   （`admin/modules/dashboard-templates/lib`）**共用**的实时底座，
 *   放在 core 层避免两侧互相 import（保持「看板不反向耦合 3D 标注」铁律）。
 *
 * ★ 连接策略：按 URL 复用单连接 + **闲置自动关闭**（LINGER_MS 内无取帧即断开），
 *   无需调用方手工 refcount，杜绝「面板关了连接还在」的泄漏。
 * ★ 断线重连：指数退避（1s→2s→…封顶 30s）；重连后自动重新 subscribe。
 * ★ 首帧等待：`getFrame()` 有缓存立即返回，无缓存最多等 FIRST_FRAME_TIMEOUT_MS，
 *   超时抛错 → 上层 `resolveBinding` 自动降级 mock（**永不白屏**）。
 */
import { buildApiUrl } from '../../utils/apiConfig';

/** 服务端统一帧（与后端 DashboardFrame 对齐） */
export interface BindingWsFrame {
  datasource_id?: string | null;
  entity_id?: string | null;
  updated_at?: string;
  data?: Record<string, unknown>;
  raw?: Record<string, unknown>;
  error?: string | null;
  fallback?: boolean;
}

interface Waiter {
  resolve: (v: BindingWsFrame) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const FIRST_FRAME_TIMEOUT_MS = 4000;
const HEARTBEAT_MS = 30000;
const LINGER_MS = 60000;
const MAX_BACKOFF_MS = 30000;

function readToken(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem('access_token') : null;
  } catch {
    return null;
  }
}

/** 取当前页面基准地址（非浏览器环境回退固定值，便于单测） */
function baseHref(): string {
  return typeof window !== 'undefined' && window.location ? window.location.href : 'http://localhost/';
}

/**
 * 把 binding.endpoint 规范成可直连的 WS 地址：
 * - 相对路径 → 经 `buildApiUrl` 转绝对，再 http(s)→ws(s)
 * - 自动附加 `token`（WS 握手鉴权走查询参数）
 */
export function buildBindingWsUrl(endpoint: string): string {
  let url = (endpoint || '').trim();
  if (!url) return '';

  if (!/^wss?:\/\//i.test(url)) {
    const httpBase = /^https?:\/\//i.test(url) ? url : buildApiUrl(url);
    url = httpBase.replace(/^http/i, 'ws');
  }

  const token = readToken();
  if (!token) return url;
  try {
    const u = new URL(url, baseHref());
    if (!u.searchParams.get('token')) u.searchParams.set('token', token);
    return u.toString();
  } catch {
    return url;
  }
}

export class BindingWsClient {
  readonly url: string;

  private ws: WebSocket | null = null;
  private latest: BindingWsFrame | null = null;
  private waiters: Waiter[] = [];
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = true;

  constructor(url: string) {
    this.url = url;
  }

  /**
   * 取一帧：有缓存立即返回；否则等待首帧（超时抛错，上层降级 mock）。
   * ★ 支持 AbortSignal（项目 P0 纪律）：组件卸载/切换选中时立即中止等待，不必干等 4s。
   */
  async getFrame(timeoutMs = FIRST_FRAME_TIMEOUT_MS, signal?: AbortSignal): Promise<BindingWsFrame> {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    this.touch();
    if (this.latest) return this.latest;
    return this.waitForFrame(timeoutMs, signal);
  }

  getLatest(): BindingWsFrame | null {
    return this.latest;
  }

  /** 标记活跃：确保连接 + 重置闲置计时（闲置超时自动断开，防泄漏） */
  private touch(): void {
    this.closed = false;
    if (!this.ws) this.connect();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.dispose(), LINGER_MS);
  }

  private waitForFrame(timeoutMs: number, signal?: AbortSignal): Promise<BindingWsFrame> {
    return new Promise<BindingWsFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error('ws first-frame timeout'));
      }, timeoutMs);

      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            this.waiters = this.waiters.filter((w) => w.timer !== timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      }

      this.waiters.push({ resolve, reject, timer });
    });
  }

  private connect(): void {
    if (typeof WebSocket === 'undefined' || !this.url) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      this.attempt = 0;
      this.sendSubscribe();
      this.heartbeatTimer = setInterval(() => this.send({ action: 'ping' }), HEARTBEAT_MS);
    };
    socket.onmessage = (ev: MessageEvent) => this.handleMessage(ev.data);
    socket.onerror = () => {
      /* 由 onclose 统一跟进重连 */
    };
    socket.onclose = () => {
      this.cleanupSocket();
      if (!this.closed) this.scheduleReconnect();
    };
  }

  private send(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === 1 /* OPEN */) {
      try {
        this.ws.send(JSON.stringify(payload));
      } catch {
        /* 发送失败忽略：重连后会重新 subscribe */
      }
    }
  }

  /** 从 URL 查询参数取 datasource_id/entity_id 并订阅（未指定则不订） */
  private sendSubscribe(): void {
    try {
      const u = new URL(this.url, baseHref());
      const datasourceId = u.searchParams.get('datasource_id');
      if (!datasourceId) return;
      this.send({
        action: 'subscribe',
        datasource_id: datasourceId,
        entity_id: u.searchParams.get('entity_id') || undefined,
      });
    } catch {
      /* URL 异常则不订阅 */
    }
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg.type !== 'frame') return;

    const frame: BindingWsFrame = {
      datasource_id: (msg.datasource_id as string) ?? null,
      entity_id: (msg.entity_id as string) ?? null,
      updated_at: msg.updated_at as string | undefined,
      data: (msg.data as Record<string, unknown>) ?? {},
      raw: (msg.raw as Record<string, unknown>) ?? undefined,
      error: (msg.error as string) ?? null,
      fallback: Boolean(msg.fallback),
    };
    this.latest = frame;

    const pending = this.waiters;
    this.waiters = [];
    pending.forEach((w) => {
      clearTimeout(w.timer);
      w.resolve(frame);
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) this.connect();
    }, delay);
  }

  private cleanupSocket(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.ws = null;
  }

  /** 关闭连接（闲置超时 / 手动） */
  dispose(): void {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const socket = this.ws;
    this.cleanupSocket();
    if (socket) {
      try {
        socket.close();
      } catch {
        /* noop */
      }
    }
    const pending = this.waiters;
    this.waiters = [];
    pending.forEach((w) => {
      clearTimeout(w.timer);
      w.reject(new Error('ws disposed'));
    });
  }
}

/* ============ 客户端注册表（按 URL 复用单连接） ============ */

const clients = new Map<string, BindingWsClient>();

/** 取（或创建）某 endpoint 对应的实时客户端；endpoint 非法返回 null */
export function getBindingWsClient(endpoint: string): BindingWsClient | null {
  const url = buildBindingWsUrl(endpoint);
  if (!url) return null;
  let client = clients.get(url);
  if (!client) {
    client = new BindingWsClient(url);
    clients.set(url, client);
  }
  return client;
}

/** 关闭所有连接（测试/登出时调用，避免残留） */
export function closeAllBindingWs(): void {
  clients.forEach((c) => c.dispose());
  clients.clear();
}
