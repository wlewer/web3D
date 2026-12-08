// 视频合成：把已抽取的帧序列按 fps 逐帧推入 canvas.captureStream(0) + MediaRecorder。
// ★ 抽帧完成后离线合成，不占用 WebGL 渲染队列；视频时长 = 帧数 / fps（与抽帧耗时无关）。
// 优先 MP4(H.264)，不支持时降级 WebM(VP9/VP8)。零新增依赖、零官方代码改动。
import type { CapturedFrame } from './types';
import { triggerDownload } from './download';
import { datasetFilename } from './zip';

const MIME_CANDIDATES: { mime: string; ext: string; label: string }[] = [
  { mime: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4', label: 'MP4 / H.264' },
  { mime: 'video/mp4', ext: 'mp4', label: 'MP4' },
  { mime: 'video/webm;codecs=vp9', ext: 'webm', label: 'WebM / VP9' },
  { mime: 'video/webm;codecs=vp8', ext: 'webm', label: 'WebM / VP8' },
  { mime: 'video/webm', ext: 'webm', label: 'WebM' },
];

export interface VideoSupport {
  supported: boolean;
  mime: string;
  ext: string;
  label: string;
}

/** 探测当前浏览器可用的录制格式（供 UI 显示，不实际创建录制器） */
export function detectVideoSupport(): VideoSupport {
  if (typeof MediaRecorder === 'undefined' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') {
    return { supported: false, mime: '', ext: '', label: '' };
  }
  const hit = MIME_CANDIDATES.find((c) => MediaRecorder.isTypeSupported(c.mime));
  return hit
    ? { supported: true, ...hit }
    : { supported: false, mime: '', ext: '', label: '' };
}

export interface VideoOptions {
  fps?: number;
  /** 视频最长边像素上限：4K 帧实时编码压力过大时自动降到 1080p（帧图仍保持原始分辨率） */
  maxWidth?: number;
  modelUrl?: string;
  onProgress?: (done: number, total: number) => void;
  /** 只合成不下载（供探针/单测使用） */
  noDownload?: boolean;
}

export interface VideoResult {
  blob: Blob;
  mime: string;
  ext: string;
  width: number;
  height: number;
  durationSec: number;
  filename: string;
}

export class VideoUnsupportedError extends Error {
  constructor() {
    super('当前浏览器不支持 MediaRecorder / canvas.captureStream（建议使用 Chromium 或 Edge / Browser lacks MediaRecorder / canvas.captureStream — use Chromium or Edge）');
    this.name = 'VideoUnsupportedError';
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

/** 由帧序列合成视频并触发下载 */
export async function buildVideoFromFrames(frames: CapturedFrame[], opts: VideoOptions = {}): Promise<VideoResult> {
  if (frames.length === 0) throw new Error('没有可合成的帧 / No frames to encode');
  const support = detectVideoSupport();
  if (!support.supported) throw new VideoUnsupportedError();

  const fps = Math.max(1, Math.min(120, opts.fps ?? 30));
  const srcW = frames[0].width || 1920;
  const srcH = frames[0].height || 1080; // §39 兜底口径随 §38 默认 1080p 上调（正常路径由 frame.height 填充）
  const maxW = opts.maxWidth ?? 1920;
  const scale = Math.min(1, maxW / srcW);
  // 编码器要求偶数宽高
  const w = Math.max(2, Math.round((srcW * scale) / 2) * 2);
  const h = Math.max(2, Math.round((srcH * scale) / 2) * 2);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  // ★ 挂到 DOM（移出可视区）：headless / 后台标签页下离屏 canvas 的 captureStream
  //   可能不被合成器采样，MediaRecorder 会产出 0 字节；挂 DOM 后稳定出帧。
  canvas.style.cssText = 'position:fixed;left:-10000px;top:0;width:1px;height:1px;pointer-events:none;opacity:0;';
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);

  // captureStream(0) = 手动 requestFrame，保证每帧只录一次、时长严格等于 frames/fps
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
  const cleanup = () => {
    stream.getTracks().forEach((t) => t.stop());
    canvas.remove();
  };
  if (!track || typeof track.requestFrame !== 'function') {
    cleanup();
    throw new VideoUnsupportedError();
  }

  const chunks: Blob[] = [];
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      mimeType: support.mime,
      videoBitsPerSecond: Math.min(24_000_000, Math.max(4_000_000, w * h * fps * 0.12)),
    });
  } catch {
    cleanup();
    throw new VideoUnsupportedError();
  }
  // ★ 编码器收尾兜底：持续 WebGL 渲染 / SwiftShader 下 MediaRecorder 偶发不触发 onstop，
  //   ★ §56 真 bug 修复：看门狗必须在 recorder.stop() **之后**才武装。旧实现在 Promise 构造时
  //   就 setTimeout(8000)，而 80 帧 1080p 的编码循环本身常超过 8s——等循环跑完调 stop() 时
  //   看门狗早已触发、encodeError 被误设成"收尾超时"，导致明明有数据却报超时。
  let encodeError = '';
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveStopped!: () => void;
  const stopped = new Promise<void>((resolve) => { resolveStopped = resolve; });
  recorder.onstop = () => {
    if (stopTimer) clearTimeout(stopTimer);
    resolveStopped();
  };
  /** stop() 调用前才启动收尾看门狗；超时给 30s（大分辨率/多帧 muxer flush 慢） */
  const armStopWatchdog = () => {
    stopTimer = setTimeout(() => {
      encodeError = '编码器收尾超时 / Encoder finalize timeout';
      resolveStopped();
    }, 30000);
  };
  recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  recorder.onerror = () => { encodeError = 'MediaRecorder 编码异常 / MediaRecorder encoding error'; };
  // ★ §56：带 timeslice 启动——每 1000ms 吐一次 dataavailable。软件编码/SwiftShader 下 onstop
  //   偶发不触发，带 timeslice 能保证 chunks 在编码过程中就持续积累，收尾即使超时也有完整数据。
  recorder.start(1000);
  // ★ 编码器就绪缓冲：start() 后立刻 requestFrame 在部分 Chromium 上会被丢弃
  await sleep(120);
  // ★ 逐帧让出一次合成机会：静态/后台页面下合成器不主动采样 captureStream(0)，
  //   纯 setTimeout 推进会让 MediaRecorder 产出 0 字节。用 rAF + 50ms 兜底防后台节流挂起。
  const nextFrame = () => Promise.race([
    new Promise<void>((r) => requestAnimationFrame(() => r())),
    sleep(50),
  ]);

  try {
    const startedAt = performance.now();
    for (let i = 0; i < frames.length; i++) {
      const bitmap = await createImageBitmap(frames[i].blob);
      // ★ §49 残影真 bug：canvas 是 alpha:false，PNG 透明帧的透明区域 drawImage 不会覆盖旧像素
      //   → 上一帧内容残留 = 每帧重影。每帧绘制前必须先填黑清屏（不透明帧也无害）。
      //   实测（_probe_video_ghost）：不清屏时角落残留上一帧 255,0,0；清屏后为 0,0,0。
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0, w, h);
      bitmap.close();
      track.requestFrame();
      await nextFrame();
      opts.onProgress?.(i + 1, frames.length);
      // 按固定时间轴推进，抵消解码抖动；总时长 ≈ frames / fps
      const target = startedAt + ((i + 1) * 1000) / fps;
      await sleep(target - performance.now());
    }
    // ★ 编码器收尾必须留足时间：实测 160ms 时 MP4 muxer 未 flush（产出 0 字节），
    //   ≥400ms 稳定。短片段也要保证至少 500ms，避免"视频生成失败：未产出任何数据"。
    await sleep(Math.max(500, (1000 / fps) * 3));
    armStopWatchdog(); // ★ §56：看门狗只在 stop 后武装（编码循环耗时不再误算为收尾超时）
    recorder.stop();
    await stopped;
  } finally {
    // 任一帧解码失败也要停录制器并移走 DOM canvas，避免残留与后台继续编码
    try { if (recorder.state !== 'inactive') recorder.stop(); } catch { /* 已停止 */ }
    if (stopTimer) clearTimeout(stopTimer);
    cleanup();
  }

  const blob = new Blob(chunks, { type: support.mime });
  if (blob.size === 0) {
    throw new Error(encodeError || '视频编码失败：浏览器未产出任何数据（可尝试切换 PNG 格式或降低分辨率）/ Video encoding failed: no data produced (try PNG format or lower resolution)');
  }
  const filename = datasetFilename(opts.modelUrl ?? 'model', support.ext);
  if (!opts.noDownload) triggerDownload(blob, filename);
  return {
    blob,
    mime: support.mime,
    ext: support.ext,
    width: w,
    height: h,
    durationSec: +(frames.length / fps).toFixed(2),
    filename,
  };
}
