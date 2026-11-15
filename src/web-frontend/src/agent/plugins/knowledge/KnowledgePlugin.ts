/**
 * KnowledgePlugin —— 领域知识卡检索工具（kb.search）
 * ----------------------------------------------------------------
 * 为什么是工具而不是"塞进提示词"：知识卡会增长，全塞进 system prompt 既贵又易被忽略；
 * 做成工具后，模型在**需要时**检索，并在回答里按 source 引用 —— 这是"不胡编"的关键一环。
 */
import type { AgentPlugin } from '../../plugin/types';
import type { CommandHandler, CommandContext } from '../../command-bus/types';
import type { Host } from '../../host/types';

function hostOf(ctx: CommandContext): Host | undefined {
  return (ctx as CommandContext & { host?: Host }).host;
}

const kbSearch: CommandHandler = {
  type: 'kb.search',
  description:
    '检索本系统知识卡，分两类：① 3D/4D 领域结论（LOD 分块与成本、碰撞体素化、3DGS 朝向与机位、单位与行走门槛、巡检口径）；' +
    '② 系统地图（模型资产/生成/场景/平台健康/AI 管理/引擎模板/手机端/系统管理/看板 的页面路由、数据表、接口前缀）。' +
    '用户问"这个功能在哪、对应哪张表、调用哪个接口、这块有什么约定"时，必须先调用本工具，并在回答中引用返回的 source；未命中就明确说"未查到"，不要凭记忆作答。',
  risk: 'read',
  inputSchema: {
    type: 'object',
    required: ['q'],
    properties: {
      q: { type: 'string', description: '检索关键词，如：LOD 分块 多大 / 碰撞 走不动 / 模型 倒立 / 尺寸 门槛' },
      limit: { type: 'number', description: '返回条数，默认 3' },
    },
  },
  execute: async (payload, ctx) => {
    const host = hostOf(ctx);
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'read' };
    try {
      const res = await host.callGateway<unknown>('/system/agent/knowledge/search', {
        q: payload.q,
        limit: payload.limit ?? 3,
      });
      return { ok: true, data: res };
    } catch (e: any) {
      return { ok: false, error: `知识检索失败：${e?.message || e}`, risk: 'read' };
    }
  },
};

export const knowledgePlugin: AgentPlugin = {
  id: 'knowledge',
  name: '领域知识卡（kb.search）',
  version: '0.1.0',
  description: '把 3D/4D 项目私有结论做成可检索、可引用的知识卡，供智能体按需取证',
  commands: [kbSearch],
};
