// 3DGS 训练取景预设与体检 —— 对齐 PlayCanvas《Taking Photos》官方采集口径：
//   环内重叠 70–80%（最低 60%）、环间 60–70%、相邻视角 15–30°、
//   3–4 层高度、主体占满画面、单层拍摄会得到扁平几何。
// 4D 阵列（24 台 × 4 层）是同步多机位骨架，每环仅 6 台（60° 步长，环内重叠 ~22%），
// 不能直接当 3DGS 训练机位；训练必须按「每环 12–24 台」重新铺环。

import { defaultRig, type RigCamera, type RigSettings } from './rig';
import { pointInCamera } from './stageCoverage';

export type TrainPresetKey = 'cpu36' | 'cpu48' | 'hd96';

export interface TrainPreset {
  key: TrainPresetKey;
  label: string;
  cams: number;
  tiers: number;
  /** 底层俯仰（负值=仰视） */
  lowDeg: number;
  /** 顶层俯仰（行业上限 ±60°） */
  capDeg: number;
  /** CPU 500 步的大致耗时（分钟），仅用于界面提示 */
  etaMin: number;
}

export const TRAIN_PRESETS: Record<TrainPresetKey, TrainPreset> = {
  cpu36: { key: 'cpu36', label: 'CPU 轻量 36 (3×12)', cams: 36, tiers: 3, lowDeg: -10, capDeg: 50, etaMin: 25 },
  cpu48: { key: 'cpu48', label: 'CPU 标准 48 (4×12)', cams: 48, tiers: 4, lowDeg: -15, capDeg: 45, etaMin: 30 },
  hd96: { key: 'hd96', label: '高清 96 (4×24)', cams: 96, tiers: 4, lowDeg: -10, capDeg: 50, etaMin: 120 },
};

export function buildTrainingRig(preset: TrainPresetKey, base: RigSettings = defaultRig()): RigSettings {
  const p = TRAIN_PRESETS[preset];
  const perRing = Math.max(1, Math.round(p.cams / p.tiers));
  const cameras: RigCamera[] = [];
  for (let r = 0; r < p.tiers; r += 1) {
    const elev = Math.round(p.lowDeg + (r / (p.tiers - 1)) * (p.capDeg - p.lowDeg));
    // 层间错开半格，避免同一方位角上下重叠成一条线
    const offset = (360 / perRing / 2) * r;
    for (let i = 0; i < perRing; i += 1) {
      cameras.push({
        id: `cam_${String(cameras.length).padStart(2, '0')}`,
        azimuthDeg: Math.round(((360 / perRing) * i + offset) % 360),
        elevationDeg: elev,
        distanceScale: 1,
        enabled: true,
      });
    }
  }
  return {
    ...base,
    layout: 'dome',
    cameraCount: perRing * p.tiers,
    tierCount: p.tiers,
    elevationDeg: Math.abs(p.lowDeg),
    elevationMaxDeg: p.capDeg,
    cameras,
  };
}

export const DEG2RAD = Math.PI / 180;

/** 垂直 FOV（Three.js 口径）→ 水平 FOV */
export function horizontalFovDeg(vFovDeg: number, aspect: number): number {
  return (2 * Math.atan(Math.tan((vFovDeg * DEG2RAD) / 2) * aspect)) / DEG2RAD;
}

export interface CaptureMetrics {
  cams: number;
  perRing: number;
  tiers: number;
  azimuthStepDeg: number;
  elevationStepDeg: number;
  /** 环内相邻图重叠比例（0–1） */
  ringOverlap: number;
  /** 相邻层之间垂直重叠比例（0–1） */
  tierOverlap: number;
  /** 主体在画面中的填充比例（占画面短边，0–1） */
  fill: number;
  /** 与官方口径的判定 */
  checks: { code: 'ringOverlap' | 'tierOverlap' | 'fill' | 'step' | 'tiers'; ok: boolean; value: number; target: string }[];
  pass: boolean;
}

export function captureMetrics(opts: {
  cams: number;
  tiers: number;
  lowDeg: number;
  capDeg: number;
  vFovDeg: number;
  aspect: number;
  /** 安全距离系数：1.0 = 刚好全貌入镜（实现内含 1.15 呼吸边） */
  distanceScale?: number;
}): CaptureMetrics {
  const { cams, tiers, lowDeg, capDeg, vFovDeg, aspect } = opts;
  const scale = opts.distanceScale && opts.distanceScale > 0 ? opts.distanceScale : 1;
  const perRing = Math.max(1, Math.round(cams / Math.max(1, tiers)));
  const azimuthStepDeg = 360 / perRing;
  const hFov = horizontalFovDeg(vFovDeg, aspect);
  const ringOverlap = Math.max(0, Math.min(1, 1 - azimuthStepDeg / hFov));
  const elevationStepDeg = tiers > 1 ? (capDeg - lowDeg) / (tiers - 1) : 0;
  const tierOverlap = Math.max(0, Math.min(1, 1 - elevationStepDeg / vFovDeg));
  // 投影填充：d = r/sin(v/2)*1.15*k；视锥内半径占比 = tan(asin(sin(v/2)/1.15/k))/tan(v/2)
  const half = (vFovDeg * DEG2RAD) / 2;
  const ratio = Math.sin(half) / (1.15 * scale);
  const fill = ratio >= 1 ? 1 : Math.tan(Math.asin(ratio)) / Math.tan(half);
  const checks: CaptureMetrics['checks'] = [
    { code: 'ringOverlap', ok: ringOverlap >= 0.6, value: ringOverlap, target: '≥60%（官方理想 70–80%）' },
    { code: 'tierOverlap', ok: tierOverlap >= 0.6, value: tierOverlap, target: '≥60%' },
    { code: 'fill', ok: fill >= 0.7 && fill <= 0.95, value: fill, target: '70–95%' },
    { code: 'step', ok: azimuthStepDeg <= 30, value: azimuthStepDeg, target: '≤30°（理想 15–20°）' },
    { code: 'tiers', ok: tiers >= 3, value: tiers, target: '≥3 层（单层会得到扁平几何）' },
  ];
  return {
    cams,
    perRing,
    tiers,
    azimuthStepDeg,
    elevationStepDeg,
    ringOverlap,
    tierOverlap,
    fill,
    checks,
    pass: checks.every((c) => c.ok),
  };
}

/** 针对某个预设 + 当前 FOV 的体检（UI 直接显示） */
export function presetMetrics(preset: TrainPresetKey, vFovDeg = 50, aspect = 16 / 9): CaptureMetrics {
  const p = TRAIN_PRESETS[preset];
  return captureMetrics({
    cams: p.cams, tiers: p.tiers, lowDeg: p.lowDeg, capDeg: p.capDeg, vFovDeg, aspect,
  });
}

export type ObjectSizeClass = 'small' | 'medium' | 'large';

export interface TrainingPlan {
  sizeClass: ObjectSizeClass;
  radiusM: number;
  preset: TrainPresetKey;
  cams: number;
  tiers: number;
  perRing: number;
  iters: number;
  /** 种子点上限（面积采样） */
  maxPoints: number;
  /** 训练分辨率（长边） */
  maxImageSize: number;
  reason: string;
  metrics: CaptureMetrics;
}

/**
 * 按素材大小推导训练参数（供一键训练直接用）：
 *   small  <0.6m 半径：细节小、需要更多环内机位；CPU 仍用 48，GPU 建议 96
 *   medium 0.6–3.0m：标准 48 (4×12)
 *   large  >2.5m：遮挡/尺度大，CPU 48 起步，GPU 96
 * 迭代按「步数 × 视角数」的总计算量控制：CPU 小件 1000 / 中件 2000 / 大件 1500，GPU 3000。
 * 2026-11-26 实测：中件 48 机位 800→2000 步清晰度 +60%，2000 为拐点；3000 只再降浮点。
 */
export function recommendTrainingPlan(opts: {
  radiusM: number;
  device?: 'cpu' | 'gpu';
  vFovDeg?: number;
  aspect?: number;
}): TrainingPlan {
  const radius = Number.isFinite(opts.radiusM) && opts.radiusM > 0 ? opts.radiusM : 1;
  const device = opts.device ?? 'cpu';
  const sizeClass: ObjectSizeClass = radius < 0.6 ? 'small' : radius <= 3.0 ? 'medium' : 'large';
  const preset: TrainPresetKey = sizeClass === 'large' && device === 'gpu' ? 'hd96' : 'cpu48';
  const p = TRAIN_PRESETS[preset];
  const iters = device === 'gpu' ? 3000 : sizeClass === 'small' ? 1000 : sizeClass === 'medium' ? 2000 : 1500;
  const maxPoints = sizeClass === 'small' ? 200000 : 150000;
  const metrics = presetMetrics(preset, opts.vFovDeg ?? 50, opts.aspect ?? 16 / 9);
  const reason = sizeClass === 'small'
    ? '小物件（<0.6m）：细节占比高，种子加密到 20 万，1000 步'
    : sizeClass === 'medium'
      ? '中等物体（0.6–3.0m）：48 机位 4 环、2000 步（CPU 实测清晰度拐点；800 步仅快速草稿）'
      : '大尺度（>3.0m）：遮挡与尺度大，需更多视角/步数';
  return {
    sizeClass, radiusM: radius, preset, cams: p.cams, tiers: p.tiers,
    perRing: metrics.perRing, iters, maxPoints, maxImageSize: preset === 'hd96' ? 2560 : 1920, reason, metrics,
  };
}

/** 包围球内接立方体的 26 个表面采样点（8 角 + 6 面心 + 12 棱心） */
export function boxSurfacePoints(center: [number, number, number], radius: number): [number, number, number][] {
  const h = radius / Math.sqrt(3);
  const out: [number, number, number][] = [];
  for (const x of [-1, 0, 1]) {
    for (const y of [-1, 0, 1]) {
      for (const z of [-1, 0, 1]) {
        if (x === 0 && y === 0 && z === 0) continue;
        out.push([center[0] + x * h, center[1] + y * h, center[2] + z * h]);
      }
    }
  }
  return out;
}

export interface ViewVisibility {
  min: number;
  median: number;
  counts: number[];
  ok: boolean;
}

/** 每个表面点被多少台机位看到（不判遮挡；官方口径：每点至少 2 视角，推荐 ≥5） */
export function viewsPerPoint(
  poses: { position: [number, number, number]; target: [number, number, number] }[],
  points: [number, number, number][],
  vFovDeg = 50,
  aspect = 16 / 9,
): ViewVisibility {
  const counts = points.map((pt) => poses.reduce(
    (n, p) => n + (pointInCamera({ position: p.position, target: p.target, up: [0, 1, 0] }, pt, vFovDeg, aspect) ? 1 : 0), 0,
  ));
  const sorted = [...counts].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const min = sorted.length ? sorted[0] : 0;
  return { min, median, counts, ok: min >= 5 };
}