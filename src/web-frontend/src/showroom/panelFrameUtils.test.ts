/**
 * 展厅面板取数工具单测（回归保护：S1 抽取 + P1 令牌 + P2 历史回填）
 * ============================================================================
 * 这些断言保护的是**线上语义**，不是实现细节：
 *   · `?pt=` 令牌必须注入两种取数请求 —— 少了它，受保护场景面板永远 403（只能演示帧）；
 *   · 403/404 必须抛 `PanelFrameHTTPError`（上层据此**停止轮询**，而非无限重试）；
 *   · `readPath` 与后端 `resolve_json_path` 同语义 —— 路径解析分叉会让值对不上号。
 *
 * ★ 顺序即契约：`PANEL_PUBLISH_TOKEN` 在**模块加载时**从 URL 快照一次，
 *   因此必须先 replaceState 再动态 import（静态 import 会拿到空令牌）。
 *
 * @date 2026-09-19
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

window.history.replaceState({}, '', '/showroom?scene=s1&pt=tk-abc');

const {
  PANEL_PUBLISH_TOKEN,
  PANEL_STALE_AFTER_MS,
  PanelFrameHTTPError,
  readPath,
  formatPanelValue,
  formatStaleClock,
  fetchPanelFrame,
  fetchPanelHistory,
} = await import('./panelFrameUtils');

/** 脚本化 fetch：记录请求 URL，返回给定状态码与 JSON */
function stubFetch(status: number, body: unknown): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown) => {
      calls.push(String(url));
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      } as unknown as Response;
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('令牌注入（?pt= → token 查询参数）', () => {
  it('模块加载时从 URL 快照令牌', () => {
    expect(PANEL_PUBLISH_TOKEN).toBe('tk-abc');
  });

  it('fetchPanelFrame 同时携带 panel_id 与 token', async () => {
    const calls = stubFetch(200, { data: { fallback: false, data: { 温度: 22 } } });
    const f = await fetchPanelFrame('scene-1', 'pnl-9');
    expect(f?.fallback).toBe(false);
    expect(calls[0]).toContain('panel_id=pnl-9');
    expect(calls[0]).toContain('token=tk-abc');
    expect(calls[0]).toContain('/scenes/public/scene-1/panel-frame');
  });

  it('fetchPanelHistory 携带 token，minutes 缺省 5', async () => {
    const calls = stubFetch(200, { data: { series: [{ label: '温度', path: 'temp', points: [] }] } });
    const s = await fetchPanelHistory('scene-1', 'pnl-9');
    expect(s).toHaveLength(1);
    expect(calls[0]).toContain('minutes=5');
    expect(calls[0]).toContain('token=tk-abc');
  });

  it('响应缺 data 键 → null（调用方按「无帧」处理，不抛错）', async () => {
    stubFetch(200, {});
    expect(await fetchPanelFrame('scene-1', 'pnl-9')).toBeNull();
  });
});

describe('实体下钻（entity_id 透传，S3.5）', () => {
  it('传 entityId → 携带 entity_id（与 token 共存，服务端据此走白名单下钻）', async () => {
    const calls = stubFetch(200, { data: { fallback: false, data: { 温度: 22 } } });
    await fetchPanelFrame('scene-1', 'pnl-9', undefined, 'dev-42');
    expect(calls[0]).toContain('entity_id=dev-42');
    expect(calls[0]).toContain('token=tk-abc');
  });

  it('未传 / null → 不带 entity_id（历史行为零变化：按面板默认作用域取数）', async () => {
    const calls = stubFetch(200, { data: { fallback: false, data: {} } });
    await fetchPanelFrame('scene-1', 'pnl-9');
    await fetchPanelFrame('scene-1', 'pnl-9', undefined, null);
    expect(calls[0]).not.toContain('entity_id');
    expect(calls[1]).not.toContain('entity_id');
  });
});

describe('永久失败语义（403/404 → PanelFrameHTTPError，上层据此停轮询）', () => {
  it.each([403, 404])('HTTP %i 抛出携带状态码的 PanelFrameHTTPError', async (status) => {
    stubFetch(status, {});
    await expect(fetchPanelFrame('scene-1', 'pnl-9')).rejects.toBeInstanceOf(PanelFrameHTTPError);
    stubFetch(status, {});
    try {
      await fetchPanelHistory('scene-1', 'pnl-9');
      throw new Error('应当抛出');
    } catch (e) {
      expect(e).toBeInstanceOf(PanelFrameHTTPError);
      // 动态 import 的解构绑定是「值」不是「类型」→ 用 InstanceType<typeof …> 取实例类型
      expect((e as InstanceType<typeof PanelFrameHTTPError>).status).toBe(status);
    }
  });

  it('断连阈值常量 = 5s（与页面「数据已过期 mm:ss」角标同源）', () => {
    expect(PANEL_STALE_AFTER_MS).toBe(5000);
  });
});

describe('readPath（与后端 resolve_json_path 同语义）', () => {
  const obj = { env: { temperature: 22.5 }, list: [{ v: 1 }, { v: 2 }], 中文键: { 值: 'ok' } };

  it('点路径逐级下钻', () => {
    expect(readPath(obj, 'env.temperature')).toBe(22.5);
  });
  it('数组下标可寻址；越界/非法下标 → undefined', () => {
    expect(readPath(obj, 'list.1.v')).toBe(2);
    expect(readPath(obj, 'list.9.v')).toBeUndefined();
    expect(readPath(obj, 'list.x.v')).toBeUndefined();
  });
  it('中文键与空段容错（a..b 等价 a.b）', () => {
    expect(readPath(obj, '中文键.值')).toBe('ok');
    expect(readPath(obj, 'env..temperature')).toBe(22.5);
  });
  it('路径不存在 → undefined，不抛错', () => {
    expect(readPath(obj, 'env.humidity')).toBeUndefined();
    expect(readPath(null, 'env.temperature')).toBeUndefined();
  });
});

describe('帧取值契约（data 键=label、raw 键=path）', () => {
  // ★ 2026-11-22 钉死：SceneOverlayLayer/ScenePanelSurfaceLayer 两侧都按这个两步读，
  //   修掉 overlay 侧「用 path 读 label 键 data → 恒 undefined → 浮层数据面板恒 —」的根因。
  const payload = { data: { 温度: 22 }, raw: { temp: 22 }, fallback: false, error: null, updated_at: null };
  const field = { label: '温度', path: '$.temp' };

  it('label 优先读 data：命中即取（data 键=显示名）', () => {
    const mapped = payload.data ? readPath(payload.data, field.label) : undefined;
    expect(mapped).toBe(22);
  });
  it('反证旧实现：用 path 读 data（label 键的 map）→ undefined（就是浮层恒 — 的原因）', () => {
    const old = readPath(payload.data, field.path); // 旧 SceneOverlayLayer.applyFrame 的读法
    expect(old).toBeUndefined();
  });
  it('data 缺字段时回退 raw 按 path 读', () => {
    const p2 = { ...payload, data: {} };
    const mapped = p2.data ? readPath(p2.data, field.label) : undefined;
    const v = mapped !== undefined && mapped !== null ? mapped : p2.raw ? readPath(p2.raw, field.path) : undefined;
    expect(v).toBe(22);
  });
});

describe('formatPanelValue / formatStaleClock', () => {
  it('空值统一为破折号（含空字符串与 null）', () => {
    expect(formatPanelValue(null)).toBe('—');
    expect(formatPanelValue(undefined, '℃')).toBe('—');
    expect(formatPanelValue('')).toBe('—');
  });
  it('数值：整数原样、小数按量级定精度，单位空格拼接', () => {
    expect(formatPanelValue(22, '℃')).toBe('22 ℃');
    expect(formatPanelValue(3.14159, 'kW')).toBe('3.14 kW');
    expect(formatPanelValue(318.4, 'kW')).toBe('318.4 kW');
  });
  it('数字字符串按数值处理，非数字字符串原样带单位（保底可读）', () => {
    expect(formatPanelValue('12.3', '人')).toBe('12.30 人');
    expect(formatPanelValue('在线', '')).toBe('在线');
  });
  it('过期走字 mm:ss：补零、负值钳零、跨小时不截断', () => {
    expect(formatStaleClock(0)).toBe('00:00');
    expect(formatStaleClock(65_000)).toBe('01:05');
    expect(formatStaleClock(-500)).toBe('00:00');
    expect(formatStaleClock(3_600_000)).toBe('60:00');
  });
});
