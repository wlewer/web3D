/**
 * 前端异常采集 & error.recent 工具测试
 * 守住：① 同指纹 60s 去重（错误风暴不打满网络）；② 上报失败绝不影响业务；
 *      ③ 只报摘要（不带上报端不需要的本地字段）；④ 工具无 host 时明确失败。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  reportError, flush, installErrorReporter, __resetErrorReporterForTest,
} from '../../core/errors/errorReporter';
import { errorPlugin } from '../plugins/errors/ErrorPlugin';
import { CommandBus } from '../command-bus/CommandBus';
import type { Host } from '../host/types';

const calls: any[] = [];

function mockFetch(impl?: (url: string, init: any) => Promise<any>) {
  calls.length = 0;
  (globalThis as any).fetch = vi.fn(async (url: string, init: any) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (impl) return impl(url, init);
    return { ok: true, status: 200 };
  });
}

beforeEach(() => {
  __resetErrorReporterForTest();
  // 模拟浏览器环境
  (globalThis as any).window = globalThis;
  (globalThis as any).document = { visibilityState: 'visible', addEventListener: () => undefined };
  (globalThis as any).addEventListener = () => undefined;
  (globalThis as any).location = { pathname: '/admin/ai/assistant', hash: '', search: '' };
  (globalThis as any).localStorage = { getItem: () => 'tok' };
});

afterEach(() => {
  __resetErrorReporterForTest();
  vi.restoreAllMocks();
});

describe('errorReporter', () => {
  it('同指纹 60s 内只报一次，且只上报摘要字段', async () => {
    mockFetch();
    reportError('error', new Error('Cannot read properties of null'));
    reportError('error', new Error('Cannot read properties of null'));
    await flush();
    expect(calls.length).toBe(1);
    const item = calls[0].body.items[0];
    expect(item.message).toContain('Cannot read properties of null');
    expect(item.route).toBe('/admin/ai/assistant');
    expect(item.ts).toBeUndefined(); // 本地去重字段不上报
    expect(calls[0].url).toContain('/system/errors/report');
  });

  it('不同消息会分别上报', async () => {
    mockFetch();
    reportError('error', new Error('A'));
    reportError('unhandledrejection', new Error('B'));
    await flush();
    expect(calls[0].body.items.length).toBe(2);
  });

  it('上报失败不抛错（采集不能影响业务）', async () => {
    mockFetch(async () => { throw new Error('network down'); });
    reportError('error', new Error('boom'));
    await expect(flush()).resolves.toBeUndefined();
  });

  it('install 幂等：重复安装不会重复监听', () => {
    let adds = 0;
    (globalThis as any).addEventListener = () => { adds += 1; };
    installErrorReporter();
    const afterFirst = adds;      // error + unhandledrejection + pagehide
    installErrorReporter();       // 第二次必须是 no-op
    expect(afterFirst).toBeGreaterThan(0);
    expect(adds).toBe(afterFirst);
  });
});

describe('error.recent 工具', () => {
  const fakeHost: Host = {
    id: 't',
    mountPoint: '/t',
    callGateway: async <T,>(path: string, _b?: unknown, _o?: unknown) => {
      expect(path).toContain('/system/errors?');
      expect(path).toContain('hours=24');
      return {
        count: 1,
        items: [{
          fingerprint: 'fp1', kind: 'error', message: 'boom', route: '/admin/x',
          count: 3, status: 'open', last_seen: '2026-11-11 09:00:00',
        }],
      } as unknown as T;
    },
    getContext: () => ({}),
  };

  it('读取异常列表并投影字段', async () => {
    const bus = new CommandBus();
    bus.setHost(fakeHost);
    errorPlugin.commands!.forEach((c) => bus.register(c));
    const r = await bus.dispatch('error.recent', {});
    expect(r.ok).toBe(true);
    const d = r.data as any;
    expect(d.items[0]).toMatchObject({ kind: 'error', route: '/admin/x', count: 3 });
  });

  it('无 host 时明确失败，不伪造数据', async () => {
    const bus = new CommandBus();
    errorPlugin.commands!.forEach((c) => bus.register(c));
    const r = await bus.dispatch('error.recent', {});
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('host');
  });
});

describe('开发期 HMR 噪声过滤', () => {
  it('DEV 下忽略 hooks 顺序错误（热更产物），但普通错误照常上报', async () => {
    mockFetch();
    __resetErrorReporterForTest();
    reportError('error', new Error('Rendered more hooks than during the previous render.'));
    reportError('error', new Error('真实业务报错'));
    await flush();
    const msgs = (calls[0]?.body?.items || []).map((i: any) => i.message);
    expect(msgs.some((m: string) => m.includes('真实业务报错'))).toBe(true);
    expect(msgs.some((m: string) => m.includes('more hooks'))).toBe(false);
  });
});

describe('第三方弃用提示过滤（antd/React 噪声）', () => {
  it('DEV 下 antd/findDOMNode 弃用 warning 不进台账，但真实错误照常上报', async () => {
    mockFetch();
    __resetErrorReporterForTest();
    reportError('error', new Error('Warning: findDOMNode is deprecated and will be removed in the next major release.'));
    reportError('error', new Error("[antd: Modal] `destroyOnClose` is deprecated. Please use `destroyOnHidden` instead."));
    reportError('error', new Error('真实崩溃前错误'));
    await flush();
    const msgs = (calls[0]?.body?.items || []).map((i: any) => i.message);
    expect(msgs.some((m: string) => m.includes('真实崩溃前错误'))).toBe(true);
    expect(msgs.some((m: string) => m.includes('findDOMNode'))).toBe(false);
    expect(msgs.some((m: string) => m.includes('destroyOnClose'))).toBe(false);
  });
});

describe('取消请求识别', () => {
  it('axios 取消 / AbortError 不算故障', async () => {
    const { isCanceledError } = await import('../../core/errors/errorReporter');
    expect(isCanceledError({ code: 'ERR_CANCELED' })).toBe(true);
    expect(isCanceledError({ name: 'CanceledError' })).toBe(true);
    expect(isCanceledError({ name: 'AbortError' })).toBe(true);
    expect(isCanceledError(new Error('request aborted'))).toBe(true);
    expect(isCanceledError(new Error('Network Error'))).toBe(false);
    expect(isCanceledError({ response: { status: 500 } })).toBe(false);
  });
});
