import { afterEach, describe, it, expect, vi } from 'vitest';
import { loadSession } from './session';

const memory = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => memory.set(k, v),
  removeItem: (k: string) => memory.delete(k),
});

afterEach(() => memory.clear());

describe('会话恢复的深度校验', () => {
  it('损坏 rec（NaN 分辨率 / 非法相机列表）被修复或丢弃', () => {
    memory.set('oc.session.v1', JSON.stringify({
      v: 1, savedAt: Date.now(),
      rec: {
        mode: '4dgs', height: null, aspect: 'bad', fps: -1,
        rig: { layout: 'dome', cameraCount: 12, cameras: [{ id: 'x', azimuthDeg: NaN }] },
        motion: { source: 'skeletal' },
      },
    }));
    const s = loadSession()!;
    expect(s.rec).toBeTruthy();
    const rec = s.rec as Record<string, unknown>;
    expect(rec.height).toBe(1080);
    expect(rec.aspect).toBe('16:9');
    expect(rec.fps).toBe(1);
    expect((rec.rig as { cameras: unknown[] }).cameras).toHaveLength(12);
  });

  it('无法修复的 rec（未知 motion 来源）整块丢弃，不阻塞其余字段', () => {
    memory.set('oc.session.v1', JSON.stringify({
      v: 1, savedAt: Date.now(),
      traj: { mode: 'spherical' },
      rec: { mode: '4dgs', motion: { source: 'bad' }, rig: { layout: 'dome', cameraCount: 8 } },
      gridOn: true,
    }));
    const s = loadSession()!;
    expect(s.rec).toBeUndefined();
    expect(s.traj).toBeTruthy();
  });

  it('损坏 JSON 返回 null', () => {
    memory.set('oc.session.v1', '{bad');
    expect(loadSession()).toBeNull();
  });
});
