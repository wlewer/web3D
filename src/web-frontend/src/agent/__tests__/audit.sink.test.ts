/**
 * 审计 Sink 测试（审计闭环）
 *  1. 批量上报：多条命令合并成一批
 *  2. 失败不抛：transport 抛错不影响调用方
 *  3. 与 CommandBus 集成：dispatch 后能进审计队列
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { CommandBus } from '../command-bus/CommandBus';
import type { CommandHandler } from '../command-bus/types';
import {
  configureAudit, recordCommandEvent, flushAudit, installAudit, __resetAudit,
} from '../audit/auditSink';
import type { AuditItem } from '../audit/auditSink';

const ev = (type: string, ok = true, error?: string) => ({
  type,
  payload: { a: 1 },
  result: { ok, data: { x: 1 }, error },
  timestamp: Date.now(),
  actor: 'ai' as const,
  risk: 'read' as const,
});

const echo: CommandHandler = {
  type: 'demo.ok', description: 'x', risk: 'read',
  inputSchema: { type: 'object', properties: {} },
  execute: () => ({ ok: true, data: { done: true } }),
};

describe('审计 Sink', () => {
  beforeEach(() => __resetAudit());

  it('多条命令合并为一批上报', async () => {
    const batches: AuditItem[][] = [];
    configureAudit({ transport: (items) => { batches.push(items); }, sessionId: 's1' });

    recordCommandEvent(ev('t.a') as any);
    recordCommandEvent(ev('t.b', false, 'BOOM') as any);
    recordCommandEvent(ev('t.c') as any);
    await flushAudit();

    expect(batches.length).toBe(1);
    expect(batches[0].map((i) => i.tool)).toEqual(['t.a', 't.b', 't.c']);
    expect(batches[0][1].ok).toBe(false);
    expect(batches[0][1].error).toBe('BOOM');
  });

  it('上报失败不抛（审计绝不能影响对话）', async () => {
    configureAudit({ transport: () => { throw new Error('network down'); }, sessionId: 's2' });
    recordCommandEvent(ev('t.x') as any);
    await expect(flushAudit()).resolves.toBeUndefined();
  });

  it('挂到 CommandBus 后 dispatch 能进审计', async () => {
    const seen: AuditItem[][] = [];
    const bus = new CommandBus();
    bus.register(echo);
    installAudit(bus, { transport: (items) => { seen.push(items); }, sessionId: 's3', plane: 'admin' });

    const r = await bus.dispatch('demo.ok', {}, { actor: 'ai' });
    expect(r.ok).toBe(true);
    await flushAudit();

    expect(seen.length).toBe(1);
    expect(seen[0][0].tool).toBe('demo.ok');
    expect(seen[0][0].ok).toBe(true);
  });
});
