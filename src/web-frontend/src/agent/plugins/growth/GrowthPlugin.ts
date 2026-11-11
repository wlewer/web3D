/**
 * GrowthPlugin —— 智能体"自我成长"工具（经验沉淀 / 提案阅读）
 * ----------------------------------------------------------------
 * 成长的定义（可验证，不是玄学）：
 *   把"诊断结论 + 根因 + 处置步骤 + 证据"沉淀成经验卡，人工复测通过（verified=1）后
 *   进入 kb.search 的检索范围 —— 下次同类问题直接可用。
 *
 * 硬边界（写在这里，也写在系统提示词里）：
 *   · AI 只能写**未验证**经验（verified 强制 false），验证必须人来做；
 *   · 不准编造证据：evidence 只能来自工具结果，写不出就留空并说明；
 *   · 提案只读：采纳/驳回由人在成长面板操作，AI 不自我采纳、不改代码。
 */
import type { AgentPlugin } from '../../plugin/types';
import type { CommandHandler } from '../../command-bus/types';

const saveLesson: CommandHandler = {
  type: 'growth.saveLesson',
  description:
    '把一条已定位问题的结论沉淀为经验卡（根因 + 处置步骤 + 证据）。' +
    '只在"已经用工具查到事实、并且给出了可复现处置步骤"时调用；' +
    '保存后状态是"待验证"，必须由人工复测通过才算数。' +
    '证据只能写工具真实返回的内容（工具名/接口/关键字段），没有就留空并说明"证据不足"，不得编造。',
  risk: 'write',
  inputSchema: {
    type: 'object',
    required: ['title', 'root_cause'],
    properties: {
      title: { type: 'string', description: '经验标题（一句话说清是什么问题/什么做法）' },
      root_cause: { type: 'string', description: '根因（必须具体，不能写"未知"）' },
      problem: { type: 'string', description: '现象（报错原文/影响范围）' },
      steps: { type: 'array', items: { type: 'string' }, description: '可复现的处置步骤（按顺序）' },
      evidence: { type: 'object', description: '证据：工具名、接口、关键字段值（只能来自工具结果）' },
      fingerprint: { type: 'string', description: '关联问题指纹（check|kind|subject 或异常指纹），没有就留空' },
    },
  },
  execute: async (payload, ctx) => {
    const host = ctx.host;
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'write' };
    try {
      const res = await host.callGateway<any>('/system/agent/lessons', {
        title: String(payload?.title || '').slice(0, 200),
        root_cause: String(payload?.root_cause || '').slice(0, 2000),
        problem: String(payload?.problem || '').slice(0, 4000),
        steps: Array.isArray(payload?.steps) ? payload.steps.slice(0, 12) : [],
        evidence: payload?.evidence && typeof payload.evidence === 'object' ? payload.evidence : {},
        fingerprint: String(payload?.fingerprint || '').slice(0, 300),
        // ★ AI 永远不能自我验证：这里强制 false，验证走人工
        verified: false,
        verify_note: '',
      });
      return { ok: true, data: { id: res?.id, status: 'pending_verification', hint: '已保存为待验证经验，请在「成长 → 经验库」复测后点验证' } };
    } catch (e: any) {
      return { ok: false, error: `保存经验失败：${e?.message || e}`, risk: 'write' };
    }
  },
};

const listProposals: CommandHandler = {
  type: 'growth.proposals',
  description:
    '读取"改进提案"列表（由真实数据生成：重复异常、持续巡检问题、诊断未沉淀、经验未验证、知识缺口）' +
    '以及人工提交的研究想法。每条都带 evidence（数据依据）与 verify_plan（怎么证明有效）。' +
    '用户问"你学到什么了/有什么改进建议/系统哪里该优化"时调用；只读，采纳与否由人决定。',
  risk: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', description: 'draft | accepted | rejected | done，默认全部' },
      refresh: { type: 'boolean', description: '是否先用最新数据重新分析一遍，默认 true' },
      limit: { type: 'number', description: '最多返回条数，默认 20' },
    },
  },
  execute: async (payload, ctx) => {
    const host = ctx.host;
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'read' };
    try {
      const qs = new URLSearchParams();
      if (payload?.status) qs.set('status', String(payload.status));
      if (payload?.refresh !== false) qs.set('refresh', 'true');
      const res = await host.callGateway<any>(`/system/agent/proposals?${qs.toString()}`, undefined, { method: 'GET' });
      const limit = Math.max(1, Math.min(50, Number(payload?.limit) || 20));
      const items = (Array.isArray(res?.proposals) ? res.proposals : []).slice(0, limit);
      return {
        ok: true,
        data: {
          stats: res?.stats || {},
          total: res?.count ?? items.length,
          items: items.map((p: any) => ({
            id: p.id,
            kind: p.kind,
            status: p.status,
            title: p.title,
            summary: p.summary,
            suggestion: p.suggestion,
            verify_plan: p.verify_plan,
            evidence: p.evidence,
            occurrences: p.occurrences,
            last_seen: p.last_seen,
          })),
        },
      };
    } catch (e: any) {
      return { ok: false, error: `读取改进提案失败：${e?.message || e}`, risk: 'read' };
    }
  },
};

export const growthPlugin: AgentPlugin = {
  id: 'growth',
  name: '自我成长（经验库 / 改进提案）',
  version: '0.1.0',
  description: '把定位结论沉淀为可验证经验；读取由真实数据生成的改进提案（人采纳）',
  commands: [saveLesson, listProposals],
};
