// @vitest-environment jsdom
/**
 * saveScene 载荷键契约（2026-11-07 悬浮层 M0）
 * ============================================================================
 * ★ 钉这个契约的原因不是"多加一个字段"，而是这个仓已经因此静默失效过一次：
 *   `panelCullM` 是 SceneDocument 的顶层字段，编辑器有输入框（RoomPanel），
 *   后端也写了读取（`getattr(scene, "panelCullM")`）—— 但
 *     ① 前端 PUT 载荷里**从来没有这个键**；
 *     ② Scene 表**也没有这一列**（真源应是 scenes.data JSON 列）。
 *   于是"编辑器设了值 → 清单永远 None → 前台恒回退 30m"，全链路零报错。
 *   端到端证据见 tests/verify_scene_settings_roundtrip.py（改动前必须 FAIL）。
 *
 * 本文件把"载荷必须带哪些键"钉成单测：后端契约再变，这里先红。
 *
 * @date 2026-11-07
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// vi.hoisted：vi.mock 工厂会被提升到 import 之前，工厂里只能引用 hoisted 出来的对象
const mocks = vi.hoisted(() => ({
  put: vi.fn(async (..._args: unknown[]): Promise<any> => ({ data: { version: 7 } })),
}));

vi.mock('@/admin/core/providers', () => ({
  axiosInstance: { get: vi.fn(), post: vi.fn(), put: mocks.put, delete: vi.fn() },
}));
vi.mock('@/utils/apiConfig', () => ({ getEngineBase: () => 'http://localhost:8000' }));

import { sceneApi } from './api';
import type { SceneDocument } from './types';

const doc = (over: Partial<SceneDocument> = {}): SceneDocument => ({
  id: 'scene-1',
  name: '契约用例',
  status: 'draft',
  version: 6,
  updatedAt: new Date().toISOString(),
  room: null,
  instances: [],
  cruise: { enabled: false, intervalMs: 4000, loop: true, mode: 'orbit', waypoints: [], speed: 2 },
  panels: [],
  panelCullM: 42,
  data: { panel: { cullM: 42 }, cards: [], overlay: { panelMode: 'overlay' } },
  ...over,
} as SceneDocument);

beforeEach(() => mocks.put.mockClear());

describe('saveScene —— 载荷键必须齐全', () => {
  it('★ 必须发 panelCullM（不发 = 剔除距离落不了库，重演 panelCullM 案）', async () => {
    await sceneApi.saveScene(doc(), 6);
    const body = mocks.put.mock.calls[0][1] as Record<string, unknown>;
    expect(body.panelCullM).toBe(42);
  });

  it('★ 必须同时发 data（cards/overlay/twin 的真源载体，缺了卡片就只活在内存里）', async () => {
    await sceneApi.saveScene(doc(), 6);
    const body = mocks.put.mock.calls[0][1] as { data: Record<string, unknown> };
    expect(body.data.panel).toEqual({ cullM: 42 });
    expect(body.data.overlay).toEqual({ panelMode: 'overlay' });
    expect(Array.isArray(body.data.cards)).toBe(true);
  });

  it('未设置剔除阈值时发 null（= 后端"未传保持原值"语义，不能发 0 冒充"不剔除"）', async () => {
    await sceneApi.saveScene(doc({ panelCullM: undefined }), 6);
    const body = mocks.put.mock.calls[0][1] as Record<string, unknown>;
    expect(body.panelCullM).toBeNull();
  });

  it('version 原样带回（乐观锁基线；丢了它 = 强制覆盖别人的编辑）', async () => {
    await sceneApi.saveScene(doc(), 6);
    const body = mocks.put.mock.calls[0][1] as Record<string, unknown>;
    expect(body.version).toBe(6);
    expect(mocks.put.mock.calls[0][0]).toBe('/scenes/scene-1');
  });
});
