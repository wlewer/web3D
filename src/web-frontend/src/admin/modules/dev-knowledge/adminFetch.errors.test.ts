// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminFetch } from '@/admin/core/utils/adminFetch';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); localStorage.clear(); });

describe('后台接口地址', () => {
  it('后端端口根地址自动补 /api/v1', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'http://localhost:8000/');
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"projects":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await adminFetch('/dev-knowledge/projects');
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:8000/api/v1/dev-knowledge/projects', expect.any(Object));
  });

  it('运行时已配置 /api/v1 时不重复拼接', async () => {
    localStorage.setItem('web3d_api_base', 'https://api.example.com/api/v1/');
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"projects":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await adminFetch('/dev-knowledge/projects');
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.com/api/v1/dev-knowledge/projects', expect.any(Object));
  });
});

describe('后台接口错误可读性', () => {
  it('把闭环门禁的结构化 detail 转成可操作中文，而不是 [object Object]', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      detail: { message: '闭环门禁未通过', errors: ['请填写最终技术决策', '至少需要一条通过（passed）的验证证据'] },
    }), { status: 422, headers: { 'Content-Type': 'application/json' } })));
    await expect(adminFetch('/dev-knowledge/items/i-1/stage', { method: 'POST' })).rejects.toThrow(
      '闭环门禁未通过: 请填写最终技术决策；至少需要一条通过（passed）的验证证据',
    );
  });

  it('保留普通字符串错误', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: '回退阶段必须填写原因' }), {
      status: 422, headers: { 'Content-Type': 'application/json' },
    })));
    await expect(adminFetch('/dev-knowledge/items/i-1/stage', { method: 'POST' })).rejects.toThrow('回退阶段必须填写原因');
  });
});
