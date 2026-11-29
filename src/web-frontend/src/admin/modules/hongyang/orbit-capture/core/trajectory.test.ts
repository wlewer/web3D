import { describe, it, expect, vi, afterEach } from 'vitest';
import { ringOverlap } from './trajectory';
import { aspectDims, probeDims, runCapture, runRigCapture } from './extractor';
import { normalizeCaptureHeight } from './resolution';

vi.mock('./quality', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./quality')>();
  return {
    ...actual,
    analyzeBitmap: vi.fn(() => ({
      cover: 0.25, edgeTouch: 0, brightness: 0.5, blurVar: 20,
      bboxW: 100, bboxH: 100, heightFill: 0.5,
    })),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('ringOverlap 按实际方位跨度计算', () => {
  it('整圈 360° 保持原口径（36 张 ≈ 87%）', () => {
    expect(ringOverlap(36, 50, 16 / 9)).toBeCloseTo(1 - 10 / 79.3203, 3);
  });

  it('半圈 180° 步进减半，重叠率显著更高', () => {
    const half = ringOverlap(36, 50, 16 / 9, 180);
    const full = ringOverlap(36, 50, 16 / 9, 360);
    expect(half).toBeGreaterThan(full);
    expect(half).toBeCloseTo(1 - 5 / 79.3203, 3);
  });

  it('半圈 18 张与整圈 36 张的单步弧长相同 → 重叠率相同', () => {
    expect(ringOverlap(18, 50, 16 / 9, 180)).toBeCloseTo(ringOverlap(36, 50, 16 / 9, 360), 6);
  });
});

describe('训练素材 1080p 硬下限', () => {
  it('横屏、方图、竖屏的直接调用都钳到至少 1080p 短边', () => {
    expect(normalizeCaptureHeight('16:9', 720)).toBe(1080);
    expect(normalizeCaptureHeight('1:1', 256)).toBe(1080);
    expect(normalizeCaptureHeight('9:16', 1080)).toBe(1920);
    expect(normalizeCaptureHeight('16:9', 9999)).toBe(4096);
    expect(aspectDims('16:9', 720)).toEqual({ w: 1920, h: 1080 });
    expect(aspectDims('1:1', 256)).toEqual({ w: 1080, h: 1080 });
    expect(aspectDims('9:16', 1080)).toEqual({ w: 1080, h: 1920 });
  });

  it('4D 直接传入 720p 时实际出帧仍为 1920×1080', async () => {
    let requested = { width: 0, height: 0 };
    const canvas = {
      getContext: () => ({ drawImage: () => {} }),
      toBlob: (cb: (blob: Blob) => void) => cb(new Blob(['thumb'], { type: 'image/jpeg' })),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
      width: requested.width, height: requested.height, close: () => {},
    })));
    const captureFrame = vi.fn(async (_pose: unknown, opts: { width?: number; height?: number }) => {
      requested = { width: opts.width ?? 0, height: opts.height ?? 0 };
      return new Blob(['frame'], { type: 'image/png' });
    });
    const frames = await runRigCapture({
      viewport: { captureFrame, seekMotion: vi.fn() } as never,
      cameras: [{ camId: 'cam_00', pose: { position: [0, 0, 1], target: [0, 0, 0], up: [0, 1, 0], elevationDeg: 0, azimuthDeg: 0 } }],
      times: [0],
      options: { background: '#000', hideGridOnCapture: true, aspect: '16:9', captureHeight: 720, format: 'png' },
      autoFrame: false,
    });
    expect(requested).toEqual({ width: 1920, height: 1080 });
    expect(frames[0]).toMatchObject({ width: 1920, height: 1080 });
  });
});

describe('3DGS 自动取景预检', () => {
  it('预检按长边 320px 采样且不放大原本很小的输出', () => {
    expect(probeDims({ w: 1920, h: 1080 })).toEqual({ w: 320, h: 180 });
    expect(probeDims({ w: 1080, h: 1920 })).toEqual({ w: 180, h: 320 });
    expect(probeDims({ w: 160, h: 90 })).toEqual({ w: 160, h: 90 });
  });

  it('预检使用低分辨率且关闭 SSAA，正式出帧仍保持全分辨率', async () => {
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: () => {} }),
      toBlob: (cb: (blob: Blob) => void) => cb(new Blob(['thumb'], { type: 'image/jpeg' })),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 320, height: 180, close: () => {} })));

    const captureFrame = vi.fn(async (_pose: unknown, _opts: { width?: number; height?: number; ssaa?: boolean }) =>
      new Blob(['frame'], { type: 'image/png' }));
    const onPreflight = vi.fn();
    const frames = await runCapture({
      viewport: { captureFrame } as never,
      bounds: { center: [0, 0, 0], radius: 1 },
      config: {
        mode: 'horizontal', bandGapDeg: 30, samplesPerRing: 4,
        elevationMinDeg: 0, elevationMaxDeg: 0, fibonacciCount: 200,
        radiusScale: 1, azimuthSpanDeg: 360, tierCount: 1,
      },
      options: {
        background: '#000000', hideGridOnCapture: true,
        aspect: '16:9', captureHeight: 1080, format: 'png',
      },
      onPreflight,
    });

    expect(frames).toHaveLength(4);
    expect(onPreflight).toHaveBeenCalledTimes(4);
    expect(captureFrame.mock.calls.slice(0, 4).every(([, opts]) =>
      opts.width === 320 && opts.height === 180 && opts.ssaa === false,
    )).toBe(true);
    expect(captureFrame.mock.calls.slice(4).every(([, opts]) =>
      opts.width === 1920 && opts.height === 1080 && opts.ssaa !== false,
    )).toBe(true);
  });
});
