import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { captureDistance, ringOverlap, rigBaseDistance } from './trajectory';
import { aspectDims, pickProbeIndices, probeDims, retargetPoses, runCapture, runRigCapture, waitForCaptureTask } from './extractor';
import { normalizeCaptureHeight } from './resolution';
import { analyzeBitmap } from './quality';
import type { CameraPose } from './types';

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

beforeEach(() => {
  vi.mocked(analyzeBitmap).mockImplementation(() => ({
    cover: 0.25, edgeTouch: 0, brightness: 0.5, blurVar: 20,
    bboxW: 100, bboxH: 100, heightFill: 0.5,
  }));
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

describe('取消等待与距离真源边界', () => {
  it('GPU/编码任务永不返回时，取消仍能立即释放等待且不把正常 void 完成误判为取消', async () => {
    const signal = { cancelled: false };
    const never = new Promise<void>(() => {});
    const pending = waitForCaptureTask(never, signal);
    signal.cancelled = true;
    await expect(pending).resolves.toBeNull();
    await expect(waitForCaptureTask(Promise.resolve(), { cancelled: false })).resolves.toBeUndefined();
  });

  it('极小模型按真实倍率缩放，不再被 0.02m 硬下限截断', () => {
    const pose: CameraPose = { position: [0, 0, 0.01], target: [0, 0, 0], up: [0, 1, 0], elevationDeg: 0, azimuthDeg: 0 };
    const [next] = retargetPoses([pose], 0.6);
    expect(Math.hypot(...next.position)).toBeCloseTo(0.006, 8);
  });

  it('4D 基准距离只认手动半径或安全距离，不继承 3D radiusScale', () => {
    const bounds = { center: [0, 0, 0] as [number, number, number], radius: 1 };
    expect(rigBaseDistance(bounds, { radiusOverride: 0 }, 50, 16 / 9)).toBe(captureDistance(bounds, 50, 16 / 9));
    expect(rigBaseDistance(bounds, { radiusOverride: 3 }, 50, 16 / 9)).toBe(3);
  });
});

describe('3DGS 自动取景预检', () => {
  it('预检按长边 320px 采样且不放大原本很小的输出', () => {
    expect(probeDims({ w: 1920, h: 1080 })).toEqual({ w: 320, h: 180 });
    expect(probeDims({ w: 1080, h: 1920 })).toEqual({ w: 180, h: 320 });
    expect(probeDims({ w: 160, h: 90 })).toEqual({ w: 160, h: 90 });
  });

  it('Fibonacci 大量独立俯仰层仍严格限制预检数量并覆盖最高/最低层', () => {
    const poses = Array.from({ length: 200 }, (_, i) => ({
      position: [0, 0, 1], target: [0, 0, 0], up: [0, 1, 0],
      elevationDeg: -75 + i * 150 / 199,
      azimuthDeg: (i * 137.5) % 360,
    })) as CameraPose[];
    const idx = pickProbeIndices(poses, 12);
    expect(idx).toHaveLength(12);
    expect(idx).toContain(0);
    expect(idx).toContain(199);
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

    const captureFrame = vi.fn(async (_pose: unknown, _opts: { width?: number; height?: number; ssaa?: boolean }) => {
      void _pose;
      void _opts;
      return new Blob(['frame'], { type: 'image/png' });
    });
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

  it('高瘦人物低面积覆盖但高度填充合格时不再被自动取景拉近', async () => {
    const canvas = {
      getContext: () => ({ drawImage: () => {} }),
      toBlob: (cb: (blob: Blob) => void) => cb(new Blob(['thumb'], { type: 'image/jpeg' })),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 320, height: 180, close: () => {} })));
    vi.mocked(analyzeBitmap).mockImplementation(() => ({
      cover: 0.05, edgeTouch: 0, brightness: 0.5, blurVar: 20,
      bboxW: 100, bboxH: 300, heightFill: 0.8,
    }));
    const captureFrame = vi.fn(async () => new Blob(['frame'], { type: 'image/png' }));
    const onRetarget = vi.fn();
    const frames = await runCapture({
      viewport: { captureFrame } as never,
      bounds: { center: [0, 0, 0], radius: 1 },
      config: {
        mode: 'horizontal', bandGapDeg: 30, samplesPerRing: 2,
        elevationMinDeg: 0, elevationMaxDeg: 0, fibonacciCount: 4,
        radiusScale: 1, azimuthSpanDeg: 360, tierCount: 1,
      },
      options: { background: '#000000', hideGridOnCapture: true, aspect: '16:9', captureHeight: 1080, format: 'png' },
      autoFrame: true,
      onRetarget,
    });

    expect(onRetarget).not.toHaveBeenCalled();
    expect(frames.length).toBeGreaterThan(0);
    expect(captureFrame).toHaveBeenCalledTimes(frames.length * 2); // 每个机位仅预检一次，没有反复拉近重拍
  });

  it('缩略图编码永不返回时取消也能立即释放，且不创建半成品 objectURL', async () => {
    const signal = { cancelled: false, paused: false };
    const close = vi.fn();
    const createObjectURL = vi.fn();
    let thumbStarted = false;
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 320, height: 180, close })));
    vi.stubGlobal('document', { createElement: () => ({
      getContext: () => ({ drawImage: () => {} }),
      toBlob: () => { thumbStarted = true; },
    }) });
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
    const pending = runCapture({
      viewport: { captureFrame: vi.fn(async () => new Blob(['frame'], { type: 'image/png' })) } as never,
      bounds: { center: [0, 0, 0], radius: 1 },
      config: {
        mode: 'horizontal', bandGapDeg: 30, samplesPerRing: 1,
        elevationMinDeg: 0, elevationMaxDeg: 0, fibonacciCount: 1,
        radiusScale: 1, azimuthSpanDeg: 360, tierCount: 1,
      },
      options: { background: '#000000', hideGridOnCapture: true, aspect: '16:9', captureHeight: 1080, format: 'png' },
      autoFrame: false,
      signal,
    });

    await vi.waitFor(() => expect(thumbStarted).toBe(true));
    signal.cancelled = true;
    await expect(pending).resolves.toEqual([]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('3D 正式帧在途取消时丢弃该帧且不再解码或写入半成品', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    const signal = { cancelled: false, paused: false };
    let release!: (blob: Blob) => void;
    const inFlight = new Promise<Blob>((resolve) => { release = resolve; });
    const captureFrame = vi.fn()
      .mockImplementationOnce(() => inFlight)
      .mockResolvedValue(new Blob(['later'], { type: 'image/png' }));
    const pending = runCapture({
      viewport: { captureFrame } as never,
      bounds: { center: [0, 0, 0], radius: 1 },
      config: {
        mode: 'horizontal', bandGapDeg: 30, samplesPerRing: 1,
        elevationMinDeg: 0, elevationMaxDeg: 0, fibonacciCount: 1,
        radiusScale: 1, azimuthSpanDeg: 360, tierCount: 1,
      },
      options: { background: '#000000', hideGridOnCapture: true, aspect: '16:9', captureHeight: 1080, format: 'png' },
      autoFrame: false,
      signal,
    });

    await vi.waitFor(() => expect(captureFrame).toHaveBeenCalledTimes(1));
    expect(captureFrame.mock.calls[0][1].signal).toBe(signal);
    signal.cancelled = true;
    release(new Blob(['cancelled'], { type: 'image/png' }));
    await expect(pending).resolves.toEqual([]);
    expect(decode).not.toHaveBeenCalled();
    expect(captureFrame).toHaveBeenCalledTimes(1);
  });
});

describe('4D 多机位自动取景', () => {
  const cameras: { camId: string; pose: CameraPose }[] = [
    { camId: 'cam_00', pose: { position: [0, 0, 1], target: [0, 0, 0], up: [0, 1, 0], elevationDeg: 0, azimuthDeg: 0 } },
    { camId: 'cam_01', pose: { position: [1, 0, 0], target: [0, 0, 0], up: [0, 1, 0], elevationDeg: 0, azimuthDeg: 90 } },
  ];

  function stubCaptureGlobals() {
    let requested = { width: 0, height: 0 };
    const canvas = {
      getContext: () => ({ drawImage: () => {} }),
      toBlob: (cb: (blob: Blob) => void) => cb(new Blob(['thumb'], { type: 'image/jpeg' })),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
      width: requested.width, height: requested.height, close: () => {},
    })));
    return (width: number, height: number) => { requested = { width, height }; };
  }

  it('侧视机位触边时也会整体后退，而不是只相信首台相机', async () => {
    const setRequested = stubCaptureGlobals();
    let currentQuality = { cover: 0.25, edgeTouch: 0, brightness: 0.5, blurVar: 20, bboxW: 100, bboxH: 100, heightFill: 0.5 };
    vi.mocked(analyzeBitmap).mockImplementation(() => currentQuality);
    const captureFrame = vi.fn(async (pose: CameraPose, opts: { width?: number; height?: number; ssaa?: boolean }) => {
      setRequested(opts.width ?? 0, opts.height ?? 0);
      const distance = Math.hypot(...pose.position);
      currentQuality = opts.ssaa === false && pose.azimuthDeg === 90 && distance < 1.1
        ? { ...currentQuality, edgeTouch: 0.05 }
        : { ...currentQuality, edgeTouch: 0 };
      return new Blob(['frame'], { type: 'image/png' });
    });
    const onRetarget = vi.fn();
    const frames = await runRigCapture({
      viewport: { captureFrame, seekMotion: vi.fn() } as never,
      cameras,
      times: [0],
      options: { background: '#000', hideGridOnCapture: true, aspect: '16:9', captureHeight: 1080, format: 'png' },
      autoFrame: true,
      onRetarget,
    });

    expect(onRetarget).toHaveBeenCalledWith(expect.objectContaining({ factor: expect.any(Number) }));
    expect(onRetarget.mock.calls[0][0].factor).toBeGreaterThan(1);
    expect(frames).toHaveLength(2);
    expect(frames.every((f) => Math.hypot(...f.pose.position) > 1.1)).toBe(true);
  });

  it('低覆盖按面积反比拉近，factor=√(cover/目标) 且正式机位使用验证后的半径', async () => {
    stubCaptureGlobals();
    const captureFrame = vi.fn(async (pose: CameraPose) => {
      const distance = Math.hypot(...pose.position);
      vi.mocked(analyzeBitmap).mockImplementation(() => ({
        cover: distance > 0.75 ? 0.14 : 0.25, edgeTouch: 0, brightness: 0.5, blurVar: 20,
        bboxW: 100, bboxH: 100, heightFill: 0.5,
      }));
      return new Blob(['frame'], { type: 'image/png' });
    });
    const onRetarget = vi.fn();
    const frames = await runRigCapture({
      viewport: { captureFrame, seekMotion: vi.fn() } as never,
      cameras: [cameras[0]],
      times: [0],
      options: { background: '#000', hideGridOnCapture: true, aspect: '16:9', captureHeight: 1080, format: 'png' },
      autoFrame: true,
      onRetarget,
    });

    expect(onRetarget).toHaveBeenCalledTimes(1);
    expect(onRetarget.mock.calls[0][0].factor).toBeCloseTo(Math.sqrt(0.14 / 0.25), 6);
    expect(frames).toHaveLength(1);
    expect(Math.hypot(...frames[0].pose.position)).toBeCloseTo(Math.sqrt(0.14 / 0.25), 6);
  });

  it('预检阶段暂停后不再出帧，取消立即返回且不产生半成品', async () => {
    stubCaptureGlobals();
    const signal = { cancelled: false, paused: false };
    const captureFrame = vi.fn(async () => {
      signal.paused = true;
      return new Blob(['frame'], { type: 'image/png' });
    });
    const pending = runRigCapture({
      viewport: { captureFrame, seekMotion: vi.fn() } as never,
      cameras,
      times: [0],
      options: { background: '#000', hideGridOnCapture: true, aspect: '16:9', captureHeight: 1080, format: 'png' },
      autoFrame: true,
      signal,
    });

    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(captureFrame).toHaveBeenCalledTimes(1);
    signal.cancelled = true;
    await expect(pending).resolves.toEqual([]);
  });

  it('4D 正式帧在途取消时丢弃该帧且不再解码或写入半成品', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    const signal = { cancelled: false, paused: false };
    let release!: (blob: Blob) => void;
    const inFlight = new Promise<Blob>((resolve) => { release = resolve; });
    const captureFrame = vi.fn()
      .mockImplementationOnce(() => inFlight)
      .mockResolvedValue(new Blob(['later'], { type: 'image/png' }));
    const pending = runRigCapture({
      viewport: { captureFrame, seekMotion: vi.fn() } as never,
      cameras: [cameras[0]],
      times: [0, 0.5],
      options: { background: '#000', hideGridOnCapture: true, aspect: '16:9', captureHeight: 1080, format: 'png' },
      autoFrame: false,
      signal,
    });

    await vi.waitFor(() => expect(captureFrame).toHaveBeenCalledTimes(1));
    expect(captureFrame.mock.calls[0][1].signal).toBe(signal);
    signal.cancelled = true;
    release(new Blob(['cancelled'], { type: 'image/png' }));
    await expect(pending).resolves.toEqual([]);
    expect(decode).not.toHaveBeenCalled();
    expect(captureFrame).toHaveBeenCalledTimes(1);
  });
});
