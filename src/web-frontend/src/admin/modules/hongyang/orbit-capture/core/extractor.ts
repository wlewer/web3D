// 抽帧引擎：驱动视口句柄沿轨迹逐机位渲染并捕获 Blob 帧 + 缩略图 + 位姿。
// ★ 内存纪律（P0）：全程不产生 base64 dataURL；帧只保留压缩 Blob，缩略图用 160px 小 Blob 的 objectURL。
import type { AspectRatio, CameraPose, CapturedFrame, CaptureOptions, ModelBounds, TrajectoryConfig } from './types';
import { planTrajectory, aspectNum, orbitDistance, scalePoseDistance } from './trajectory';
import { RIG_MAX_FRAMES } from './rig';
import { analyzeBitmap, QUALITY, isTallAsset } from './quality';
import type { CaptureViewportHandle } from '../CaptureViewport';
import { normalizeCaptureHeight } from './resolution';

/** 由画幅 + 每帧高度推导输出像素尺寸；正式出帧统一执行 1080p 短边下限。 */
export function aspectDims(aspect: AspectRatio, height: number): { w: number; h: number } {
  const h = normalizeCaptureHeight(aspect, height);
  if (aspect === '1:1') return { w: h, h };
  if (aspect === '9:16') return { w: Math.round((h * 9) / 16), h };
  return { w: Math.round((h * 16) / 9), h }; // 16:9
}

/**
 * 自动取景预检尺寸：只看覆盖率/触边，不看清晰度，按长边 320px 采样即可。
 * 旧实现沿用正式 1080p + SSAA 2×，首帧前会先渲染 12 张 4K 级画面，低端机器可停滞十多秒。
 */
export function probeDims(out: { w: number; h: number }, maxLongEdge = 320): { w: number; h: number } {
  const scale = Math.min(1, maxLongEdge / Math.max(out.w, out.h));
  return {
    w: Math.max(1, Math.round(out.w * scale)),
    h: Math.max(1, Math.round(out.h * scale)),
  };
}

/** 帧数硬上限：防止 4K × 上千帧把浏览器打爆（超限自动停止并保留已拍帧） */
export const MAX_FRAMES = 600;

/** 估算帧数据内存占用（字节）。PNG 按 ~1.2 B/像素的保守经验值，缩略图按 12KB/帧。 */
export function estimateFrameBytes(w: number, h: number, count: number): number {
  return Math.round(w * h * count * 1.2 + count * 12 * 1024);
}

/** 人类可读的字节数 */
export function humanBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return `${(n / 1024).toFixed(0)} KB`;
}

/** 生成缩略图：从帧 Blob 直接解码，缩小到 160px，再产出小 JPEG Blob 的 objectURL。
 *  注意：返回的是 objectURL，调用方在替换/销毁帧列表时必须 revokeObjectURL。 */
async function makeThumb(bitmap: ImageBitmap, maxW = 160): Promise<string> {
  const scale = Math.min(1, maxW / bitmap.width);
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const small = await new Promise<Blob>((resolve, reject) => {
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('thumb encode failed'))), 'image/jpeg', 0.7);
  });
  return URL.createObjectURL(small);
}

/** 释放一组帧的缩略图 objectURL（替换批次 / 卸载时调用） */
export function releaseFrames(frames: CapturedFrame[]): void {
  for (const f of frames) {
    if (f.thumb.startsWith('blob:')) URL.revokeObjectURL(f.thumb);
  }
}

export interface CaptureSignal {
  cancelled: boolean;
  /** 暂停中（暂停时循环等待，不占渲染队列） */
  paused?: boolean;
  /** 触发帧数上限时置 true，供 UI 提示 */
  limitHit?: boolean;
}

export interface RunCaptureArgs {
  viewport: CaptureViewportHandle;
  bounds: ModelBounds;
  config: TrajectoryConfig;
  options: CaptureOptions;
  /** 自动取景：首帧实测覆盖率偏离行业区间时，按面积反比修正距离并重拍首帧（默认开启） */
  autoFrame?: boolean;
  /** 修正回调（页面出 toast，说明"实测 x% → 已把距离修正到 y%"） */
  onRetarget?: (info: { cover0: number; cover1: number; factor: number }) => void;
  /** 自动取景预检进度：页面据此移动蓝色采集相机，并显示预检阶段 */
  onPreflight?: (pose: CameraPose, index: number, total: number) => void;
  onProgress?: (done: number, total: number, current?: CameraPose) => void;
  signal?: CaptureSignal;
}

/** 自动取景目标覆盖率（行业区间 15~75%；取 25% 是因为俯视/仰视角度轮廓更大，留出安全余量） */
const AUTO_TARGET_COVER = 0.25;
const AUTO_OK_MIN = 0.15;
const AUTO_OK_MAX = 0.45;
/** 修正步长限幅：高斯/点云轮廓随距离是超线性的，一步到位会过冲并把模型顶出画面 */
const AUTO_STEP_MIN = 0.6;
const AUTO_STEP_MAX = 1.22;
/** 单次自动取景最多重拍几帧（实测 2 步内收敛；上限 5 步兜底） */
const AUTO_MAX_STEPS = 5;
/** ★ §58：预检采样点上限（跨层跨方位采样，12 个足够覆盖 6 层 × 2 方位，又不拖慢录制） */
const AUTO_MAX_PROBES = 12;
/**
 * 自动取景的单步决策（纯函数，便于单测）：
 *   ★ 优先级 1：**不许裁切**（edgeTouch 超阈 → 一律后退）
 *   ★ 优先级 2：覆盖率落进行业区间
 * 只看覆盖率会出问题——被裁掉一半的画面，覆盖率照样能到 40%。
 */
export function autoFrameStep(q: { cover: number; edgeTouch: number; heightFill?: number; bboxH?: number; bboxW?: number }): { factor: number; done: boolean } {
  if (q.edgeTouch > QUALITY.edgeMax) return { factor: AUTO_STEP_MAX, done: false };
  // ★ §37 真 bug：改用与 frameVerdict 同一个 isTallAsset 判据（含 bboxH/bboxW>2 + hf≥0.6）。
  //   旧实现只看 hf≥0.55、不查长宽比 → 与质检报告互相矛盾（自校说合格、质检说 cover-small）。
  //   人形行业口径是「包围框高度填充 80~85%」，面积覆盖天然低于 15%，不按面积拉近避免贴脸。
  // ★ §59：与 frameVerdict 严格同口径——高瘦资产豁免不设 cover 下限。
  //   旧版残留 cover>=0.06 门槛，极细高资产(cover<0.06)会被这里拉近到触边，
  //   而质检又豁免它 → 自动取景反而破坏了本该合格的素材。
  if (isTallAsset(q)) return { factor: 1, done: true };
  if (q.cover > AUTO_OK_MAX) return { factor: AUTO_STEP_MAX, done: false };
  if (q.cover < AUTO_OK_MIN) {
    return { factor: Math.min(AUTO_STEP_MAX, Math.max(AUTO_STEP_MIN, Math.sqrt(Math.max(q.cover, 0.004) / AUTO_TARGET_COVER))), done: false };
  }
  return { factor: 1, done: true };
}

/**
 * ★ §58：自动取景预检的采样点选择——必须跨俯仰层 + 跨方位均匀取，不能按序号等间隔取 4 个。
 * 旧实现取 [0,25%,50%,75%]，球面多层轨迹里这 4 个索引会全落在底层、方位聚集在 0° 附近，
 * 漏掉高层俯视和背面半球 → 那些机位正式出帧触边，预检却判合格（用户 80 帧触边 32 帧的根因）。
 * 新策略：按 elevationDeg 分组（round 到度），每层在其方位序列里取均匀分布的代表点；
 *   总采样数上限 12，避免预检帧太多拖慢录制。
 */
export function pickProbeIndices(poses: CameraPose[], maxProbes = 12): number[] {
  const n = poses.length;
  if (n === 0) return [];
  if (n <= maxProbes) return poses.map((_, i) => i);
  // 按俯仰角分组（保留原索引）
  const layers = new Map<number, number[]>();
  poses.forEach((p, i) => {
    const el = Math.round(p.elevationDeg ?? 0);
    const arr = layers.get(el) ?? [];
    arr.push(i);
    layers.set(el, arr);
  });
  const layerKeys = [...layers.keys()].sort((a, b) => a - b);
  const perLayer = Math.max(1, Math.floor(maxProbes / Math.max(1, layerKeys.length)));
  const out: number[] = [];
  for (const key of layerKeys) {
    const idxs = layers.get(key)!;
    // 层内按方位均匀取 perLayer 个（含首尾）
    const step = idxs.length / perLayer;
    for (let k = 0; k < perLayer; k++) {
      const pos = Math.min(idxs.length - 1, Math.floor(k * step));
      out.push(idxs[pos]);
    }
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/** 执行完整抽帧流程，返回帧列表（按序号）。 */
export async function runCapture(args: RunCaptureArgs): Promise<CapturedFrame[]> {
  const { viewport, bounds, config, options, onProgress, signal, onRetarget, onPreflight } = args;
  const autoFrame = args.autoFrame !== false;
  const poses0 = planTrajectory(bounds, config);
  const out = aspectDims(options.aspect, options.captureHeight);
  const probeOut = probeDims(out);
  // ★ 全貌安全距离 × 用户距离系数（竖幅 9:16 视野最窄 → 自动拉最远；滑杆 >1 再拉远）
  const fov = options.fovDeg ?? 50;
  const useDist = orbitDistance(bounds, config, fov, aspectNum(options.aspect));
  let poses = isFinite(useDist) && useDist > 0 ? poses0.map((p) => scalePoseDistance(p, useDist)) : poses0;
  const total = Math.min(poses.length, MAX_FRAMES);
  if (poses.length > MAX_FRAMES && signal) signal.limitHit = true;
  const frames: CapturedFrame[] = [];
  const ext = options.format === 'jpeg' ? 'jpg' : 'png';

  /** 预检：低分辨率出帧 + 质检，不留缩略图；正式输出仍保持用户选定的全分辨率 */
  const probe = async (pose: CameraPose) => {
    const blob = await viewport.captureFrame(pose, {
      background: options.background,
      hideGrid: options.hideGridOnCapture,
      width: probeOut.w,
      height: probeOut.h,
      format: options.format,
      transparent: options.transparent,
      fov,
      ssaa: false,
    });
    const bmp = await createImageBitmap(blob);
    const q = analyzeBitmap(bmp, options.background, !!options.transparent);
    bmp.close();
    return q;
  };

  /**
   * ★ 自动取景（多方位预检）：只测首帧会漏掉「侧视被裁、正视刚好」的情况。
   * 取整圈的 4 个代表方位一起测，先保证**全部不裁切**，再让覆盖率落进行业区间。
   */
  if (autoFrame && total > 0) {
    // ★ §58：跨俯仰层 + 跨方位均匀采样（旧 4 索引法漏掉高层俯视/背面半球 → 触边漏检）
    const idxs = pickProbeIndices(poses.slice(0, total), AUTO_MAX_PROBES).filter((v) => v < total);
    let totalFactor = 1;
    let firstCover = -1;
    // ★ §59：与 4D(runRigCapture) 对齐——用 autoFrameStep 决策（正确处理 cover 过大→拉远），
    //   并记录 best 解，避免"1帧触边→全局拉远→过小→拉近"震荡后停在未验证极端档。
    //   评分：触边一律最差（10+edge），否则离目标覆盖越近越好。
    const scoreOf = (edge: number, cover: number) => edge > QUALITY.edgeMax ? 10 + edge : Math.abs(cover - AUTO_TARGET_COVER);
    const basePoses = poses;
    let best = { cum: 1, score: Infinity, cover: 1 };
    for (let k = 0; k <= AUTO_MAX_STEPS; k++) {
      let edgeWorst = 0;
      let coverMin = 1;
      for (let probeIndex = 0; probeIndex < idxs.length; probeIndex++) {
        while (signal?.paused && !signal.cancelled) {
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
        if (signal?.cancelled) return frames;
        const idx = idxs[probeIndex];
        onPreflight?.(poses[idx], idx, idxs.length);
        // eslint-disable-next-line no-await-in-loop
        const q = await probe(poses[idx]);
        edgeWorst = Math.max(edgeWorst, q.edgeTouch);
        coverMin = Math.min(coverMin, q.cover);
      }
      if (k === 0) firstCover = coverMin;
      // 记录当前档（预检已验证）为候选最优
      const s = scoreOf(edgeWorst, coverMin);
      if (s < best.score) best = { cum: totalFactor, score: s, cover: coverMin };
      if (k === AUTO_MAX_STEPS) break;
      // 决策用单一真源 autoFrameStep（与 autoFrameStep/4D 同口径）：
      //   触边→拉远(1.22) / 过小→拉近(0.6) / 过大→拉远(1.22) / 合格→done
      const step = autoFrameStep({ cover: coverMin, edgeTouch: edgeWorst });
      if (step.done) break;
      poses = retargetPoses(basePoses, (totalFactor * step.factor));
      totalFactor *= step.factor;
    }
    // 回到最优档（该档已被预检验证过 cover/edge），不用震荡最后一步
    if (best.cum !== totalFactor) {
      poses = retargetPoses(basePoses, best.cum);
      totalFactor = best.cum;
    }
    if (totalFactor !== 1) onRetarget?.({ cover0: firstCover, cover1: best.cover, factor: totalFactor });
  }

  /** 正式出帧：出帧 → 缩略图 → 质检（三件事共用同一次 decode） */
  const shoot = async (pose: CameraPose) => {
    const blob = await viewport.captureFrame(pose, {
      background: options.background,
      hideGrid: options.hideGridOnCapture,
      width: out.w,
      height: out.h,
      format: options.format,
      transparent: options.transparent,
      fov, // 出帧相机 FOV 与轨迹安全距离计算保持同一真源
    });
    // createImageBitmap 直接吃 Blob，避免 dataURL 二次解码；bitmap 用完立即 close 释放显存
    const bitmap = await createImageBitmap(blob);
    const dims = { w: bitmap.width, h: bitmap.height };
    const thumb = await makeThumb(bitmap);
    // ★ 质检与缩略图共用同一次 decode：不再多解一次图，单帧只多 ~2ms
    const quality = analyzeBitmap(bitmap, options.background, !!options.transparent);
    bitmap.close();
    return { blob, thumb, dims, quality };
  };

  for (let i = 0; i < total; i++) {
    // 暂停：每 120ms 轮询一次，不占 WebGL 渲染队列
    while (signal?.paused && !signal.cancelled) {
      await new Promise((r) => setTimeout(r, 120));
    }
    if (signal?.cancelled) break;
    const pose = poses[i];
    const shot = await shoot(pose);
    frames.push({
      name: `frame_${String(i + 1).padStart(4, '0')}.${ext}`,
      blob: shot.blob,
      thumb: shot.thumb,
      pose,
      width: shot.dims.w,
      height: shot.dims.h,
      quality: shot.quality,
    });

    onProgress?.(i + 1, total, poses[i]);
    // 让出一帧，避免阻塞 UI 渲染；大分辨率时也给 GC 一个窗口
    await new Promise((r) => setTimeout(r, 0));
  }
  return frames;
}

/**
 * 按同一比例整体推拉机位（自动取景用）：每台相机沿「目标中心 → 相机」方向按 factor 缩放距离。
 * 用相对因子而非绝对距离，4D 里各机位的 distanceScale 差异不会被抹平。
 */
export function retargetPoses(poses: CameraPose[], factor: number): CameraPose[] {
  return poses.map((p) => {
    const dx = p.position[0] - p.target[0];
    const dy = p.position[1] - p.target[1];
    const dz = p.position[2] - p.target[2];
    const d = Math.hypot(dx, dy, dz);
    if (!isFinite(d) || d <= 0) return p;
    return scalePoseDistance(p, Math.max(0.02, d * factor));
  });
}

// ───────────────────────── 4D 多机位「逐时刻」抽帧 ─────────────────────────

/** 4D 出帧进度（含机位与时刻，界面据此显示 cam_03 · 12/40 这类信息） */
export interface RigProgressInfo {
  camId: string;
  camIndex: number;
  /** 时刻序号（0 起） */
  moment: number;
  /** 该时刻的动态时间轴秒数 */
  timeSec: number;
  pose: CameraPose;
}

export interface RunRigCaptureArgs {
  viewport: CaptureViewportHandle;
  /** 固定机位列表（顺序 = 出帧顺序；camId 同时作为 ZIP 目录名） */
  cameras: { camId: string; pose: CameraPose }[];
  /** 每个时刻的秒数（长度 = 时刻数） */
  times: number[];
  options: CaptureOptions;
  /** 自动取景：首帧实测覆盖率偏离行业区间时，整圈同比例推拉并重拍首帧（默认开启） */
  autoFrame?: boolean;
  onRetarget?: (info: { cover0: number; cover1: number; factor: number }) => void;
  onProgress?: (done: number, total: number, info: RigProgressInfo) => void;
  signal?: CaptureSignal;
}

/**
 * 4D 素材出帧：**时刻在外层、机位在内层**。
 *
 * 这个循环顺序是硬约束：
 *   - 外层每换一个时刻，先 seekMotion(t) 把动态场景精确推到该时刻（确定性，不依赖真实时钟）；
 *   - 内层立刻把所有机位拍完，保证「同一时刻的 N 张帧」之间没有任何时间漂移。
 * 反过来（机位外层）会让不同机位落在不同时刻，训练侧拿到的时序数据直接被污染。
 *
 * 帧命名 = `<camId>/<moment:5>.png`，与 ZIP 内 images/cam_xx/ 结构一一对应。
 */
export async function runRigCapture(args: RunRigCaptureArgs): Promise<CapturedFrame[]> {
  const { viewport, times, options, onProgress, signal, onRetarget } = args;
  const autoFrame = args.autoFrame !== false;
  const out = aspectDims(options.aspect, options.captureHeight);
  const fov = options.fovDeg ?? 50;
  const cams = args.cameras.length;
  let camsList = args.cameras;
  const moments = Math.max(1, Math.min(times.length, Math.floor(RIG_MAX_FRAMES / Math.max(1, cams))));
  const total = cams * moments;
  if (times.length > moments && signal) signal.limitHit = true;
  const frames: CapturedFrame[] = [];
  const ext = options.format === 'jpeg' ? 'jpg' : 'png';
  let done = 0;

  /** 拍一张：出帧 → 缩略图 → 质检（共用一次 decode） */
  const shoot = async (pose: CameraPose) => {
    const blob = await viewport.captureFrame(pose, {
      background: options.background,
      hideGrid: options.hideGridOnCapture,
      width: out.w,
      height: out.h,
      format: options.format,
      transparent: options.transparent,
      fov,
    });
    const bitmap = await createImageBitmap(blob);
    const dims = { w: bitmap.width, h: bitmap.height };
    const thumb = await makeThumb(bitmap);
    const quality = analyzeBitmap(bitmap, options.background, !!options.transparent);
    bitmap.close();
    return { blob, thumb, dims, quality };
  };

  for (let m = 0; m < moments; m++) {
    const tSec = times[m];
    // ① 把动态场景精确推到该时刻（骨骼动画 = mixer.setTime；程序化 = 按公式摆位）
    viewport.seekMotion(tSec);
    for (let c = 0; c < cams; c++) {
      while (signal?.paused && !signal.cancelled) {
        await new Promise((r) => setTimeout(r, 120));
      }
      if (signal?.cancelled) return frames;
      const { camId, pose } = camsList[c];
      const shot = await shoot(pose);
      frames.push({
        name: `${camId}/${String(m).padStart(5, '0')}.${ext}`,
        blob: shot.blob,
        thumb: shot.thumb,
        pose,
        width: shot.dims.w,
        height: shot.dims.h,
        camId,
        moment: m,
        timeSec: tSec,
        quality: shot.quality,
      });
      done++;

      // ★ 4D 首帧闭环自动取景：整圈同比例推拉（保留各机位 distanceScale 差异）。
      //   迭代过程中会在「裁切」与「过小」之间来回试探，因此**记录最优解**而不是停在最后一步：
      //   否则震荡后的最后一次（通常是后退那次）会让主体变得很小。
      if (autoFrame && m === 0 && c === 0 && shot.quality) {
        const c0 = shot.quality.cover;
        const camBase = camsList;
        const scoreOf = (q: { cover: number; edgeTouch: number }) =>
          q.edgeTouch > QUALITY.edgeMax ? 10 + q.edgeTouch : Math.abs(q.cover - AUTO_TARGET_COVER);
        let best = { cum: 1, score: scoreOf(shot.quality), cover: c0 };
        let q = shot.quality;
        let cum = 1;
        for (let k = 0; k < AUTO_MAX_STEPS; k++) {
          const step = autoFrameStep(q);
          if (step.done) break;
          cum *= step.factor;
          camsList = camBase.map((x) => ({ camId: x.camId, pose: retargetPoses([x.pose], cum)[0] }));
          const shot2 = await shoot(camsList[0].pose);
          q = shot2.quality;
          const s = scoreOf(q);
          if (s < best.score) best = { cum, score: s, cover: q.cover };
          if (s < 0.02) break; // 已经非常接近目标，收手
        }
        // 回到最优那一档，并据此重拍首帧（保证第 0 帧与后续帧同一距离）
        camsList = camBase.map((x) => ({ camId: x.camId, pose: retargetPoses([x.pose], best.cum)[0] }));
        const finalShot = await shoot(camsList[0].pose);
        releaseFrames([frames[0]]);
        frames[0] = {
          name: frames[0].name,
          blob: finalShot.blob,
          thumb: finalShot.thumb,
          pose: camsList[0].pose,
          width: finalShot.dims.w,
          height: finalShot.dims.h,
          camId,
          moment: 0,
          timeSec: tSec,
          quality: finalShot.quality,
        };
        if (best.cum !== 1) onRetarget?.({ cover0: c0, cover1: finalShot.quality.cover, factor: best.cum });
      }

      onProgress?.(done, total, { camId, camIndex: c, moment: m, timeSec: tSec, pose: camsList[c].pose });
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  return frames;
}
