/** CatalogPlugin 测试：只读工具必须走 GET、带分页参数、返回精简投影 */
import { describe, it, expect } from 'vitest';
import { CommandBus } from '../command-bus/CommandBus';
import { catalogPlugin } from '../plugins/catalog';
import type { Host } from '../host/types';

function fakeHost(capture: { path?: string; method?: string; body?: unknown }): Host {
  return {
    id: 'test',
    mountPoint: '/',
    async callGateway(path: string, body?: unknown, opts?: { method?: string }) {
      capture.path = path; capture.method = opts?.method; capture.body = body;
      if (path.startsWith('/models/stats')) return { total: 281, by_status: { approved: 281 } };
      if (path.startsWith('/models/batch-visibility')) {
        const b: any = body || {};
        return { dry_run: !!b.dry_run, matched: (b.ids || []).length,
                 changed: b.dry_run ? 0 : (b.ids || []).length, field: b.field, preview: [] };
      }
      return {
        data: [
          { id: 'm1', name: '青瓷', status: 'approved', base_url: 'SECRET?', extra: 'x' },
          { id: 'm2', name: '白鹇', status: 'pending' },
        ],
        total: 2, page: 1, page_size: 10,
      };
    },
    getContext: () => ({}),
  } as Host;
}

describe('CatalogPlugin（只读）', () => {
  it('model.list 走 GET、带分页参数、剔除多余字段', async () => {
    const bus = new CommandBus();
    catalogPlugin.commands!.forEach((c) => bus.register(c));
    const cap: any = {};
    const r = await bus.dispatch('model.list', { page: 2, page_size: 20, status: 'approved' },
      { host: fakeHost(cap) } as any);
    expect(r.ok).toBe(true);
    expect(cap.method).toBe('GET');
    expect(cap.path).toContain('/models?');
    expect(cap.path).toContain('page=2');
    expect(cap.path).toContain('page_size=20');
    expect(cap.path).toContain('status=approved');
    const data = r.data as any;
    expect(data.total).toBe(2);
    expect(data.items[0]).not.toHaveProperty('base_url');   // 精简投影
    expect(data.items[0]).not.toHaveProperty('extra');
    expect(data.items[0].name).toBe('青瓷');
  });

  it('model.stats 走 GET /models/stats', async () => {
    const bus = new CommandBus();
    catalogPlugin.commands!.forEach((c) => bus.register(c));
    const cap: any = {};
    const r = await bus.dispatch('model.stats', {}, { host: fakeHost(cap) } as any);
    expect(r.ok).toBe(true);
    expect(cap.method).toBe('GET');
    expect(cap.path).toBe('/models/stats');
  });

  it('model.setVisibility 默认 dry_run（先预览），confirm 才真写', async () => {
    const bus = new CommandBus();
    catalogPlugin.commands!.forEach((c) => bus.register(c));
    const cap: any = {};

    const r1 = await bus.dispatch('model.setVisibility',
      { ids: ['a', 'b'], field: 'show_in_gallery' }, { host: fakeHost(cap) } as any);
    expect(r1.ok).toBe(true);
    expect(cap.method).toBe('POST');
    expect(cap.body.dry_run).toBe(true);
    expect((r1.data as any).needs_confirm).toBe(true);

    const r2 = await bus.dispatch('model.setVisibility',
      { ids: ['a', 'b'], field: 'show_in_gallery', confirm: true }, { host: fakeHost(cap) } as any);
    expect(r2.ok).toBe(true);
    expect(cap.body.dry_run).toBe(false);
    expect((r2.data as any).changed).toBe(2);
  });
});

describe('审核工具 review.decide', () => {
  it('approve/reject 映射到 status 且为 destructive', async () => {
    const bus = new CommandBus();
    catalogPlugin.commands!.forEach((c) => bus.register(c));
    const cap: any = {};
    const host: any = {
      id: 't', mountPoint: '/',
      async callGateway(path: string, body?: unknown, opts?: any) { cap.path = path; cap.body = body; cap.method = opts?.method; return { id: 'x' }; },
      getContext: () => ({}),
    };
    const r1 = await bus.dispatch('review.decide', { id: 'm1', decision: 'approve' }, { host, confirmed: true } as any);
    expect(r1.ok).toBe(true);
    expect(cap.path).toBe('/models/m1/review');
    expect(cap.body.status).toBe('approved');
    const r2 = await bus.dispatch('review.decide', { id: 'm2', decision: 'reject', reason: '缺封面' }, { host, confirmed: true } as any);
    expect(r2.ok).toBe(true);
    expect(cap.body.status).toBe('rejected');
    expect(cap.body.rejection_reason).toBe('缺封面');
  });
});
