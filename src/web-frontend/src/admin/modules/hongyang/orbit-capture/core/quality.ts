// 取景/素材质检（Frame Quality）—— 回答「拍出来的东西到底够不够训练」
//
// 【为什么必须有】
// 素材生产器最容易犯的错误不是「拍不出来」，而是「拍出来了但每一张都不合格」：
// 模型贴边被裁、画面只占 3% 的小点、全黑、糊成一团。训练侧拿到这种数据只会得到漂浮噪点。
// 因此每出一帧就在这里算 4 个可量化指标，并汇总成质检报告写进 ZIP。
//
// 【指标与判定口径（对齐公开采集规范）】
//   cover        前景像素占比。行业经验：主体占画面 15%~75%，
//                太小 → 特征点少、COLMAP 匹配弱；太大（贴满）→ 没有背景可供匹配，容易漂。
//   edgeTouch    最外 2% 边框里的前景像素比例。>0 意味着模型被裁切/出画（构图废帧）。
//   blurVar      灰度 Laplacian 方差，衡量清晰度。全黑/纯色≈0，清晰渲染常见 100+。
//   brightness   平均亮度。过暗（<0.05）几乎等同于空帧。
//
// 计算在缩略图尺度（宽 192）上做：20k 像素量级，单帧 ~2ms，不会拖慢出帧。
import type { CapturedFrame, CameraPose } from './types';

export interface FrameQuality {
  /** 前景像素占比 0~1 */
  cover: number;
  /** 最外 1% 边框内的前景占比 0~1（>0 = 触边/被裁） */
  edgeTouch: number;
  /** 平均亮度 0~1 */
  brightness: number;
  /** 灰度 Laplacian 方差（清晰度） */
  blurVar: number;
  /**
   * ★ Q3 全分辨率清晰度：中心 ≤512×512 原始像素裁片的 Laplacian 方差。
   *   仅作**诊断指标**，不参与合格判定：Laplacian 反映的是「画面细节量」而非「是否对焦」，
   *   平滑陶瓷/纯色/低纹理资产的清晰帧天然很低（实测 Penguin=4.9），拿它判废会误杀训练素材。
   *   废片门仍用 192px 缩略图的 blurVar（行业拉普拉斯口径）+ 覆盖/触边。
   */
  sharpVar?: number;
  /**
   * 16×9 灰度指纹（0~255）：用来判定「同一机位不同时刻的画面到底有没有变化」。
   * 4D 素材最致命的失败不是构图差，而是**每个时刻拍到的是同一张静止图**——
   * 那种包喂给训练侧等于纯噪声，必须有指标能查出来。
   */
  fingerprint?: number[];
  /**
   * ★ 前景包围框（人形取景判据）：
   * heightFill = 前景包围框高度 / 画面高度——人形/高瘦资产的行业口径是
   * 「包围框高度填充 80~85%」，面积覆盖率（cover）对高瘦资产天然偏低会误杀，
   * 因此高瘦资产（bbox 长宽比 > 2 且 heightFill 达标）豁免 cover-small。
   */
  bboxW?: number;
  bboxH?: number;
  heightFill?: number;
}

/** 指纹网格尺寸（16×9 = 144 点：够分辨表针/手臂这类中尺度运动，内存 240 帧 ≈ 140KB） */
const FP_W = 16;
const FP_H = 9;
/** 判定「这个机位确实拍到可见运动」的门槛：单格灰度差 ≥ 此值，且这样的格子至少 TEMPORAL_MOVING_CELLS 个 */
export const TEMPORAL_STATIC_DIFF = 6;
export const TEMPORAL_MOVING_CELLS = 3;

/** 判定阈值（集中在一处，便于实测后校准） */
export const QUALITY = {
  /** 主体占画面下限：低于此值说明相机太远 / 模型太小 */
  coverMin: 0.15,
  /** 主体占画面上限：高于此值说明贴满画面，缺少背景约束 */
  coverMax: 0.75,
  /** 触边容忍：边框内前景占比 > 1.5% 视为已出画 */
  edgeMax: 0.015,
  /**
   * 清晰度下限（Laplacian 方差）——**灾难性模糊门**，不是行业 30 口径。
   * 虚拟针孔渲染无失焦/运动模糊；实测清晰帧最低 14.3（Penguin）/23.8（XBot），
   * 2px 模糊最高 2.4、4px 0.6。取 5 作为清晰/模糊分界，既不误杀平滑资产，也拦住明显糊帧。
   */
  blurMin: 5,
  /** 亮度下限（只用来排除"几乎全空"的帧；真正的空帧由 cover 判定，避免冤枉深色资产） */
  brightMin: 0.01,
} as const;

/**
 * 4D 全身体/全身物体的取景阈值：
 * 3D 物体 15% 面积覆盖不适用于 4D 人体——全身入画时面积天然只有 3~8%，
 * 但 1080p 下 3% ≈ 6 万像素，仍有足够特征；触边/模糊/亮度/时间变化仍是硬门。
 */
export const QUALITY_4D = {
  ...QUALITY,
  coverMin: 0.03,
} as const;

export type QualityThresholds = {
  coverMin: number;
  coverMax: number;
  edgeMax: number;
  blurMin: number;
  brightMin: number;
};

/** 缩略分析宽（越大越准，越慢；192 已能稳定区分贴边与糊图） */
const ANALYZE_W = 192;

const cache = { canvas: null as HTMLCanvasElement | null, ctx: null as CanvasRenderingContext2D | null };

function ctxFor(w: number, h: number): CanvasRenderingContext2D | null {
  if (!cache.canvas) {
    const c = document.createElement('canvas');
    cache.canvas = c;
    cache.ctx = c.getContext('2d', { willReadFrequently: true });
  }
  const c = cache.canvas!;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return cache.ctx;
}

/** Q3 专用独立画布：中心裁片按原始像素绘制，不能与 192px 缩略画布互相 resize */
const sharpCache = { canvas: null as HTMLCanvasElement | null, ctx: null as CanvasRenderingContext2D | null };

/**
 * 全分辨率清晰度：以主体包围框中心为裁片中心（避免主体偏一侧时裁到纯背景误判糊），
 * 取 ≤512×512 原始像素（不缩放）算 Laplacian 方差。缩略图会低通掉轻微模糊，这里直接看原始像素。
 */
function centerSharpness(bitmap: ImageBitmap, cxNorm = 0.5, cyNorm = 0.5): number {
  const cw = Math.min(512, bitmap.width);
  const ch = Math.min(512, bitmap.height);
  if (cw < 16 || ch < 16) return 0;
  if (!sharpCache.canvas) {
    const c = document.createElement('canvas');
    sharpCache.canvas = c;
    sharpCache.ctx = c.getContext('2d', { willReadFrequently: true });
  }
  const c = sharpCache.canvas!;
  if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
  const ctx = sharpCache.ctx;
  if (!ctx) return 0;
  const sx = Math.max(0, Math.min(bitmap.width - cw, Math.round(bitmap.width * cxNorm - cw / 2)));
  const sy = Math.max(0, Math.min(bitmap.height - ch, Math.round(bitmap.height * cyNorm - ch / 2)));
  ctx.clearRect(0, 0, cw, ch);
  ctx.drawImage(bitmap, sx, sy, cw, ch, 0, 0, cw, ch);
  const data = ctx.getImageData(0, 0, cw, ch).data;
  const gray = new Float32Array(cw * ch);
  for (let i = 0; i < cw * ch; i++) {
    gray[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
  }
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < ch - 1; y++) {
    for (let x = 1; x < cw - 1; x++) {
      const i = y * cw + x;
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - cw] - gray[i + cw];
      sum += lap; sum2 += lap * lap; n++;
    }
  }
  const mean = n ? sum / n : 0;
  return n ? Math.max(0, sum2 / n - mean * mean) * 10000 : 0;
}

/** 解析背景色（#rgb / #rrggbb）→ [r,g,b] */
function parseHex(hex: string): [number, number, number] {
  const s = (hex || '#000000').replace('#', '');
  const v = s.length === 3
    ? [parseInt(s[0] + s[0], 16), parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16)]
    : [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  return v.map((n) => (Number.isFinite(n) ? n : 0)) as [number, number, number];
}

/**
 * 单帧质检。bitmap 由调用方提供（抽帧流程本来就要 decode 一次做缩略图，这里复用同一份）。
 * 透明背景（transparent PNG）时以 alpha>8 作为前景判据，不依赖背景色。
 */
export function analyzeBitmap(bitmap: ImageBitmap, background: string, transparent = false): FrameQuality {
  const w = Math.min(ANALYZE_W, bitmap.width);
  const h = Math.max(1, Math.round((bitmap.height / bitmap.width) * w));
  const ctx = ctxFor(w, h);
  if (!ctx) return { cover: 0, edgeTouch: 0, brightness: 0, blurVar: 0 };
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const [br, bg, bb] = parseHex(background);
  // ★ 暗色主体 + 深色背景（黑底 + 暗灰金机器人实测只识别出高光部分，覆盖率被低估到 5%）：
  //   除「与背景色的 RGB 距离」外，再补一条「明显比背景亮」通道 —— 黑底上任何 lum>0.06 的
  //   像素必然属于主体（背景本身是均匀纯色，不会自己发光）。两条通道 OR 起来才算前景。
  const bgLum = (0.299 * br + 0.587 * bg + 0.114 * bb) / 255;
  const lumThresh = Math.max(0.06, bgLum + 0.05);

  const gray = new Float32Array(w * h);
  const fg = new Uint8Array(w * h);
  let fgCount = 0;
  let brightSum = 0;
  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], a = data[i * 4 + 3];
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    gray[i] = lum;
    brightSum += lum;
    // 前景判定：透明图看 alpha；不透明图看「与背景色的 RGB 距离」或「明显比背景亮」
    const dist = Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb);
    const isFg = transparent
      ? a > 8
      : dist > 24 || lum > lumThresh;
    if (isFg) { fg[i] = 1; fgCount++; }
  }

  // 触边检测：最外 1% 边框内的前景。
  // ★ 为什么是 1% 而不是更宽：高瘦主体（人形/树干）为了占满高度，头顶/脚底天然贴近上下边，
  //   用 2% 边框会把「合格构图」误判成出画；真正被裁切时最外圈 1~2px 一定有前景，仍能抓到。
  const m = Math.max(1, Math.round(Math.min(w, h) * 0.01));
  let edgeFg = 0, edgeTotal = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x >= m && x < w - m && y >= m && y < h - m) continue;
      edgeTotal++;
      if (fg[y * w + x]) edgeFg++;
    }
  }

  // 灰度 Laplacian（4 邻域）方差：清晰图边缘二阶响应大，糊图/纯色接近 0
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
      sum += lap; sum2 += lap * lap; n++;
    }
  }
  const mean = n ? sum / n : 0;
  const blurVar = n ? Math.max(0, sum2 / n - mean * mean) * 10000 : 0; // 缩放到易读量级

  // ★ 前景包围框（人形判据）：fg mask 的最小外接矩形 → 高度填充率
  let minX = w, maxX = -1, minY = h, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!fg[y * w + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const hasBbox = maxX >= minX && maxY >= minY;
  const bboxW = hasBbox ? maxX - minX + 1 : 0;
  const bboxH = hasBbox ? maxY - minY + 1 : 0;
  const heightFill = hasBbox ? +(bboxH / h).toFixed(4) : 0;
  // Q3：以主体中心取全分辨率裁片；没有前景时退回画面中心
  const sharpVar = +centerSharpness(
    bitmap,
    hasBbox ? (minX + maxX + 1) / (2 * w) : 0.5,
    hasBbox ? (minY + maxY + 1) / (2 * h) : 0.5,
  ).toFixed(1);

  // 16×9 灰度指纹：给「同机位跨时刻是否真的在变」用（降采样后按块平均）
  const fp: number[] = [];
  for (let by = 0; by < FP_H; by++) {
    for (let bx = 0; bx < FP_W; bx++) {
      const x0 = Math.floor((bx * w) / FP_W);
      const x1 = Math.max(x0 + 1, Math.floor(((bx + 1) * w) / FP_W));
      const y0 = Math.floor((by * h) / FP_H);
      const y1 = Math.max(y0 + 1, Math.floor(((by + 1) * h) / FP_H));
      let s = 0; let c = 0;
      for (let y = y0; y < y1 && y < h; y++) for (let x = x0; x < x1 && x < w; x++) { s += gray[y * w + x]; c++; }
      fp.push(Math.round((s / Math.max(1, c)) * 255));
    }
  }

  return {
    cover: +(fgCount / (w * h)).toFixed(4),
    edgeTouch: +(edgeTotal ? edgeFg / edgeTotal : 0).toFixed(4),
    brightness: +(brightSum / (w * h)).toFixed(4),
    blurVar: +blurVar.toFixed(1),
    sharpVar,
    bboxW,
    bboxH,
    heightFill,
    fingerprint: fp,
  };
}

/**
 * ★ 单一真源：高瘦资产（人形）豁免判据——autoFrameStep（自动取景）与 frameVerdict（质检）
 *   必须共用，否则会出现「取景自校说合格、质检报告说 cover-small 不合格」的自相矛盾（§37）。
 *   口径：包围框长宽比 > 2 且高度填充 ≥ 60%；人形行业看高度填充 80~85% 而非面积。
 */
export function isTallAsset(q: { heightFill?: number; bboxH?: number; bboxW?: number }): boolean {
  return (q.heightFill ?? 0) >= 0.6 && (q.bboxH ?? 0) > 0 && (q.bboxH ?? 0) / Math.max(1, q.bboxW ?? 1) > 2;
}

/** 单帧是否合格（并给出不合格原因，便于 UI 直接说人话） */
export function frameVerdict(
  q: FrameQuality,
  thresholds: QualityThresholds = QUALITY,
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  // ★ 高瘦资产豁免：包围框长宽比 > 2 且高度填充 ≥ 60% 的人形/高瘦主体，
  //   面积覆盖率天然低于 15%（人形行业口径是高度填充 80~85%，不是面积）——不误杀。
  const tallAsset = isTallAsset(q);
  if (q.cover < thresholds.coverMin && !tallAsset) reasons.push('cover-small');
  if (q.cover > thresholds.coverMax) reasons.push('cover-large');
  if (q.edgeTouch > thresholds.edgeMax) reasons.push('edge-cut');
  // sharpVar 只做诊断；模糊门用实测分界（清晰≥14.3 / 2px≤2.4，取 5）
  if (q.blurVar < thresholds.blurMin) reasons.push('blur');
  // ★ sharpVar 只做诊断：平滑/低纹理资产的清晰帧也可能 <30（Penguin 实测 4.9），
  //   用它判废会把合格训练素材误杀；废片门保留缩略图 blurVar。
  if (q.brightness < thresholds.brightMin) reasons.push('dark');
  return { ok: reasons.length === 0, reasons };
}

export interface TemporalCheck {
  /** 实际参与比较的机位数 */
  camsChecked: number;
  /** 每个机位的指纹差异：mean = 全画面平均，max = 单格最大，cells = 明显变化的格子数 */
  perCam: { camId: string; mean: number; max: number; cells: number }[];
  /** 「确实拍到运动」的机位数（max ≥ 阈值） */
  camsMoving: number;
  /** 全场「单格最大差」的最大值（仅展示用） */
  maxDiff: number;
  /** true = 多数机位各时刻几乎一致 → 这份 4D 素材没有可用的时间维度 */
  staticScene: boolean;
}

export interface QualityReport {
  frames: number;
  analyzed: number;
  coverAvg: number; coverMin: number; coverMax: number;
  /** ★ §57：高瘦资产帧占比（isTallAsset 判据）——人形面积覆盖天然低，不该反推"拉近" */
  tallAssetRatio: number;
  edgeTouchAvg: number;
  blurAvg: number;
  /** 不合格帧（序号 + 原因），用于界面点名 */
  failed: { index: number; name: string; reasons: string[] }[];
  passRate: number;
  thresholds: QualityThresholds;
  /** 方位/俯仰覆盖度（按 30° / 60° 分箱的前景帧计数），用于判断机位是否分布均匀 */
  elevationHistogram: { bin: string; count: number }[];
  azimuthHistogram: { bin: string; count: number }[];
  /** 4D 专用：时间维度是否真实存在（3DGS 环绕没有 camId，此项为 null） */
  temporal: TemporalCheck | null;
  note: string;
}

/** 两张指纹的差异：mean = 平均绝对差，max = 单格最大差，cells = 「明显变化」的格子数（0~255） */
function fingerprintDiff(a: number[], b: number[]): { mean: number; max: number; cells: number } {
  const n = Math.min(a.length, b.length);
  if (!n) return { mean: 0, max: 0, cells: 0 };
  let s = 0;
  let mx = 0;
  let cells = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(a[i] - b[i]);
    s += d;
    if (d > mx) mx = d;
    if (d >= TEMPORAL_STATIC_DIFF) cells++;
  }
  return { mean: s / n, max: mx, cells };
}

/**
 * 4D 时间维度校验：同一机位各时刻的指纹差异。
 *
 * ★ 为什么同时看「最大单格差」和「变化格子数」：
 *   主体只占画面 11~18% 时，运动只影响 144 格里的少数几格，全画面平均差会被背景稀释（实测数字人仅 0.64）；
 *   而手表这类「只有表针在动」的动画，最大单格差能到 10 但只涉及 1~2 格——两者的区别正是**变化格子数**。
 */
function checkTemporal(frames: CapturedFrame[]): TemporalCheck | null {
  const groups = new Map<string, CapturedFrame[]>();
  for (const f of frames) {
    if (!f.camId || !f.quality?.fingerprint) continue;
    const arr = groups.get(f.camId) ?? [];
    arr.push(f);
    groups.set(f.camId, arr);
  }
  if (groups.size === 0) return null;
  const perCam: { camId: string; mean: number; max: number; cells: number }[] = [];
  for (const [camId, arr] of groups) {
    if (arr.length < 2) continue;
    const sorted = [...arr].sort((a, b) => (a.moment ?? 0) - (b.moment ?? 0));
    let best = { mean: 0, max: 0, cells: 0 };
    // 逐对相邻时刻比较，取「变化格子数最多」的一对（避免末帧回到起始姿态时误判为静止）
    for (let i = 1; i < sorted.length; i++) {
      const d = fingerprintDiff(sorted[i - 1].quality!.fingerprint!, sorted[i].quality!.fingerprint!);
      if (d.cells > best.cells || (d.cells === best.cells && d.max > best.max)) best = d;
    }
    perCam.push({ camId, mean: +best.mean.toFixed(2), max: best.max, cells: best.cells });
  }
  if (perCam.length === 0) return null;
  // ★ 变化格子数的门槛要跟着主体大小走：主体只占 5~10% 画面时，动作只影响 1~2 个格子
  //   （X Bot 4 机位实测「无变化」就是被固定 3 格门槛冤枉的），此时 1 格有明显变化就足够证明在动；
  //   主体够大（≥15%）时仍要求 ≥3 格，防止「表针一格」这种伪运动蒙混过关。
  const avgCover = frames.reduce((a, f) => a + (f.quality?.cover ?? 0), 0) / Math.max(1, frames.length);
  const cellsNeed = avgCover < 0.1 ? 1 : TEMPORAL_MOVING_CELLS;
  const maxDiff = Math.max(...perCam.map((p) => p.max));
  const camsMoving = perCam.filter((p) => p.cells >= cellsNeed).length;
  const need = Math.max(1, Math.ceil(perCam.length / 2));
  return {
    camsChecked: perCam.length,
    perCam,
    camsMoving,
    maxDiff: +maxDiff.toFixed(1),
    staticScene: camsMoving < need,
  };
}

function histo(values: number[], step: number, lo: number, hi: number): { bin: string; count: number }[] {
  const bins = new Map<string, number>();
  for (let v = lo; v < hi; v += step) bins.set(`${v}~${v + step}`, 0);
  for (const v of values) {
    // ★ §37 真 bug：v 恰好等于 hi（如俯仰 90° / 方位 360°）时，旧实现会算出
    //   k=hi 并凭空新建 "hi~hi+step" 越界分箱。钳到预置的最后一个 bin 内。
    //   注意不能用 Number.EPSILON（hi-EPSILON 在浮点下仍等于 hi），用 step 的 1/1000。
    const clamped = Math.max(lo, Math.min(hi - step / 1000, v));
    const k = Math.floor((clamped - lo) / step) * step + lo;
    const key = `${k}~${k + step}`;
    bins.set(key, (bins.get(key) ?? 0) + 1);
  }
  return [...bins.entries()].map(([bin, count]) => ({ bin, count }));
}

/**
 * 汇总质检报告。
 * @param frames 已带 quality 的帧
 * @param poses 可选：与帧同序的位姿（4D 时同一机位多时刻会被重复计数，这里只统计一次机位分布，
 *              故传入「每台机位一个位姿」更合适；传帧位姿也能看趋势）
 */
export function buildQualityReport(
  frames: CapturedFrame[],
  poses?: CameraPose[],
  thresholds: QualityThresholds = QUALITY,
): QualityReport {
  const qs = frames.map((f) => f.quality).filter((q): q is FrameQuality => !!q);
  const n = qs.length;
  const failed: QualityReport['failed'] = [];
  frames.forEach((f, i) => {
    if (!f.quality) return;
    const v = frameVerdict(f.quality, thresholds);
    if (!v.ok) failed.push({ index: i, name: f.name, reasons: v.reasons });
  });
  // 只对数值型指标求和（fingerprint 是数组，不参与）
  const sum = (k: 'cover' | 'edgeTouch' | 'blurVar' | 'brightness') => qs.reduce((a, q) => a + q[k], 0);
  const covers = qs.map((q) => q.cover);
  const el = (poses ?? frames.map((f) => f.pose)).map((p) => p.elevationDeg);
  const az = (poses ?? frames.map((f) => f.pose)).map((p) => p.azimuthDeg);
  return {
    frames: frames.length,
    analyzed: n,
    coverAvg: n ? +(sum('cover') / n).toFixed(4) : 0,
    coverMin: n ? +Math.min(...covers).toFixed(4) : 0,
    coverMax: n ? +Math.max(...covers).toFixed(4) : 0,
    // ★ §57：多数帧是高瘦资产 → 面积覆盖低是正常现象，不是"太远"，反推修正会误拉近出画
    tallAssetRatio: n ? +(qs.filter(isTallAsset).length / n).toFixed(4) : 0,
    edgeTouchAvg: n ? +(sum('edgeTouch') / n).toFixed(4) : 0,
    blurAvg: n ? +(sum('blurVar') / n).toFixed(1) : 0,
    failed,
    passRate: n ? +((n - failed.length) / n).toFixed(4) : 0,
    thresholds,
    elevationHistogram: histo(el, 30, -90, 90),
    azimuthHistogram: histo(az, 30, 0, 360),
    temporal: checkTemporal(frames),
    note: 'Heuristic framing QA (foreground coverage / edge cut / Laplacian sharpness / brightness) on a 192px downsample. Thresholds follow public capture guides: subject 15–75% of frame, no edge cropping, sharp frames only. For 4D, temporal check compares per-camera 16×9 gray fingerprints across moments: near-zero difference means the material has no time axis and must not be used for 4D training.',
  };
}

/**
 * ★ §56：从已拍帧的质检报告反推最优相机距离（"录完了才发现太小，怎么修"）。
 * 原理：模型在画面中的面积 ≈ 与距离平方成反比 → cover ∝ 1/d²。
 *   要把覆盖率从 c0 提到目标 ct，距离乘 sqrt(c0/ct)。
 * @param report 已拍帧的质检报告
 * @param targetCover 目标覆盖率（默认取 QUALITY 区间中位 (0.15+0.75)/2=0.45，兼顾特征点与背景）
 * @returns factor（乘到当前距离系数上）+ 预期前后覆盖率；已合格或数据无效返回 null
 */
export function suggestFramingFix(
  report: QualityReport,
  targetCover = (QUALITY.coverMin + QUALITY.coverMax) / 2,
): { factor: number; coverBefore: number; coverAfter: number; kind: 'too-small' | 'too-large' } | null {
  const c0 = report.coverAvg;
  if (!isFinite(c0) || c0 <= 0.001) return null; // 空/全黑帧无从反推
  const ct = Math.max(0.05, Math.min(0.9, targetCover));
  // ★ §57：与 frameVerdict 合格区间严格一致——落在 [coverMin, coverMax] 内不修，
  //   否则会出现"合格率100%却提示一键修正"的自相矛盾（旧 ±15% 容差区间是合格区间的真子集，会误报）。
  if (c0 >= QUALITY.coverMin && c0 <= QUALITY.coverMax) return null;
  // ★ §57：高瘦资产（人形）面积覆盖天然低，frameVerdict/autoFrameStep 都豁免它；
  //   这里若按 cover 反推"拉近"会把人形贴脸出画（回归 §37）——多数帧是高瘦资产时，偏小不修。
  const tall = (report.tallAssetRatio ?? 0) >= 0.5;
  if (tall && c0 < QUALITY.coverMin) return null;
  const raw = Math.sqrt(c0 / ct);
  const factor = Math.max(0.4, Math.min(2.5, raw)); // clamp 防极端
  if (Math.abs(factor - 1) < 0.02) return null;
  return {
    factor: +factor.toFixed(3),
    coverBefore: +c0.toFixed(4),
    coverAfter: +Math.min(0.95, c0 / (factor * factor)).toFixed(4),
    // ★ §57：kind 按 factor 判定（<1 拉近=too-small，>1 拉远=too-large），
    //   不能用 c0<coverMin：c0 落在 [coverMin, 目标) 时 factor<1 却会被误标 too-large。
    kind: factor < 1 ? 'too-small' : 'too-large',
  };
}

/** 一行摘要文案（toast / 抽屉徽标用）：覆盖 17.3~31.2% · 触边 0 帧 · 模糊 0 帧 */
export function reportSummary(r: QualityReport): {
  cover: string; edge: number; blur: number; dark: number; pass: number;
  /**
   * ★ 不合格主因（数量最多的原因）：合格率不再是干巴巴的数字，直接告诉用户「为什么 + 怎么改」
   *   ★ §58：adviceKey 给出**消解跨指标矛盾后**的正确建议文案 key（消费处优先用它）。
   */
  top: { key: string; count: number; adviceKey?: string } | null;
} {
  const cnt = (k: string) => r.failed.filter((f) => f.reasons.includes(k)).length;
  let top: { key: string; count: number; adviceKey?: string } | null = null;
  for (const k of ['cover-small', 'cover-large', 'edge-cut', 'blur', 'dark'] as const) {
    const c = cnt(k);
    if (c > (top?.count ?? 0)) top = { key: k, count: c };
  }
  // ★ §58：触边 + 覆盖已偏低时，"拉远/缩小模型"会让覆盖更低——建议与该批数据自相矛盾。
  //   此时正确方向是检查旋转中心/分层取景是否让细长模型在斜视角出画，而非继续拉远。
  if (top?.key === 'edge-cut' && r.coverAvg < QUALITY.coverMin) {
    top = { ...top, adviceKey: 'qa.r.edge-cut-lowcover' };
  }
  return {
    cover: `${(r.coverMin * 100).toFixed(1)}~${(r.coverMax * 100).toFixed(1)}%`,
    edge: cnt('edge-cut'),
    blur: cnt('blur'),
    dark: cnt('dark'),
    pass: r.passRate,
    top,
  };
}
