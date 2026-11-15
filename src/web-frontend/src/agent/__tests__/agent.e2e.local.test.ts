/**
 * 端到端接线测试（本地后端 + 真实 HTTP；不调用大模型，零 token）
 * 运行：AGENT_E2E=1 AGENT_E2E_TOKEN=<jwt> node node_modules/vitest/vitest.mjs run <本文件>
 *
 * 验证链路：CommandBus → 插件(kb.search/model.list) → Web3dHost.callGateway(带鉴权)
 *          → 真实后端 /api/v1 → 结果回灌 → ReAct 循环结束；同时验证审计 sink 收到记录。
 */
import { describe, it, expect } from 'vitest';
import { CommandBus } from '../command-bus/CommandBus';
import { ReActAgent } from '../agent/ReActAgent';
import { knowledgePlugin } from '../plugins/knowledge';
import { catalogPlugin } from '../plugins/catalog';
import { Web3dHost } from '../host/web3d/Web3dHost';
import { installAudit, flushAudit, configureAudit, __resetAudit } from '../audit/auditSink';
import type { LLMChatOptions, LLMChatResult, LLMMessage, LLMProvider } from '../llm/types';
import type { AuditItem } from '../audit/auditSink';

// Node 里相对 URL 无法 fetch：把 /api/* 前缀到本地后端
const _realFetch = globalThis.fetch;
(globalThis as any).fetch = (input: any, init?: any) => {
  const url = typeof input === 'string' && input.startsWith('/') ? `http://127.0.0.1:8000${input}` : input;
  return _realFetch(url, init);
};

const TOKEN = process.env.AGENT_E2E_TOKEN || '';
const ENABLED = process.env.AGENT_E2E === '1' && !!TOKEN;

// Node 环境注入 localStorage（Web3dHost 从 localStorage 取 token）
const g: any = globalThis as any;
g.localStorage = {
  _v: { access_token: TOKEN } as Record<string, string>,
  getItem(k: string) { return this._v[k] ?? null; },
  setItem(k: string, v: string) { this._v[k] = v; },
  removeItem(k: string) { delete this._v[k]; },
};

/** 脚本化"假模型"：先调 kb.search，再调 model.list，最后收尾 */
class ScriptedProvider implements LLMProvider {
  id = 'scripted';
  seen: LLMMessage[][] = [];
  calls = 0;
  async chat(messages: LLMMessage[], _o: LLMChatOptions = {}): Promise<LLMChatResult> {
    this.seen.push([...messages]);
    this.calls += 1;
    if (this.calls === 1) {
      return { message: { role: 'assistant', content: '', tool_calls: [
        { id: 'c1', name: 'kb.search', arguments: { q: 'LOD 分块 多大' } }] } };
    }
    if (this.calls === 2) {
      return { message: { role: 'assistant', content: '', tool_calls: [
        { id: 'c2', name: 'model.list', arguments: { status: 'pending', page_size: 1 } }] } };
    }
    return { message: { role: 'assistant', content: 'DONE' } };
  }
}

describe.skipIf(!ENABLED)('端到端接线（本地后端，零 token）', () => {
  it('kb.search + model.list 走真实 API，并进入审计', async () => {
    __resetAudit();
    const captured: AuditItem[][] = [];
    configureAudit({ transport: (items) => { captured.push(items); }, sessionId: 'e2e-1', plane: 'admin' });

    const bus = new CommandBus();
    [...knowledgePlugin.commands!, ...catalogPlugin.commands!].forEach((c) => bus.register(c));
    installAudit(bus, { sessionId: 'e2e-1', plane: 'admin' });

    const provider = new ScriptedProvider();
    const agent = new ReActAgent(provider, bus);
    const out = await agent.run('LOD 分块设多大？顺便看待审模型', { host: new Web3dHost() } as any, 6);

    expect(out).toBe('DONE');

    const toolMsgs = provider.seen.flat().filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
    // 知识卡命中
    expect(toolMsgs).toContain('lod-chunk-cost');
    expect(toolMsgs).toContain('64K');
    // 模型列表命中（真实 total 字段）
    expect(toolMsgs).toMatch(/"total"\s*:\s*\d+/);
    // 不可信标记
    expect(toolMsgs).toContain('_untrusted_tool_output');

    await flushAudit();
    const flat = captured.flat();
    expect(flat.length).toBeGreaterThanOrEqual(2);
    expect(flat.map((f) => f.tool)).toEqual(expect.arrayContaining(['kb.search', 'model.list']));
    expect(flat.every((f) => f.ok)).toBe(true);
  }, 60000);
});
