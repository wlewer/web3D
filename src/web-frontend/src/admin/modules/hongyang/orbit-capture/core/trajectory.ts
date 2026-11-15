// 轨迹规划器：根据模型包围信息与配置，生成相机位姿序列。
// 这是本模块差异化于 dx.gl 的核心：球面环绕带间距（俯仰 10/15/30° 可调）。
import type { CameraPose, ModelBounds, TrajectoryConfig } from './types';

const DEG2RAD = Math.PI / 180;

/**
 * 生成完整相机位姿序列。
 *
 * - horizontal：固定俯仰（取 elevationMin/Max 的中值，默认 0°），绕 Y 轴均匀扫一圈。
 * - spherical：从 elevationMin 到 elevationMax，按 bandGapDeg 切分俯仰圈；
 *              每圈按 samplesPerRing 均匀取方位角。圈数 = floor((max-min)/gap)+1。
 * - fibonacci：在球面上均匀撒 fibonacciCount 个点（无空洞，适合 NeRF/3DGS 训练）。
 *
 * 默认 bandGapDeg=30、samplesPerRing=36、elevation -75~75 → 6 圈；
 * 每圈按 cos(俯仰) 缩放采样：-75°/75°≈9、-45°/45°≈25、-15°/15°≈35，合计 ≈138 帧。
 */
export function planTrajectory(bounds: ModelBounds, cfg: TrajectoryConfig): CameraPose[] {
  const { center, radius } = bounds;
  // 中间基准距离：仅用于生成方位/俯仰角；最终距离一律由调用方用 orbitDistance() 重定位
  const dist = radius * 2.4;
  const [cx, cy, cz] = center;
  const up: [number, number, number] = [0, 1, 0];
  const poses: CameraPose[] = [];
  const span = azimuthSpan(cfg);

  if (cfg.mode === 'horizontal') {
    const el = ((cfg.elevationMinDeg + cfg.elevationMaxDeg) / 2) * DEG2RAD;
    pushRing(poses, cx, cy, cz, dist, el, scaledSamples(cfg.samplesPerRing, el, span), up, el / DEG2RAD, span);
  } else if (cfg.mode === 'fibonacci') {
    const n = Math.max(8, cfg.fibonacciCount);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (i / (n - 1)) * 2; // 1 → -1
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = golden * i;
      const x = Math.cos(theta) * r;
      const z = Math.sin(theta) * r;
      const elevationDeg = Math.asin(Math.max(-1, Math.min(1, y))) / DEG2RAD;
      const azimuthDeg = (theta / DEG2RAD) % 360;
      poses.push({
        position: [cx + x * dist, cy + y * dist, cz + z * dist],
        target: center,
        up,
        elevationDeg,
        azimuthDeg,
      });
    }
  } else {
    // spherical：按带间距切分俯仰圈
    // ★ 变量名必须用 spanEl：若复用外层的 span（方位跨度）会被遮蔽，
    //   导致采样数按 150/360 缩水、方位只扫 0~150°，与 estimateFrameCount 不一致。
    const spanEl = cfg.elevationMaxDeg - cfg.elevationMinDeg;
    const rings = Math.max(1, Math.floor(spanEl / cfg.bandGapDeg) + 1);
    for (let r = 0; r < rings; r++) {
      const elDeg = cfg.elevationMinDeg + (rings === 1 ? 0 : (r / (rings - 1)) * spanEl);
      const el = elDeg * DEG2RAD;
      // 高纬度圈稍减采样，保持单位面积密度大致均匀（cos 缩放）；半圈时按跨度等比减少
      const ringSamples = scaledSamples(cfg.samplesPerRing, el, span);
      pushRing(poses, cx, cy, cz, dist, el, ringSamples, up, elDeg, span);
    }
  }
  return poses;
}

/** 方位跨度：只认 360 / 180，其余值夹到合法范围，避免配置异常导致空轨迹 */
export function azimuthSpan(cfg: TrajectoryConfig): number {
  const s = Number(cfg.azimuthSpanDeg);
  if (!isFinite(s) || s <= 0) return 360;
  return Math.max(30, Math.min(360, s));
}

function scaledSamples(base: number, elRad: number, span: number): number {
  return Math.max(3, Math.round(base * Math.cos(elRad) * (span / 360)));
}

function pushRing(
  out: CameraPose[],
  cx: number, cy: number, cz: number,
  dist: number, el: number, count: number,
  up: [number, number, number], elevationDeg = el / DEG2RAD, spanDeg = 360,
): void {
  for (let a = 0; a < count; a++) {
    const azDeg = (a / count) * spanDeg;
    const az = azDeg * DEG2RAD;
    const horiz = Math.cos(el) * dist;
    const y = Math.sin(el) * dist;
    const x = horiz * Math.cos(az);
    const z = horiz * Math.sin(az);
    out.push({
      position: [cx + x, cy + y, cz + z],
      target: [cx, cy, cz],
      up,
      elevationDeg,
      azimuthDeg: azDeg,
    });
  }
}

/**
 * 仅计算总帧数（不生成位姿），用于 UI 实时预览。
 * 与 planTrajectory 的球面圈数公式保持一致。
 */
export function estimateFrameCount(cfg: TrajectoryConfig): number {
  const span = azimuthSpan(cfg);
  if (cfg.mode === 'horizontal') return scaledSamples(cfg.samplesPerRing, 0, span);
  if (cfg.mode === 'fibonacci') return Math.max(8, cfg.fibonacciCount);
  const spanEl = cfg.elevationMaxDeg - cfg.elevationMinDeg;
  const rings = Math.max(1, Math.floor(spanEl / cfg.bandGapDeg) + 1);
  let total = 0;
  for (let r = 0; r < rings; r++) {
    const elDeg = cfg.elevationMinDeg + (rings === 1 ? 0 : (r / (rings - 1)) * spanEl);
    const el = elDeg * DEG2RAD;
    total += scaledSamples(cfg.samplesPerRing, el, span);
  }
  return total;
}

/** 画幅 → 数值宽高比（用于 FOV 安全距离计算） */export function aspectNum(a: '16:9' | '1:1' | '9:16'): number {
  if (a === '1:1') return 1;
  if (a === '9:16') return 9 / 16;
  return 16 / 9;
}

/**
 * 保证模型「全貌入镜」的相机安全距离：
 * 由垂直 FOV + 当前画幅推导水平 FOV，取较窄的一方，确保包围球完整落在视锥内。
 * margin 留 12% 呼吸边（避免贴边裁切）。竖幅 9:16 视野最窄 → 距离自动最大。
 */
export function captureDistance(bounds: ModelBounds, fovDeg: number, aspect: number, margin = 1.15): number {
  const vHalf = (fovDeg * DEG2RAD) / 2;
  const hHalf = Math.atan(Math.tan(vHalf) * aspect);
  const half = Math.min(vHalf, hHalf);
  if (!isFinite(half) || half <= 0) return bounds.radius * 2.4;
  return (bounds.radius / Math.sin(half)) * margin;
}

/**
 * 最终机位距离（单一真源）：全貌安全距离 × 用户距离系数。
 * 抽帧 / 轨迹可视化 / 预览播放都必须走这里，避免「距离系数」被安全距离覆盖导致滑杆无效。
 */
export function orbitDistance(
  bounds: ModelBounds, cfg: TrajectoryConfig, fovDeg: number, aspect: number,
): number {
  const safe = captureDistance(bounds, fovDeg, aspect);
  const k = isFinite(cfg.radiusScale) && cfg.radiusScale > 0 ? cfg.radiusScale : 1;
  return safe * k;
}

/** 把位姿按「target 方向」缩放到指定距离（保持方位/俯仰角不变，只改远近） */
export function scalePoseDistance(pose: CameraPose, dist: number): CameraPose {
  const tx = pose.target[0], ty = pose.target[1], tz = pose.target[2];
  const dx = pose.position[0] - tx, dy = pose.position[1] - ty, dz = pose.position[2] - tz;
  const len = Math.hypot(dx, dy, dz);
  if (!isFinite(len) || len <= 0) return pose;
  const s = dist / len;
  return {
    ...pose,
    position: [tx + dx * s, ty + dy * s, tz + dz * s],
  };
}

/** 生成「俯仰带」可视化所需的圈（每条圈是一组方位点），供视口绘制穹顶网格。
 *  dist 由调用方传 orbitDistance() 的结果，保证圈线与真实拍摄机位同半径。 */
export function ringSegments(bounds: ModelBounds, cfg: TrajectoryConfig, dist = bounds.radius * 2.4): [number, number, number][][] {
  const { center } = bounds;
  const [cx, cy, cz] = center;
  const rings: [number, number, number][][] = [];
  if (cfg.mode === 'spherical') {
    const spanEl = cfg.elevationMaxDeg - cfg.elevationMinDeg;
    const n = Math.max(1, Math.floor(spanEl / cfg.bandGapDeg) + 1);
    const span = azimuthSpan(cfg);
    for (let r = 0; r < n; r++) {
      const elDeg = cfg.elevationMinDeg + (n === 1 ? 0 : (r / (n - 1)) * spanEl);
      const el = elDeg * DEG2RAD;
      const seg: [number, number, number][] = [];
      const count = 72;
      for (let a = 0; a <= count; a++) {
        const az = (a / count) * (span * DEG2RAD);
        const horiz = Math.cos(el) * dist;
        seg.push([cx + horiz * Math.cos(az), cy + Math.sin(el) * dist, cz + horiz * Math.sin(az)]);
      }
      rings.push(seg);
    }
  }
  return rings;
}

// ───────────────────────── 采集预设（对齐公开采集规范）─────────────────────────
//
// 参数依据（详见 DESIGN.md §16）：
//  - 每圈 18~36 张（步进 10°~20°），相邻重叠 ≥70%（COLMAP 每个特征要出现在 3~5 张里）；
//  - 主体占画面 15%~75%：太小 → 特征少；贴满 → 没有背景可供匹配，容易漂；
//  - 层间 30°~45°：实物常见三层（眼平 / 45° 俯视 / 膝高仰视），虚拟资产可做到 ±75° 全球面。
//
// 本模块的重叠率估算：16:9 + vfov 50° → hfov ≈ 79°；每圈 N 张时步进 360/N，
// 重叠 ≈ 1 - (360/N)/79 → N=18 ≈75%、N=24 ≈81%、N=36 ≈87%。
export type TrajPresetKey = 'industry' | 'full' | 'draft';

export interface TrajPreset {
  key: TrajPresetKey;
  /** i18n key */
  labelKey: string;
  /** i18n key */
  descKey: string;
  patch: Pick<
    TrajectoryConfig,
    'mode' | 'elevationMinDeg' | 'elevationMaxDeg' | 'bandGapDeg' | 'samplesPerRing' | 'azimuthSpanDeg'
  >;
}

export const TRAJ_PRESETS: TrajPreset[] = [
  {
    key: 'industry',
    labelKey: 'traj.presetIndustry',
    descKey: 'traj.presetIndustryDesc',
    // 行业对标：±45° 四层、层间 30°、每圈 24 张（15° 步进，重叠 ≈81%）→ 约 84 帧
    patch: { mode: 'spherical', elevationMinDeg: -45, elevationMaxDeg: 45, bandGapDeg: 30, samplesPerRing: 24, azimuthSpanDeg: 360 },
  },
  {
    key: 'full',
    labelKey: 'traj.presetFull',
    descKey: 'traj.presetFullDesc',
    // 全球面：±75° 六层、每圈 36 张 → 约 138 帧（虚拟资产无地面遮挡，可拍满两极）
    patch: { mode: 'spherical', elevationMinDeg: -75, elevationMaxDeg: 75, bandGapDeg: 30, samplesPerRing: 36, azimuthSpanDeg: 360 },
  },
  {
    key: 'draft',
    labelKey: 'traj.presetDraft',
    descKey: 'traj.presetDraftDesc',
    // 草稿：±20° 双层、每圈 12 张 → 约 21 帧，只用于快速验证机位/取景，不用于正式训练
    patch: { mode: 'spherical', elevationMinDeg: -20, elevationMaxDeg: 20, bandGapDeg: 40, samplesPerRing: 12, azimuthSpanDeg: 360 },
  },
];

/** 当前配置是否与某个预设一致（UI 高亮用） */
export function matchPreset(cfg: TrajectoryConfig, p: TrajPreset): boolean {
  return cfg.mode === p.patch.mode
    && cfg.elevationMinDeg === p.patch.elevationMinDeg
    && cfg.elevationMaxDeg === p.patch.elevationMaxDeg
    && cfg.bandGapDeg === p.patch.bandGapDeg
    && cfg.samplesPerRing === p.patch.samplesPerRing
    && cfg.azimuthSpanDeg === p.patch.azimuthSpanDeg;
}

/** 单环重叠率（行业口径：相邻两张画面重叠的面积占比，≥70% 才算合格采集） */
export function ringOverlap(samplesPerRing: number, fovDeg = 50, aspect = 16 / 9): number {
  const vHalf = (fovDeg * Math.PI) / 360;
  const hfov = (Math.atan(Math.tan(vHalf) * aspect) * 360) / Math.PI;
  const step = 360 / Math.max(1, samplesPerRing);
  return Math.max(0, Math.min(0.98, 1 - step / hfov));
}
