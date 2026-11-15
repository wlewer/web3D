/**
 * 宿主上下文注入回归（实测踩过的真 bug）
 * ------------------------------------------------------------------
 * 现象：模型在 AI 助手里调 `model.stats`，工具回 `宿主未注入 host 上下文`。
 * 根因：AI 走的是 `agent → bus.dispatch(...)`，而 host 只被包在 `system.dispatch` 里，
 *      所以模型每一次工具调用拿到的 `ctx.host` 都是 undefined。
 * 约束：任何来源（UI / AI / 脚本）dispatch 都必须能拿到 host；调用方显式传入时要尊重它。
 */
import { describe, it, expect } from 'vitest';
import { CommandBus } from '../command-bus/CommandBus';
import type { CommandHandler } from '../command-bus/types';
import { ReActAgent } from '../agent/ReActAgent';
import type { Host } from '../host/types';
import type { LLMChatOptions, LLMChatResult, LLMMessage, LLMProvider } from '../llm/types';

const fakeHost: Host = {
  id: 'test-host',
  mountPoint: '/test',
  callGateway: async <T,>() => ({ ok: true } as unknown as T),
  getContext: () => ({ tenant: 't1' }),
};

const seenHostIds: (string | null)[] = [];

const probe: CommandHandler = {
  type: 'demo.host',
  description: '回显是否拿到 host',
  risk: 'read',
  inputSchema: { type: 'object', properties: {} },
  execute: (_p, ctx) => {
    seenHostIds.push(ctx.host?.id ?? null);
    return { ok: true, data: { hostId: ctx.host?.id ?? null } };
  },
};

/** 只调一次工具、然后收尾的"乖模型" */
class OneToolProvider implements LLMProvider {
  id = 'one-tool';
  calls = 0;
  async chat(_messages: LLMMessage[], _opt: LLMChatOptions = {}): Promise<LLMChatResult> {
    this.calls += 1;
    if (this.calls === 1) {
      return { message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'demo.host', arguments: {} }] } };
    }
    return { message: { role: 'assistant', content: 'done' } };
  }
}

describe('CommandBus 宿主上下文注入', () => {
  it('setHost 后，直接 dispatch 也能拿到 host', async () => {
    const bus = new CommandBus();
    bus.register(probe);
    bus.setHost(fakeHost);
    const r = await bus.dispatch('demo.host', {});
    expect(r.ok).toBe(true);
    expect((r.data as any).hostId).toBe('test-host');
  });

  it('调用方显式传入的 host 优先（不被总线覆盖）', async () => {
    const bus = new CommandBus();
    bus.register(probe);
    bus.setHost(fakeHost);
    const other = { ...fakeHost, id: 'override' };
    const r = await bus.dispatch('demo.host', {}, { host: other });
    expect((r.data as any).hostId).toBe('override');
  });

  it('AI 工具调用（agent → bus.dispatch）必须拿到 host', async () => {
    const bus = new CommandBus();
    bus.register(probe);
    bus.setHost(fakeHost);
    seenHostIds.length = 0;
    const agent = new ReActAgent(new OneToolProvider(), bus);
    await agent.run('go', {}, 3);

    // agent 内部那一次 dispatch 必须看到 host（修复前这里是 null）
    expect(seenHostIds).toEqual(['test-host']);
  });
});

describe('CommandBus 早期拒绝留痕', () => {
  it('未知命令 / 参数不合规都要触发审计事件', async () => {
    const bus = new CommandBus();
    const seen: string[] = [];
    bus.subscribe((ev) => seen.push(`${ev.type}:${(ev.result as any)?.error}`));
    bus.register(probe);

    await bus.dispatch('nope.cmd', {});
    await bus.dispatch('demo.host', { unexpected: 1 });
    expect(seen.some((s) => s.startsWith('nope.cmd') && s.includes('未知命令'))).toBe(true);
    expect(seen.some((s) => s.startsWith('demo.host') && s.includes('未知字段'))).toBe(true);
  });
});
