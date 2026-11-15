/**
 * health.issues 工具测试（巡检 ↔ 智能体 最小闭环）
 * 验证：① 真的走宿主网关 GET /system/health/checks?persist=false；
 *      ② 如实透传 status/counts/skipped_full/数据年龄；
 *      ③ kind 过滤与 limit 生效、detail 截断；
 *      ④ 无 host 时明确报错而不是编造数据。
 */
import { describe, it, expect } from 'vitest';
import { healthPlugin } from '../plugins/health/HealthPlugin';
import { CommandBus } from '../command-bus/CommandBus';
import type { Host } from '../host/types';

const rep = {
  status: 'yellow',
  counts: { total: 3, high: 0, medium: 1, low: 2 },
  ts: '2026-11-11 16:32:29',
  duration_ms: 1308,
  skipped_full: ['route_shadow', 'api_contract'],
  stale_age_s: 12,
  rules: { silenced: 1, inhibited: 0, suppressed: 1 },
  issues: [
    { severity: 'medium', kind: 'lod_missing', silenced: true, silence_until: '2026-11-12 00:00:00', scope: 'media', subject: 'A.sog', detail: 'x'.repeat(500) },
    { severity: 'low', kind: 'collision_walk_disabled', scope: 'media', subject: '展厅甲', detail: '不开放行走' },
    { severity: 'low', kind: 'collision_walk_disabled', scope: 'media', subject: '展厅乙', detail: '不开放行走' },
  ],
};

function makeHost(paths: string[], methods: string[] = []): Host {
  return {
    id: 'test',
    mountPoint: '/test',
    callGateway: async <T,>(path: string, _body?: unknown, opts?: { method?: string }) => {
      paths.push(path);
      methods.push(opts?.method || 'POST');
      return rep as unknown as T;
    },
    getContext: () => ({}),
  };
}

describe('health.issues', () => {
  it('走网关取预览态巡检结果，并如实披露跳项与数据年龄', async () => {
    const paths: string[] = [];
    const methods: string[] = [];
    const bus = new CommandBus();
    bus.setHost(makeHost(paths, methods));
    healthPlugin.commands!.forEach((c) => bus.register(c));

    const r = await bus.dispatch('health.issues', {});
    expect(r.ok).toBe(true);
    const d = r.data as any;
    expect(paths[0]).toContain('/system/health/checks');
    expect(paths[0]).toContain('persist=false'); // 只读预览：不写历史
    expect(methods[0]).toBe('GET'); // 巡检接口只接受 GET（默认 POST 会 405）
    expect(d.status).toBe('yellow');
    expect(d.counts.total).toBe(3);
    expect(d.skipped_full).toHaveLength(2);
    expect(d.data_age_s).toBe(12);
    expect(d.issues[0].detail.length).toBe(300); // detail 截断
    expect(d.issues[0].silenced).toBe(true);      // 静默状态如实透传（模型不能把静默项当活跃问题）
    expect(d.rules.silenced).toBe(1);
  });

  it('kind 过滤 + limit 生效', async () => {
    const bus = new CommandBus();
    bus.setHost(makeHost([]));
    healthPlugin.commands!.forEach((c) => bus.register(c));

    const r = await bus.dispatch('health.issues', { kind: 'collision_walk_disabled', limit: 1 });
    const d = r.data as any;
    expect(d.total_issues).toBe(2);
    expect(d.issues).toHaveLength(1);
    expect(d.truncated).toBe(true);
  });

  it('无 host 时明确失败，绝不伪造数据', async () => {
    const bus = new CommandBus();
    healthPlugin.commands!.forEach((c) => bus.register(c));
    const r = await bus.dispatch('health.issues', {});
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('host');
  });
});

describe('诊断卡（health.diagnoses / health.saveDiagnosis）', () => {
  const calls: any[] = [];
  const host: Host = {
    id: 't', mountPoint: '/t',
    callGateway: async <T,>(path: string, body?: unknown, opts?: { method?: string }) => {
      calls.push({ path, body, method: opts?.method || 'POST' });
      if (path.startsWith('/system/health/diagnoses?')) {
        return { items: [{ id: 1, summary: '结论A', actions: ['步骤1'], confidence: 'high' }] } as unknown as T;
      }
      return { ok: true, card: { id: 9 } } as unknown as T;
    },
    getContext: () => ({}),
  };

  it('health.diagnoses 用 GET + fingerprint 查询', async () => {
    calls.length = 0;
    const bus = new CommandBus();
    bus.setHost(host);
    healthPlugin.commands!.forEach((c) => bus.register(c));

    const r = await bus.dispatch('health.diagnoses', { fingerprint: 'a|b|c' });
    expect(r.ok).toBe(true);
    expect((r.data as any).items[0].summary).toBe('结论A');
    expect(calls[0].path).toContain('fingerprint=a%7Cb%7Cc');
    expect(calls[0].method).toBe('GET');
  });

  it('health.saveDiagnosis 提交结论且带 source=ai', async () => {
    calls.length = 0;
    const bus = new CommandBus();
    bus.setHost(host);
    healthPlugin.commands!.forEach((c) => bus.register(c));

    const r = await bus.dispatch('health.saveDiagnosis', {
      fingerprint: 'a|b|c', summary: '结论', root_cause: '原因', actions: ['1', '2'], confidence: 'high',
    });
    expect(r.ok).toBe(true);
    const body = calls[0].body as any;
    expect(calls[0].path).toBe('/system/health/diagnoses');
    expect(body.source).toBe('ai');
    expect(body.actions).toEqual(['1', '2']);
  });

  it('无 host 时明确失败', async () => {
    const bus = new CommandBus();
    healthPlugin.commands!.forEach((c) => bus.register(c));
    const r = await bus.dispatch('health.saveDiagnosis', { fingerprint: 'a', summary: 's' });
    expect(r.ok).toBe(false);
  });
});

describe('health.silence（AI 提议静默）', () => {
  it('提交 kind/hour/reason，且夹取时长上限', async () => {
    const calls: any[] = [];
    const host: Host = {
      id: 't', mountPoint: '/t',
      callGateway: async <T,>(path: string, body?: unknown) => {
        calls.push({ path, body });
        return { ok: true, rule: { id: 9 } } as unknown as T;
      },
      getContext: () => ({}),
    };
    const bus = new CommandBus();
    bus.setHost(host);
    healthPlugin.commands!.forEach((c) => bus.register(c));

    const r = await bus.dispatch('health.silence', {
      target_type: 'kind', target: 'collision_walk_disabled', hours: 9999, reason: '已决策不开放',
    });
    expect(r.ok).toBe(true);
    const body = calls[0].body as any;
    expect(calls[0].path).toBe('/system/health/silences');
    expect(body.hours).toBe(720);          // 上限 30 天
    expect(body.reason).toContain('已决策');
  });

  it('无 host 时明确失败', async () => {
    const bus = new CommandBus();
    healthPlugin.commands!.forEach((c) => bus.register(c));
    const r = await bus.dispatch('health.silence', { target_type: 'kind', target: 'x' });
    expect(r.ok).toBe(false);
  });
});
