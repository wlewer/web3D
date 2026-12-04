import type { AspectRatio } from './types';

/** 训练素材硬下限：短边不得低于 1080px，横竖屏同口径。 */
export const MIN_CAPTURE_SHORT_EDGE = 1080;
export const MAX_CAPTURE_HEIGHT = 4096;

/**
 * 各画幅的最低出帧高度。
 * 16:9 / 1:1 的高度即短边；9:16 必须给到 1920 高，才是 1080×1920。
 */
export function minCaptureHeight(aspect: AspectRatio): number {
  return aspect === '9:16' ? MIN_CAPTURE_SHORT_EDGE * 16 / 9 : MIN_CAPTURE_SHORT_EDGE;
}

/** 统一钳制录制高度：旧会话、档案套用、直接调用都不能产出低于 1080p 的素材。 */
export function normalizeCaptureHeight(aspect: AspectRatio, value: number): number {
  const n = Number.isFinite(value) ? Math.round(value) : minCaptureHeight(aspect);
  return Math.max(minCaptureHeight(aspect), Math.min(MAX_CAPTURE_HEIGHT, n));
}
