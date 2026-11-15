/**
 * ErrorPlugin —— 运行时异常查询（error.recent，前端 + 后端）
 * ----------------------------------------------------------------
 * 巡检抓不到"运行时故障"。本工具让模型能查最近的异常（按指纹归并的条数/路由/消息/来源），
 * 包括：前端白屏/组件炸/未捕获 Promise、后端未捕获异常/5xx/无人 await 的任务异常。
 * 只读：GET /system/errors（admin），不修改任何状态。
 */
import type { AgentPlugin } from '../../plugin/types';
import type { CommandHandler } from '../../command-bus/types';

const errorRecent: CommandHandler = {
  type: 'error.recent',
  description:
    '查询运行时异常（近 N 小时，按指纹归并，来源含前端与后端）：source(前端/后端)/kind(类型)/message(消息)/'
    + 'route(页面或接口路径)/count(次数)/last_seen。'
    + '用户问「有没有报错、最近出什么问题、某页面白屏、某接口 500」时必须先调用本工具，并引用返回的 route 与 message；'
    + '没有记录就如实说"近期没有采集到运行时异常"。',
  risk: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      hours: { type: 'number', description: '回看小时数，默认 24' },
      kind: { type: 'string', description: '只看某类：error | unhandledrejection | resource | api' },
      limit: { type: 'number', description: '最多返回条数，默认 10' },
    },
  },
  execute: async (payload, ctx) => {
    const host = ctx.host;
    if (!host) return { ok: false, error: '宿主未注入 host 上下文', risk: 'read' };
    try {
      const hours = Math.max(1, Math.min(168, Number(payload?.hours) || 24));
      const limit = Math.max(1, Math.min(50, Number(payload?.limit) || 10));
      const qs = new URLSearchParams({ hours: String(hours), limit: String(limit) });
      if (payload?.kind) qs.set('kind', String(payload.kind));
      const res = await host.callGateway<any>(`/system/errors?${qs.toString()}`, undefined, { method: 'GET' });
      const items = Array.isArray(res?.items) ? res.items : [];
      return {
        ok: true,
        data: {
          hours,
          total: res?.count ?? items.length,
          items: items.map((it: any) => ({
            source: it.source || 'frontend',
            kind: it.kind,
            message: String(it.message || '').slice(0, 200),
            route: it.route,
            count: it.count,
            status: it.status,
            last_seen: it.last_seen,
          })),
        },
      };
    } catch (e: any) {
      return { ok: false, error: `查询前端异常失败：${e?.message || e}`, risk: 'read' };
    }
  },
};

export const errorPlugin: AgentPlugin = {
  id: 'errors',
  name: '前端异常（error.recent）',
  version: '0.1.0',
  description: '读取指纹归并后的前端运行时异常，补上巡检抓不到的"当场故障"',
  commands: [errorRecent],
};
