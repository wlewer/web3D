// 4DGS 训练素材等级判定（纯函数，零 React/DOM 依赖）。
// 规范见 ../TRAINING-DATA-SPEC.md；这里只做可机器执行的硬门禁。

export type TrainingGrade = 'T0' | 'T1' | 'T2' | 'reject';

export interface TrainingGradeInput {
  cameraCount: number;
  tierCount: number;
  width: number;
  height: number;
  fps: number;
  /** 实际采集时长 = moments / fps，不是配置时长 */
  durationSec: number;
  /**
   * 有效运动时长：骨骼 clip 比配置时长短时按 clip 计。
   * 例如配置 2s、clip 1.83s → 有效运动只有 1.83s，尾段是 hold_last_pose。
   */
  effectiveMotionSec?: number;
  /** 层内最小重叠率 0~1；无有效机位时传 0 */
  minOverlap: number;
  motionSource: 'static' | 'skeletal' | 'procedural';
  sync: 'virtual' | 'hardware';
  /** 取景质检合格率 0~1；没有质检时传 null（按不阻断处理，但会告警） */
  qualityPassRate?: number | null;
  /** 单机位独立包不能代表完整阵列 */
  isPerCameraView?: boolean;
}

export interface TrainingGradeResult {
  grade: TrainingGrade;
  label: string;
  blockers: string[];
  warnings: string[];
  metrics: {
    cameraCount: number;
    tierCount: number;
    resolution: string;
    fps: number;
    durationSec: number;
    motionDurationSec: number;
    minOverlapPct: number;
    qualityPassRatePct: number | null;
    motionSource: string;
    sync: string;
  };
}

export const TRAINING_GRADE_SPEC = {
  T2: { minCameras: 24, minTiers: 4, minShortSide: 1080, minPixels: 1920 * 1080, minFps: 15, minDurationSec: 5, minOverlap: 0.15 },
  T1: { minCameras: 18, minTiers: 4, minShortSide: 1080, minPixels: 1920 * 1080, minFps: 10, minDurationSec: 2, minOverlap: 0.15 },
  T0: { minCameras: 8, minTiers: 2, minShortSide: 720, minPixels: 1280 * 720, minFps: 10, minDurationSec: 1, minOverlap: 0 },
} as const;

const LABELS: Record<TrainingGrade, string> = {
  T2: 'T2 旗舰训练级',
  T1: 'T1 紧凑可训练级',
  T0: 'T0 管线烟测级（不可对外称训练质量）',
  reject: '不可用于 4DGS 训练',
};

type GradeSpec = {
  minCameras: number;
  minTiers: number;
  minShortSide: number;
  minPixels: number;
  minFps: number;
  minDurationSec: number;
  minOverlap: number;
};

/** 横竖屏同等对待：短边 + 总像素，避免 1080×1920 竖屏 1080p 被 1920 宽判死 */
const resolutionOk = (x: TrainingGradeInput, shortSide: number, pixels: number): boolean =>
  Math.min(x.width, x.height) >= shortSide && x.width * x.height >= pixels;

const motionSecOf = (x: TrainingGradeInput): number =>
  Math.max(0, Math.min(x.durationSec, x.effectiveMotionSec ?? x.durationSec));

const meets = (spec: GradeSpec, x: TrainingGradeInput): boolean => x.cameraCount >= spec.minCameras
  && x.tierCount >= spec.minTiers
  && resolutionOk(x, spec.minShortSide, spec.minPixels)
  && x.fps >= spec.minFps
  && motionSecOf(x) >= spec.minDurationSec
  && x.minOverlap >= spec.minOverlap;

/** 判定等级；阻断项优先于等级，任何 hard blocker 都会把等级压到 reject。 */
export function assessTrainingGrade(x: TrainingGradeInput): TrainingGradeResult {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const q = typeof x.qualityPassRate === 'number' ? x.qualityPassRate : null;

  // 绝对阻断：连 T0 烟测都做不了
  if (x.isPerCameraView) blockers.push('单机位独立包：不能代表完整阵列，需与同批次其他机位合并后评级');
  if (x.motionSource === 'static') blockers.push('动态来源为 static：没有时间维度，不能做 4DGS');
  if (x.cameraCount < TRAINING_GRADE_SPEC.T0.minCameras) {
    blockers.push(`机位不足：${x.cameraCount} < ${TRAINING_GRADE_SPEC.T0.minCameras}（连 T0 下限都不够）`);
  }
  if (x.tierCount < TRAINING_GRADE_SPEC.T0.minTiers) {
    blockers.push(`层数不足：${x.tierCount} < ${TRAINING_GRADE_SPEC.T0.minTiers}（连 T0 下限都不够）`);
  }
  if (!resolutionOk(x, TRAINING_GRADE_SPEC.T0.minShortSide, TRAINING_GRADE_SPEC.T0.minPixels)) {
    blockers.push(`分辨率不足：${x.width}×${x.height}（要求短边 ≥${TRAINING_GRADE_SPEC.T0.minShortSide} 且总像素 ≥${TRAINING_GRADE_SPEC.T0.minPixels}）`);
  }
  if (x.fps < TRAINING_GRADE_SPEC.T0.minFps) blockers.push(`帧率不足：${x.fps} < ${TRAINING_GRADE_SPEC.T0.minFps}fps`);
  const motionSec = motionSecOf(x);
  if (motionSec < TRAINING_GRADE_SPEC.T0.minDurationSec) {
    blockers.push(`有效运动时长不足：${motionSec.toFixed(2)}s < ${TRAINING_GRADE_SPEC.T0.minDurationSec}s`);
  }

  // T1/T2 缺口是告警，决定最终等级；程序化/虚拟同步/质检缺失同样只降级不硬拒
  if (x.cameraCount < TRAINING_GRADE_SPEC.T1.minCameras) {
    warnings.push(`机位未达 T1：${x.cameraCount} < ${TRAINING_GRADE_SPEC.T1.minCameras}`);
  }
  if (x.tierCount < TRAINING_GRADE_SPEC.T1.minTiers) {
    warnings.push(`层数未达 T1：${x.tierCount} < ${TRAINING_GRADE_SPEC.T1.minTiers}`);
  }
  if (!resolutionOk(x, TRAINING_GRADE_SPEC.T1.minShortSide, TRAINING_GRADE_SPEC.T1.minPixels)) {
    warnings.push(`分辨率未达 T1：${x.width}×${x.height}（要求短边 ≥1080 且总像素 ≥1080p，横竖屏均可）`);
  }
  if (motionSec < 2) warnings.push(`有效运动时长未达 T1：${motionSec.toFixed(2)}s < 2s`);
  if (motionSec < x.durationSec - 1e-6) {
    warnings.push(`尾段保持末姿态：配置 ${x.durationSec.toFixed(2)}s，有效运动 ${motionSec.toFixed(2)}s`);
  }
  if (x.minOverlap < 0.15) warnings.push(`层内最小重叠未达 T1：${(x.minOverlap * 100).toFixed(0)}% < 15%`);
  if (q !== null && q < 0.99) warnings.push(`取景质检合格率未达 T1：${(q * 100).toFixed(0)}% < 99%`);
  if (x.motionSource === 'procedural') {
    warnings.push('动态来源为 procedural：运动是程序生成的，不是真实拍摄；只能做管线烟测');
  }
  if (x.sync === 'virtual') {
    warnings.push('同步为 virtual：虚拟阵列误差为 0；真实棚拍必须换 hardware/genlock');
  }
  if (q === null) warnings.push('缺少取景质检：无法确认触边/模糊/覆盖率');

  if (blockers.length > 0) {
    return {
      grade: 'reject',
      label: LABELS.reject,
      blockers,
      warnings,
      metrics: metricsOf(x, q),
    };
  }

  // 没有取景质检就不能证明触边/模糊/覆盖合格，最多 T0
  const qualityOk = q !== null && q >= 0.99;
  const grade: TrainingGrade = qualityOk && x.motionSource !== 'procedural' && meets(TRAINING_GRADE_SPEC.T2, x)
    ? 'T2'
    : qualityOk && x.motionSource !== 'procedural' && meets(TRAINING_GRADE_SPEC.T1, x)
      ? 'T1'
      : meets(TRAINING_GRADE_SPEC.T0, x)
        ? 'T0'
        : 'reject';
  if (grade === 'reject') blockers.push('未达到 T0 最低门禁');
  return {
    grade,
    label: LABELS[grade],
    blockers,
    warnings,
    metrics: metricsOf(x, q),
  };
}

function metricsOf(x: TrainingGradeInput, q: number | null): TrainingGradeResult['metrics'] {
  return {
    cameraCount: x.cameraCount,
    tierCount: x.tierCount,
    resolution: `${x.width}×${x.height}`,
    fps: x.fps,
    durationSec: +x.durationSec.toFixed(3),
    motionDurationSec: +motionSecOf(x).toFixed(3),
    minOverlapPct: Math.round(x.minOverlap * 1000) / 10,
    qualityPassRatePct: q === null ? null : Math.round(q * 1000) / 10,
    motionSource: x.motionSource,
    sync: x.sync,
  };
}
