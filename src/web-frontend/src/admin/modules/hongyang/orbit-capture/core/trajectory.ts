// 轨迹规划器：根据模型包围信息与配置，生成相机位姿序列。
// 这是本模块差异化于 dx.gl 的核心：球面环绕带间距（俯仰 10/15/30° 可调）。
import type { CameraPose, ModelBounds, TrajectoryConfig } from './types';

/** 环绕方式（一行三按钮 §35）：plane=平面环绕(单圈) / layered=多层环绕(行业标准) / full=全包裹(含顶部) */
export type TrajWayKey = 'plane' | 'layered' | 'full';

/** traj.mode(遗留 fibonacci) / 4D 阵列形状 → 三态方式（页面/面板/底栏共用，防漂移） */
export function wayOfTraj(cfg: TrajectoryConfig): TrajWayKey {
  if (cfg.mode === 'horizontal') return 'plane';
  if (cfg.mode === 'fibonacci') return 'full'; // 遗留模式归入全包裹族（UI 已不提供入口）
  // 球面分层：俯仰拉满 ±70° 以上视为全包裹（顶部有覆盖），否则是多层环绕
  return cfg.elevationMinDeg <= -70 && cfg.elevationMaxDeg >= 70 ? 'full' : 'layered';
}

/** 点击方式按钮 = 切模式 + 套用该方式的推荐参数（吸收原「采集预设」职能，一处真源） */
export function applyWay(cfg: TrajectoryConfig, way: TrajWayKey): TrajectoryConfig {
  const w = TRAJ_WAYS.find((x) => x.key === way);
  return w ? { ...cfg, ...w.patch } : cfg;
}

const DEG2RAD = Math.PI / 180;

/**
 * 生成完整相机位姿序列。
 *
 * - horizontal：固定俯仰（取 elevationMin/Max 的中值，默认 0°），绕 Y 轴均匀扫一圈。
 * - spherical：从 elevationMin 到 elevationMax 均分 tierCount 层俯仰圈；
 *              每圈按 samplesPerRing 均匀取方位角（按 cos 俯仰缩放密度）。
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
    // spherical：★ 层数由 effectiveTiers 统一决定（显式 tierCount 优先，否则按层间距推）
    for (const elDeg of tierElevations(cfg)) {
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

/** 兼容旧会话 / 旧档案：缺 tierCount 的历史配置一律补 0（自动模式） */
export function normalizeTraj(c: TrajectoryConfig): TrajectoryConfig {
  return { ...c, tierCount: Number(c.tierCount) || 0 };
}

/**
 * ★ 实际层数（单一真源）：显式 tierCount 优先；0 = 自动按俯仰范围 / 层间距推导。
 * planTrajectory / estimateFrameCount / ringSegments / 4D dome 走同一口径，
 * 保证「出帧位姿」「帧数估算」「画布圈线」「metadata 快照」四者不打架。
 * 「层数」与「层间距」只保留一个可编辑量：显式层数时层距降级为只读派生值。
 */
export function effectiveTiers(cfg: TrajectoryConfig): number {
  const t = Math.round(Number(cfg.tierCount) || 0);
  if (t > 0) return Math.max(1, Math.min(12, t));
  if (cfg.mode === 'horizontal') return 1;
  if (cfg.mode === 'fibonacci') return 0;
  const spanEl = cfg.elevationMaxDeg - cfg.elevationMinDeg;
  return Math.max(1, Math.floor(spanEl / Math.max(1, cfg.bandGapDeg)) + 1);
}

/** 实际层间距（度）：显式层数时由俯仰范围均分推导，供 UI 只读显示 */
export function effectiveBandGap(cfg: TrajectoryConfig): number {
  const n = effectiveTiers(cfg);
  if (cfg.mode === 'fibonacci' || n <= 1) return cfg.bandGapDeg;
  return Math.abs(cfg.elevationMaxDeg - cfg.elevationMinDeg) / (n - 1);
}

/** 每层俯仰角列表（度）：球面 / 水平模式共用；fibonacci 无层概念返回空 */
export function tierElevations(cfg: TrajectoryConfig): number[] {
  if (cfg.mode === 'fibonacci') return [];
  const n = effectiveTiers(cfg);
  const lo = cfg.elevationMinDeg, hi = cfg.elevationMaxDeg;
  if (n <= 1) return [(lo + hi) / 2];
  return Array.from({ length: n }, (_, r) => lo + (r / (n - 1)) * (hi - lo));
}

function scaledSamples(base: number, elRad: number, span: number): number {
  // ★ §59：极点数（|俯仰|≥89.5°，cos≈0）所有方位的机位位置重合——
  //   只取 1 台，避免生成 3 个位置完全相同、画面重复的废帧（estimateFrameCount 也走此口径，帧数一致）。
  if (Math.abs(Math.cos(elRad)) < 0.01) return 1;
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
 * 与 planTrajectory 的球面层数 / 采样公式保持完全一致。
 */
export function estimateFrameCount(cfg: TrajectoryConfig): number {
  const span = azimuthSpan(cfg);
  // ★ §37 真 bug：必须与 planTrajectory(horizontal) 用同一个俯仰中值 el，
  //   旧实现硬编码 0 → 用户把俯仰范围调成非对称（如 0~45）时，UI 预览帧数与实际出帧不符。
  if (cfg.mode === 'horizontal') {
    const el = ((cfg.elevationMinDeg + cfg.elevationMaxDeg) / 2) * DEG2RAD;
    return scaledSamples(cfg.samplesPerRing, el, span);
  }
  if (cfg.mode === 'fibonacci') return Math.max(8, cfg.fibonacciCount);
  return tierElevations(cfg).reduce((total, elDeg) => {
    const el = elDeg * DEG2RAD;
    return total + scaledSamples(cfg.samplesPerRing, el, span);
  }, 0);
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

/** 4D 阵列基准距离只认舞台手动半径或自身安全距离，绝不继承 3D radiusScale。 */
export function rigBaseDistance(
  bounds: ModelBounds,
  rig: { radiusOverride?: number },
  fovDeg: number,
  aspect: number,
): number {
  return rig.radiusOverride && rig.radiusOverride > 0
    ? rig.radiusOverride
    : captureDistance(bounds, fovDeg, aspect);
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
    const span = azimuthSpan(cfg);
    // ★ 与 planTrajectory 同一个 tierElevations：显式层数时圈线跟着变，顶层永远画得出
    for (const elDeg of tierElevations(cfg)) {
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

// ───────────────────── 环绕方式（三选一，吸收原采集预设 §35）─────────────────────
//
// 用户定调：原来的「采集预设(3) + 采集方式(2) + 分布方式(2)」本质就是三种采集方式，
// 合并为一行三个按钮，点击 = 切换方式 + 套用推荐参数。命名用「意图词」保证识别度：
//   平面环绕（单圈转台 · 快） / 多层环绕（行业标准 · 分层俯仰） / 全包裹（含顶部完整球面）。
//
// 参数依据（详见 DESIGN.md §16）：
//  - 每圈 18~36 张（步进 10°~20°），相邻重叠 ≥70%（COLMAP 每个特征要出现在 3~5 张里）；
//  - 主体占画面 15%~75%：太小 → 特征少；贴满 → 没有背景可供匹配，容易漂；
//  - 层间 30°~45°：实物常见三层（眼平 / 45° 俯视 / 膝高仰视），虚拟资产可做到 ±75° 全球面。
export interface TrajWay {
  key: TrajWayKey;
  /** i18n key */
  labelKey: string;
  /** i18n key */
  descKey: string;
  patch: Partial<
    Pick<
      TrajectoryConfig,
      'mode' | 'elevationMinDeg' | 'elevationMaxDeg' | 'bandGapDeg' | 'samplesPerRing' | 'azimuthSpanDeg' | 'tierCount'
    >
  >;
}

export const TRAJ_WAYS: TrajWay[] = [
  {
    key: 'plane',
    labelKey: 'traj.wayPlane',
    descKey: 'traj.wayPlaneDesc',
    // 平面环绕：单圈转台 · 每圈 36 张（重叠 ≈87%）→ 36 帧，快速验证与平坦主体首选
    patch: { mode: 'horizontal', samplesPerRing: 36, azimuthSpanDeg: 360 },
  },
  {
    key: 'layered',
    labelKey: 'traj.wayLayered',
    descKey: 'traj.wayLayeredDesc',
    // 多层环绕（行业标准）：±45° 四层、层间 30°、每圈 24 张（重叠 ≈81%）→ 约 80 帧
    patch: { mode: 'spherical', elevationMinDeg: -45, elevationMaxDeg: 45, bandGapDeg: 30, samplesPerRing: 24, azimuthSpanDeg: 360, tierCount: 0 },
  },
  {
    key: 'full',
    labelKey: 'traj.wayFull',
    descKey: 'traj.wayFullDesc',
    // 全包裹：±75° 六层、每圈 36 张 → 约 138 帧（虚拟资产无地面遮挡，顶部也有覆盖）
    patch: { mode: 'spherical', elevationMinDeg: -75, elevationMaxDeg: 75, bandGapDeg: 30, samplesPerRing: 36, azimuthSpanDeg: 360, tierCount: 0 },
  },
];

/** 单环重叠率（行业口径：相邻两张画面重叠的面积占比，≥70% 才算合格采集）。
 *  spanDeg = 实际方位跨度：半圈（180°）时步进是 180/N，按 360/N 算会低估重叠率。 */
export function ringOverlap(samplesPerRing: number, fovDeg = 50, aspect = 16 / 9, spanDeg = 360): number {
  const vHalf = (fovDeg * Math.PI) / 360;
  const hfov = (Math.atan(Math.tan(vHalf) * aspect) * 360) / Math.PI;
  const span = Math.max(30, Math.min(360, Number.isFinite(spanDeg) ? spanDeg : 360));
  const step = span / Math.max(1, samplesPerRing);
  return Math.max(0, Math.min(0.98, 1 - step / hfov));
}
