import { describe, it, expect, vi, afterEach } from 'vitest';
import { defaultAnnotationApiAdapter } from './annotationAdapter';

/**
 * ★ P0-7：保存乐观锁闭环 —— 后端返回 409 时，适配器必须把 server_version 透传给调用方，
 * 以便编辑器弹出「已被他人更新」并可「以我的为准 / 重新载入」决策（E2E-5 冲突可见）。
 */
describe('annotationAdapter · 保存乐观锁 409 透传（P0-7）', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('409 时抛出带 status 与 serverVersion 的错误', async () => {
    const adapter = defaultAnnotationApiAdapter;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'conflict', message: '标注已被他人更新', server_version: '2026-09-11T10:00:00Z' }),
      })) as any,
    );

    let thrown: any = null;
    try {
      await adapter.saveAnnotations('model-1', [{ id: 'a1' }], 'tok', '2026-09-11T09:00:00Z');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).not.toBeNull();
    expect(thrown.status).toBe(409);
    expect(thrown.serverVersion).toBe('2026-09-11T10:00:00Z');
  });

  it('200 成功时返回最新版本基线（供下次 CAS 比对）', async () => {
    const adapter = defaultAnnotationApiAdapter;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ success: true, total: 1, data: [{ id: 'a1' }], version: '2026-09-11T10:00:01Z' }),
      })) as any,
    );

    const res = await adapter.saveAnnotations('model-1', [{ id: 'a1' }], 'tok', null);
    expect(res.items).toHaveLength(1);
    expect(res.version).toBe('2026-09-11T10:00:01Z');
  });
});
