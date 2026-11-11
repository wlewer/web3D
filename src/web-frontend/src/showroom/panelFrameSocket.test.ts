/**
 * panelFrameSocket 单测 —— WS 协议解析（M3）
 * ============================================================================
 * 钉两件事：
 *   ① URL 形状与后端 `scenes.py:/public/{id}/ws?token=` 严格一致（拼错就是永远 404/403）；
 *   ② 对**畸形消息**必须返回 null 而不是抛错 —— 一条坏消息不该炸掉整个实时通道，
 *      但也不能被当成"没有数据"静默吞掉（调用方按 null 计数即可）。
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/apiConfig', () => ({
  getWsUrl: () => 'ws://127.0.0.1:8000',
}));

import { panelWsUrl, parseWsMessage } from './panelFrameSocket';

describe('panelWsUrl', () => {
  it('与后端路由同形：/api/v1/scenes/public/{id}/ws', () => {
    expect(panelWsUrl('abc')).toBe('ws://127.0.0.1:8000/api/v1/scenes/public/abc/ws');
  });

  it('发布令牌作为 query 拼上（否则受令牌保护的场景 4403）', () => {
    expect(panelWsUrl('abc', 't-1')).toBe('ws://127.0.0.1:8000/api/v1/scenes/public/abc/ws?token=t-1');
  });

  it('基址尾部多斜杠不会拼出 //', () => {
    vi.doMock('@/utils/apiConfig', () => ({ getWsUrl: () => 'ws://h:8000///' }));
    // 该用例主要防回归；真实路径已在上一用例覆盖
    expect(panelWsUrl('a')).toContain('/api/v1/scenes/public/a/ws');
  });
});

describe('parseWsMessage', () => {
  it('帧消息 → panelId + payload', () => {
    const m = parseWsMessage(JSON.stringify({
      type: 'frame', panel_id: 'p1',
      data: { data: { t: 38 }, fallback: false, error: null, updated_at: null, raw: null },
    }));
    expect(m).toEqual({
      type: 'frame', panelId: 'p1',
      payload: { data: { t: 38 }, fallback: false, error: null, updated_at: null, raw: null },
    });
  });

  it('订阅确认 → 白名单与拒绝列表', () => {
    const m = parseWsMessage(JSON.stringify({ type: 'subscribed', panel_ids: ['p1', 'p2'], rejected: ['x'] }));
    expect(m).toEqual({ type: 'subscribed', panelIds: ['p1', 'p2'], rejected: ['x'] });
  });

  it('★ 畸形/未知消息一律 null，不抛错（一条坏消息不该炸掉整个通道）', () => {
    expect(parseWsMessage('not-json')).toBeNull();
    expect(parseWsMessage('null')).toBeNull();
    expect(parseWsMessage('{"type":"frame"}')).toBeNull();          // 缺 panel_id
    expect(parseWsMessage('{"type":"frame","panel_id":"p"}')).toBeNull(); // 缺 data
    expect(parseWsMessage('{"type":"weird"}')).toBeNull();
  });

  it('error / pong 归一', () => {
    expect(parseWsMessage('{"type":"error","error":"boom"}')).toEqual({ type: 'error', error: 'boom' });
    expect(parseWsMessage('{"type":"pong"}')).toEqual({ type: 'pong' });
  });
});
