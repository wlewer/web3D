// 自动取景参数推荐引擎（纯函数，零 React/three/DOM 依赖）
// 施工规格：`.workbuddy/docs/orbit-capture-自动参数填充-社区对标与落地设计-2026-11-18.md` §4
// 定位：前馈初值。只给建议、只填未锁定字段；出帧后的 autoFrame 闭环纠偏仍是兜底（规格 §2.2）。
import type { ModelBounds, TrajectoryConfig } from './types';
import { RIG_MAX_FRAMES, recommendRigTiming } from './rig';

const EPS = 1e-6;
/** 4D 推荐时刻数的基准帧率（与 defaultRig 的 10fps 同口径） */
const DEFAULT_TIMELINE_FPS = 10;
/** 环间目标重叠率（Aholo/Polycam/RealityScan 均给 70~75%） */
const OVERLAP_TARGET = 0.7;

export type ShapeKind = 'TALL' | 'FLAT' | 'CUBIC' | 'WIDE';
/** 手动形态覆盖（自动分类对 T-pose 人形失效时的出口，D20/D21） */
export type ShapeOverride = Exclude<ShapeKind, 'WIDE'>;

export interface ShapeInfo {
  /** 主类只有三种；WIDE 仅作为 aspectWD>2 的附加标记（见 wide 字段） */
  kind: Exclude<ShapeKind, 'WIDE'>;
  /** h=sy；w=max(sx,sz)；d=min(sx,sz) */
  h: number;
  w: number;
  d: number;
  aspectHW: number;
  aspectWD: number;
  /** 横宽标记：aspectWD > 2（采样数需上调） */
  wide: boolean;
}

export interface FramingSuggestion {
  shape: ShapeInfo;
  /** 3D 轨迹补丁：只含建议改的字段。★ 含 mode：分层/俯仰参数只有在 spherical 下才生效 */
  traj: Partial<Pick<TrajectoryConfig,
    'mode' | 'radiusScale' | 'samplesPerRing' | 'tierCount' | 'elevationMinDeg' | 'elevationMaxDeg'>>;
  /** 建议画幅（用户可拒绝） */
  aspect: '16:9' | '1:1' | '9:16';
  /** 4D rig 补丁 */
  rig: {
    cameraCount: number;
    /** 0 = 沿用现有「按包围球自动推导」语义 */
    radiusOverride: number;
    elevationDeg: number;
    elevationMaxDeg: number;
    tierCount: number;
    timelineFps: number;
    /** 仅在给出动作周期时出现 */
    moments?: number;
    /** 为覆盖完整周期而降低机位数时置 true（UI 必须提示） */
    reducedCameras?: boolean;
    /** 按周期算出的期望时刻数（reducedCameras 时用于说明） */
    wantedMoments?: number;
  };
  /** 面向用户的解释文案键（i18n key） */
  reasonKey: string;
}

/** 形态分类：先主轴（TALL/FLAT/CUBIC 互斥），横宽只作附加标记（规格 §4.2） */
export function classifyShape(size: [number, number, number]): ShapeInfo {
  const [sx, sy, sz] = size;
  const h = Math.max(Math.abs(sy), EPS);
  const ax = Math.max(Math.abs(sx), EPS);
  const az = Math.max(Math.abs(sz), EPS);
  const w = Math.max(ax, az);
  const d = Math.min(ax, az);
  const aspectHW = h / w;
  const aspectWD = w / d;
  const kind: ShapeInfo['kind'] = aspectHW > 1.6 ? 'TALL' : aspectHW < 0.45 ? 'FLAT' : 'CUBIC';
  return { kind, h, w, d, aspectHW, aspectWD, wide: aspectWD > 2 };
}

/**
 * 采样数反解：严格是 trajectory.ts `ringOverlap` 的逆运算
 *   overlap = 1 − (360/N)/hfov  ⟹  N ≥ 360 / (hfov·(1−overlap))
 * hfov 与 ringOverlap 同一公式（垂直 FOV + 画幅推导水平 FOV）。
 */
export function samplesForOverlap(
  overlapTarget: number,
  fovDeg: number,
  aspect: number,
  shape: ShapeInfo,
): number {
  const fov = isFinite(fovDeg) && fovDeg > 0 ? fovDeg : 50;
  const asp = isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const ov = isFinite(overlapTarget) ? Math.max(0, Math.min(0.95, overlapTarget)) : OVERLAP_TARGET;
  const vHalf = (fov * Math.PI) / 360;
  const hfov = (Math.atan(Math.tan(vHalf) * asp) * 360) / Math.PI;
  let n = Math.ceil(360 / Math.max(1e-6, hfov * (1 - ov)));
  // 形态修正（工程近似，P4 用真实模型标定）：
  //   只允许「上调」修正。TALL 曾计划 ×0.85「少拍」，但那会把刚满足 70% 的 N 降回去
  //   （9:16 下 41→35 ⟹ 实测重叠 65%），直接违反行业硬指标（v2 修订）。
  if (shape.kind === 'FLAT') n = Math.round(n * 1.15);
  if (shape.aspectWD > 2) n = Math.round(n * 1.2);
  // 上限：50° 垂直 FOV / 9:16 时 hfov≈29.4°，70% 重叠需 N≈41；48 上限其实够用，
  // 改 120 只是给更窄 FOV/未来画幅留余量（不会降低当前任何档位的重叠率）。
  return Math.max(12, Math.min(120, n));
}

function validSize(size: unknown): size is [number, number, number] {
  if (!Array.isArray(size) || size.length !== 3) return false;
  const ok = size.every((v) => typeof v === 'number' && isFinite(v) && v >= 0);
  return ok && Math.max(...(size as number[])) > EPS;
}

/**
 * 主入口：模型三轴尺寸 → 参数推荐初值。
 * 返回 null = 不推荐（size 缺失/非法），调用方保持现有参数即可（安全降级）。
 */
export function suggestFraming(
  bounds: ModelBounds | null | undefined,
  fovDeg: number,
  aspect: '16:9' | '1:1' | '9:16',
  motionPeriodSec?: number,
  shapeOverride?: ShapeOverride,
): FramingSuggestion | null {
  const size = bounds?.size;
  if (!validSize(size)) return null;
  const base = classifyShape(size);
  // 手动形态覆盖：尺寸/横宽标记保留，只替换主类（T-pose 人形 bbox h/w≈1.0 的出口）
  const shape: ShapeInfo = shapeOverride ? { ...base, kind: shapeOverride } : base;

  // ★ 先定建议画幅，再用「建议画幅」反解采样数：
  //   TALL 推荐 9:16 后水平 FOV 变窄，若仍按旧画幅算 N、再叠加 TALL 少拍，
  //   实际重叠会从 70% 跌到 12.5%（ringOverlap(14, 50, 9/16)=0.125）。
  const suggestedAspect: FramingSuggestion['aspect'] =
    shape.kind === 'TALL' ? '9:16' : shape.kind === 'FLAT' ? '16:9' : aspect;
  const samplesPerRing = samplesForOverlap(OVERLAP_TARGET, fovDeg, aspectToNum(suggestedAspect), shape);
  // ★ 4D 推荐下限 12 台：默认 2 层时必须 6+6 才有约 24% 层重叠；
  //   8/10 台在两层下只能分到 4~5 台/层（0~9%），推荐值本身就不达可用口径。
  const cameraCount = Math.max(12, Math.min(24, Math.round(samplesPerRing / 2)));

  let traj: FramingSuggestion['traj'];
  let rig: FramingSuggestion['rig'];
  let reasonKey: string;

  switch (shape.kind) {
    case 'TALL':
      traj = { mode: 'spherical', radiusScale: 1, samplesPerRing, elevationMinDeg: -60, elevationMaxDeg: 60, tierCount: 5 };
      rig = { cameraCount, radiusOverride: 0, elevationDeg: -30, elevationMaxDeg: 75, tierCount: 4, timelineFps: DEFAULT_TIMELINE_FPS };
      reasonKey = 'framing.reasonTall';
      break;
    case 'FLAT':
      traj = { mode: 'spherical', radiusScale: 1, samplesPerRing, elevationMinDeg: 0, elevationMaxDeg: 60, tierCount: 3 };
      rig = { cameraCount, radiusOverride: 0, elevationDeg: 15, elevationMaxDeg: 45, tierCount: 2, timelineFps: DEFAULT_TIMELINE_FPS };
      reasonKey = 'framing.reasonFlat';
      break;
    default:
      // CUBIC：层数沿用现有自动推导（tierCount=0），画幅不改（避免无谓变更）
      traj = { mode: 'spherical', radiusScale: 1, samplesPerRing, elevationMinDeg: -45, elevationMaxDeg: 45, tierCount: 0 };
      rig = { cameraCount, radiusOverride: 0, elevationDeg: 0, elevationMaxDeg: 60, tierCount: 0, timelineFps: DEFAULT_TIMELINE_FPS };
      reasonKey = shape.wide ? 'framing.reasonWide' : 'framing.reasonCubic';
      break;
  }

  // 时刻数：只有拿到动作周期才推导（不臆测）；在 480 帧内保证覆盖完整周期，必要时降机位
  if (typeof motionPeriodSec === 'number' && isFinite(motionPeriodSec) && motionPeriodSec > 0) {
    const timing = recommendRigTiming(cameraCount, motionPeriodSec, DEFAULT_TIMELINE_FPS, RIG_MAX_FRAMES);
    rig.cameraCount = timing.cameraCount;
    rig.moments = timing.moments;
    rig.timelineFps = timing.timelineFps;
    rig.reducedCameras = timing.reducedCameras;
    rig.wantedMoments = timing.wantedMoments;
  }

  return { shape, traj, aspect: suggestedAspect, rig, reasonKey };
}

function aspectToNum(a: '16:9' | '1:1' | '9:16'): number {
  if (a === '1:1') return 1;
  if (a === '9:16') return 9 / 16;
  return 16 / 9;
}
