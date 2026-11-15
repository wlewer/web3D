/**
 * CatalogPlugin —— 资产域只读工具（model.list / model.stats）
 * ----------------------------------------------------------------
 * 只读优先：先让智能体能"看见真实资产"，再谈写操作。
 * 返回**精简投影**（不把整表灌进上下文），并标注分页与总数。
 */
import type { AgentPlugin } from '../../plugin/types';
import type { CommandHandler, CommandContext } from '../../command-bus/types';
import type { Host } from '../../host/types';

function hostOf(ctx: CommandContext): Host | undefined {
  return (ctx as CommandContext & { host?: Host }).host;
}

const SUMMARY_FIELDS = [
  'id', 'name', 'status', 'category', 'format', 'file_size', 'polygon_count',
  'show_in_gallery', 'show_in_mobile', 'mobile_visible', 'has_collision', 'has_streaming',
] as const;

function pick(o: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of SUMMARY_FIELDS) if (o && o[k] !== undefined) out[k] = o[k];
  return out;
}

function qs(params: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.join('&');
}

const modelList: CommandHandler = {
  type: 'model.list',
  description:
    '列出后台模型库（可按 status/name/category 过滤、分页），返回精简字段与总数。' +
    '回答"有哪些模型/多少待审/画廊里有几个"这类问题必须先调用本工具，不得凭记忆。',
  risk: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', description: '状态：approved/pending/rejected/disabled（可选）' },
      name: { type: 'string', description: '名称模糊匹配（可选）' },
      category: { type: 'string', description: '分类（可选）' },
      page: { type: 'number', description: '页码，默认 1' },
      page_size: { type: 'number', description: '每页条数，默认 10（最大 50）' },
    },
  },
  execute: async (p, ctx) => {
    const host = hostOf(ctx);
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'read' };
    try {
      const query = qs({
        page: p?.page ?? 1,
        page_size: Math.min(Number(p?.page_size) || 10, 50),
        status: p?.status,
        name: p?.name,
        category: p?.category,
      });
      const res: any = await host.callGateway(`/models?${query}`, undefined, { method: 'GET' });
      const raw = res?.data ?? res?.items ?? [];
      const items = Array.isArray(raw) ? raw.map(pick) : [];
      return {
        ok: true,
        data: {
          total: res?.total ?? items.length,
          page: res?.page ?? 1,
          page_size: res?.page_size ?? items.length,
          items,
        },
      };
    } catch (e: any) {
      return { ok: false, error: `模型列表读取失败：${e?.message || e}`, risk: 'read' };
    }
  },
};

const modelStats: CommandHandler = {
  type: 'model.stats',
  description: '模型库统计（总数与各维度分布）。回答"一共多少模型/格式分布"等统计问题必须先调用。',
  risk: 'read',
  inputSchema: { type: 'object', properties: {} },
  execute: async (_p, ctx) => {
    const host = hostOf(ctx);
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'read' };
    try {
      const res = await host.callGateway('/models/stats', undefined, { method: 'GET' });
      return { ok: true, data: res };
    } catch (e: any) {
      return { ok: false, error: `模型统计读取失败：${e?.message || e}`, risk: 'read' };
    }
  },
};

const VIS_FIELDS = ['show_in_gallery', 'show_in_mobile', 'mobile_visible', 'show_on_homepage'];

const setVisibility: CommandHandler = {
  type: 'model.setVisibility',
  description:
    '批量设置模型可见性（画廊/手机端/首页开关）。**两步走**：先 confirm=false（默认）预览 from→to 并把清单给用户看；' +
    '用户明确同意后，再用 confirm=true 调一次执行。一次最多 50 个。',
  risk: 'write',
  inputSchema: {
    type: 'object',
    required: ['ids', 'field'],
    properties: {
      ids: { type: 'array', items: { type: 'string' }, description: '模型 ID 列表（最多 50）' },
      field: { type: 'string', enum: VIS_FIELDS, description: '要改的可见性字段' },
      value: { type: 'boolean', description: '目标值，默认 true' },
      confirm: { type: 'boolean', description: '用户已确认才传 true（否则只预览）' },
    },
  },
  execute: async (p, ctx) => {
    const host = hostOf(ctx);
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'write' };
    const ids = Array.isArray(p?.ids) ? p.ids.slice(0, 50) : [];
    if (!ids.length) return { ok: false, error: 'ids 不能为空', risk: 'write' };
    const apply = p?.confirm === true || ctx.confirmed === true;
    try {
      const res: any = await host.callGateway('/models/batch-visibility', {
        ids,
        field: p.field,
        value: p.value !== false,
        dry_run: !apply,
      }, { method: 'POST' });
      if (!apply) {
        return { ok: true, data: { ...res, needs_confirm: true, hint: '以上为预览；用户确认后再调用一次并传 confirm=true' } };
      }
      return { ok: true, data: res };
    } catch (e: any) {
      return { ok: false, error: `批量可见性设置失败：${e?.message || e}`, risk: 'write' };
    }
  },
};

const reviewDecide: CommandHandler = {
  type: 'review.decide',
  description:
    '审核单个模型：通过(approve)或驳回(reject，需原因)。**destructive**：执行前会弹确认卡。' +
    '通过前后端会校验必填项（缺项会 400 并说明原因）。',
  risk: 'destructive',
  inputSchema: {
    type: 'object',
    required: ['id', 'decision'],
    properties: {
      id: { type: 'string', description: '模型 ID' },
      decision: { type: 'string', enum: ['approve', 'reject'] },
      reason: { type: 'string', description: '驳回原因（reject 时强烈建议填写）' },
    },
  },
  execute: async (p, ctx) => {
    const host = hostOf(ctx);
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'destructive' };
    if (!p?.id || !p?.decision) return { ok: false, error: 'id/decision 必填', risk: 'destructive' };
    try {
      const body = {
        status: p.decision === 'approve' ? 'approved' : 'rejected',
        rejection_reason: p.reason || null,
      };
      const res = await host.callGateway(`/models/${encodeURIComponent(p.id)}/review`, body, { method: 'POST' });
      return { ok: true, data: { id: p.id, decision: p.decision, result: res } };
    } catch (e: any) {
      return { ok: false, error: `审核失败：${e?.message || e}`, risk: 'destructive' };
    }
  },
};

export const catalogPlugin: AgentPlugin = {
  id: 'catalog',
  name: '资产域（只读）',
  version: '0.1.0',
  description: '模型库只读查询：列表与统计（写操作在 P2 后续单独引入，必须带确认）',
  commands: [modelList, modelStats, setVisibility, reviewDecide],
};
