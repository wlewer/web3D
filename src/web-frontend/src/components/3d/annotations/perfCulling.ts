/**
 * perfCulling - 标注渲染性能工具（Phase 5 · 纯函数，可单测）
 *
 * ① 视口裁剪：超出视口（含边距）的标注跳过 DOM 写入与遮挡 raycast
 * ② 分帧投影：每 slice 帧才更新一次该序号标注的 DOM（round-robin 降频）
 */
export const CULL_MARGIN_DEFAULT = 200;

/** 屏幕坐标是否在视口内（含边距）——裁剪判定 */
export function isScreenInViewport(
  x: number,
  y: number,
  w: number,
  h: number,
  margin = CULL_MARGIN_DEFAULT,
): boolean {
  if (w <= 0 || h <= 0) return false;
  return x >= -margin && x <= w + margin && y >= -margin && y <= h + margin;
}

/**
 * 分帧投影判定：`slice` 帧中该标注只完整投影一次（round-robin 摊开），
 * 其余帧走廉价 LOD/裁剪检查。slice<=1 表示每帧都投影（默认不降频）。
 */
export function shouldProjectOnFrame(index: number, frameCount: number, slice = 2): boolean {
  if (slice <= 1) return true;
  return ((index + frameCount) % slice) === 0;
}
