/**
 * 审计 Sink —— 把"工具调用"批量上报到后端（审计闭环）
 *
 * 设计约束（与仓库既有纪律一致）：
 *  · **绝不阻塞业务**：入队即返回；上报失败只吞掉，不抛、不影响对话；
 *  · **只发摘要**：args/result 由后端再脱敏+截断（前端只做体积裁剪）；
 *  · **批量 + 限流**：满 20 条或 2s 冲刷；队列上限 200，超出丢弃最旧；
 *  · **可注入 transport**：单测用假实现，生产默认 POST /system/agent/audit。
 */
import type { CommandBus } from '../command-bus/CommandBus';
import type { CommandEvent } from '../command-bus/types';

export interface AuditItem {
  tool: string;
  risk?: string;
  ok: boolean;
  error?: string;
  duration_ms?: number;
  args?: unknown;
  result?: unknown;
  ts?: string;
  fallback_from?: string;
}

export type AuditTransport = (items: AuditItem[], sessionId: string, plane: string) => Promise<void> | void;

const ENDPOINT = '/api/v1/system/agent/audit';
const FLUSH_MS = 2000;
const BATCH_SIZE = 20;
const MAX_QUEUE = 200;
const CLIP = 800; // 单条参数/结果的体积上限（字符）

let queue: AuditItem[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let transport: AuditTransport | null = null;
let sessionId = '';
let plane = 'admin';
let flushing = false;
let warned = false;

function clip(v: unknown): string {
  try {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    if (!s) return '';
    return s.length > CLIP ? s.slice(0, CLIP) + '…' : s;
  } catch {
    return '';
  }
}

const defaultTransport: AuditTransport = async (items, sid, pl) => {
  try {
    const token = typeof localStorage !== 'undefined' ? localStorage.getItem('access_token') : null;
    await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      keepalive: true,
      body: JSON.stringify({
        session_id: sid,
        plane: pl,
        items: items.map((i) => ({ ...i, args: i.args, result: i.result })),
      }),
    });
  } catch {
    /* 审计失败绝不影响业务 */
  }
};

export function configureAudit(opts: { transport?: AuditTransport | null; sessionId?: string; plane?: string } = {}): void {
  if (opts.transport !== undefined) transport = opts.transport;
  if (opts.sessionId !== undefined) sessionId = opts.sessionId;
  if (opts.plane !== undefined) plane = opts.plane;
}

export function newAuditSession(): string {
  sessionId = `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return sessionId;
}

function schedule(): void {
  if (timer || flushing) return;
  timer = setTimeout(() => {
    timer = null;
    void flushAudit();
  }, FLUSH_MS);
}

/** 记录一条命令事件（由 CommandBus.subscribe 调用） */
export function recordCommandEvent(ev: CommandEvent): void {
  const r = ev.result || ({} as any);
  queue.push({
    tool: ev.type,
    risk: ev.risk,
    ok: !!r.ok,
    error: r.error ? String(r.error).slice(0, 300) : undefined,
    duration_ms: 0,
    args: clip(ev.payload),
    result: clip(r.data),
    ts: new Date(ev.timestamp || Date.now()).toISOString(),
  });
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
  if (queue.length >= BATCH_SIZE) {
    void flushAudit();
  } else {
    schedule();
  }
}

/** 记录一次模型降级（不是工具调用，但同样要留痕：审计闭环的一部分） */
export function recordModelFallback(from: string, to: string): void {
  queue.push({
    tool: 'llm.fallback',
    risk: 'write',
    ok: true,
    duration_ms: 0,
    ts: new Date().toISOString(),
    fallback_from: from,
    args: `switched_to=${to}`,
  });
  if (queue.length >= BATCH_SIZE) void flushAudit();
  else schedule();
}

/** 立即冲刷（测试与页面卸载时调用；失败不抛） */
export async function flushAudit(): Promise<void> {
  if (flushing || queue.length === 0) return;
  const t = transport || defaultTransport;
  const items = queue;
  queue = [];
  flushing = true;
  try {
    await t(items, sessionId, plane);
  } catch (e) {
    if (!warned) {
      warned = true;
      // 只提示一次，避免刷屏
      console.warn('[audit] 上报失败（不影响对话）:', e);
    }
  } finally {
    flushing = false;
    // 冲刷期间又来了新事件 → 继续调度，避免"卡在队列里直到下次操作"
    if (queue.length > 0) schedule();
  }
}

// 页面隐藏/关闭时尽量把剩余轨迹送出去（best-effort，不保证送达）
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushAudit();
  });
}

/** 挂到指定 CommandBus；返回取消函数 */
export function installAudit(bus: CommandBus, opts: { transport?: AuditTransport | null; sessionId?: string; plane?: string } = {}): () => void {
  configureAudit(opts);
  if (!sessionId) newAuditSession();
  return bus.subscribe(recordCommandEvent);
}

/** 仅测试用：清空内部状态 */
export function __resetAudit(): void {
  queue = [];
  if (timer) { clearTimeout(timer); timer = null; }
  flushing = false;
  warned = false;
  transport = null;
  sessionId = '';
  plane = 'admin';
}
