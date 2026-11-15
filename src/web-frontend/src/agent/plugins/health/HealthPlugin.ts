/**
 * HealthPlugin —— 平台健康巡检工具（health.issues）
 * ----------------------------------------------------------------
 * 为什么必须有：巡检台（System → 平台健康）和 AI 助手原本是"两间屋"——
 * 巡检能列出 7 条问题，但模型完全看不到，用户只能复制粘贴过来问。
 * 本工具把「只读巡检结果」直接交给模型，形成最小闭环：
 *   巡检发现问题 → 用户在问题行点「AI 诊断」→ 模型调 health.issues 取证 → 给出定位与处置建议。
 *
 * 只读：走 GET /system/health/checks?persist=false（预览态，不写历史、不触碰任何业务数据）。
 */
import type { AgentPlugin } from '../../plugin/types';
import type { CommandHandler, CommandContext } from '../../command-bus/types';
import type { Host } from '../../host/types';

function hostOf(ctx: CommandContext): Host | undefined {
  return ctx.host;
}

interface IssueLite {
  severity?: string;
  kind?: string;
  scope?: string;
  subject?: string;
  detail?: string;
  action?: string;
  silenced?: boolean;
  silence_until?: string;
  inhibited_by?: string;
}

const healthIssues: CommandHandler = {
  type: 'health.issues',
  description:
    '读取平台健康巡检的当前结果（只读）：状态红/黄/绿、高/中/低问题数、以及每条问题的 ' +
    'type(类型)/subject(对象)/detail(详情)。用户问「平台有什么问题/为什么红/这条问题怎么修」时必须先调用本工具，' +
    '回答要引用工具返回的 kind 与 subject，不要凭记忆编造。可选 kind 参数只看某一类问题。',
  risk: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', description: '只看某一类问题（如 collision_walk_disabled、tsc_error）' },
      limit: { type: 'number', description: '最多返回多少条问题，默认 20' },
    },
  },
  execute: async (payload, ctx) => {
    const host = hostOf(ctx);
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'read' };
    try {
      // ★ 必须显式 GET：宿主 callGateway 默认 POST，而巡检接口只接受 GET（实测 405）
      const rep = await host.callGateway<any>('/system/health/checks?persist=false', undefined, { method: 'GET' });
      let issues: IssueLite[] = Array.isArray(rep?.issues) ? rep.issues : [];
      if (payload?.kind) issues = issues.filter((i) => i.kind === payload.kind);
      const limit = Math.max(1, Math.min(100, Number(payload?.limit) || 20));
      return {
        ok: true,
        data: {
          status: rep?.status,
          counts: rep?.counts,
          checked_at: rep?.ts,
          duration_ms: rep?.duration_ms,
          // 如实披露：默认不全量，源码级检查被跳过；预览数据可能不是刚刚
          skipped_full: rep?.skipped_full ?? [],
          data_age_s: rep?.stale_age_s ?? 0,
          total_issues: issues.length,
          // 规则层自证：哪些被静默/抑制、为什么不计入状态色
          rules: rep?.rules ?? { silenced: 0, inhibited: 0, suppressed: 0 },
          issues: issues.slice(0, limit).map((i) => ({
            severity: i.severity,
            kind: i.kind,
            scope: i.scope,
            subject: i.subject,
            detail: String(i.detail || '').slice(0, 300),
            action: i.action,
            silenced: Boolean(i.silenced),
            silence_until: i.silence_until,
            inhibited_by: i.inhibited_by,
          })),
          truncated: issues.length > limit,
        },
      };
    } catch (e: any) {
      return { ok: false, error: `读取巡检结果失败：${e?.message || e}`, risk: 'read' };
    }
  },
};

const healthDiagnoses: CommandHandler = {
  type: 'health.diagnoses',
  description: '查询某个问题（按指纹 check|kind|subject）历史诊断卡：summary/root_cause/actions/confidence/created_at。'
    + '回答"这条问题以前怎么判断的/按什么流程处理的"之前必须先调用本工具。',
  risk: 'read',
  inputSchema: {
    type: 'object',
    required: ['fingerprint'],
    properties: {
      fingerprint: { type: 'string', description: '问题指纹 check|kind|subject' },
      limit: { type: 'number', description: '最多返回条数，默认 5' },
    },
  },
  execute: async (payload, ctx) => {
    const host = ctx.host;
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'read' };
    try {
      const qs = new URLSearchParams({ fingerprint: String(payload?.fingerprint || ''), limit: String(payload?.limit ?? 5) });
      const res = await host.callGateway<any>(`/system/health/diagnoses?${qs.toString()}`, undefined, { method: 'GET' });
      return { ok: true, data: { items: res?.items || [] } };
    } catch (e: any) {
      return { ok: false, error: `查询诊断卡失败：${e?.message || e}`, risk: 'read' };
    }
  },
};

const saveDiagnosis: CommandHandler = {
  type: 'health.saveDiagnosis',
  description: '把本次诊断结论存成"诊断卡"（按问题指纹留存，可在巡检台回看）。'
    + '当用户要求"记录下来/存档/保存结论"，或提示词明确要求存档时调用。只写结论摘要与建议步骤，不要写入密钥/大段原文。',
  risk: 'write',
  inputSchema: {
    type: 'object',
    required: ['fingerprint', 'summary'],
    // 允许模型多带几个描述性字段（title/source 等）：这些不是危险参数，没必要因未知字段整单拒绝
    additionalProperties: true,
    properties: {
      fingerprint: { type: 'string', description: 'check|kind|subject' },
      summary: { type: 'string', description: '结论摘要（≤2000 字）' },
      root_cause: { type: 'string', description: '可能原因' },
      actions: { type: 'array', items: { type: 'string' }, description: '建议处理步骤（≤10 条）' },
      confidence: { type: 'string', description: 'high | medium | low' },
      kind: { type: 'string' }, subject: { type: 'string' }, check_name: { type: 'string' },
    },
  },
  execute: async (payload, ctx) => {
    const host = ctx.host;
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'write' };
    try {
      const res = await host.callGateway<any>('/system/health/diagnoses', {
        fingerprint: payload.fingerprint,
        summary: payload.summary,
        root_cause: payload.root_cause || '',
        actions: Array.isArray(payload.actions) ? payload.actions : [],
        confidence: payload.confidence || 'medium',
        kind: payload.kind || '',
        subject: payload.subject || '',
        check_name: payload.check_name || '',
        source: 'ai',
      });
      return { ok: true, data: res };
    } catch (e: any) {
      return { ok: false, error: `保存诊断卡失败：${e?.message || e}`, risk: 'write' };
    }
  },
};


const silenceIssue: CommandHandler = {
  type: 'health.silence',
  description: '按"问题类型(kind)"或"具体指纹(check|kind|subject)"静默巡检问题（降噪，不隐藏）。'
    + '必须带到期时间（1~720 小时，默认 24），并写理由（会进规则历史）。'
    + '只有当用户明确要求"静默/别再提醒/先压一压"时才调用；不得自行决定静默。'
    + '静默后问题仍会出现在列表里，只是不计状态色、不触发告警，到期自动恢复。',
  risk: 'write',
  inputSchema: {
    type: 'object',
    required: ['target_type', 'target'],
    additionalProperties: true,
    properties: {
      target_type: { type: 'string', description: 'kind | fingerprint' },
      target: { type: 'string', description: 'kind 值（如 collision_walk_disabled）或指纹 check|kind|subject' },
      hours: { type: 'number', description: '静默时长（1~720），默认 24' },
      reason: { type: 'string', description: '理由（会记入规则历史）' },
    },
  },
  execute: async (payload, ctx) => {
    const host = ctx.host;
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'write' };
    const hour = Math.max(1, Math.min(720, Number(payload?.hours) || 24));
    try {
      const res = await host.callGateway<any>('/system/health/silences', {
        target_type: String(payload?.target_type || 'kind'),
        target: String(payload?.target || ''),
        hours: hour,
        reason: String(payload?.reason || 'AI 建议静默'),
      });
      return { ok: true, data: res };
    } catch (e: any) {
      return { ok: false, error: `静默失败：${e?.message || e}`, risk: 'write' };
    }
  },
};

export const healthPlugin: AgentPlugin = {
  id: 'health',
  name: '平台健康巡检（health.issues / 诊断卡）',
  version: '0.2.0',
  description: '把只读巡检结果交给智能体，支持按问题类型过滤；并把诊断结论按指纹留存为诊断卡',
  commands: [healthIssues, healthDiagnoses, saveDiagnosis, silenceIssue],
};
