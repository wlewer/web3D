/**
 * 卡片引线几何（L 形折线）——纯函数，便于单测；OverlayLayer 每帧调用。
 *
 * 参考"地块标签卡"：卡片与锚点之间先水平出一小段，再斜线落到锚点圆点（一处折角）。
 * 两端重合/锚点落在卡内时返回 null（不画自连线）。
 */
export interface LeaderPath {
  /** SVG path d */
  d: string;
  /** 锚点圆点坐标（与 path 末端一致） */
  dot: [number, number];
}

export function buildLeaderPath(
  fx: number,
  fy: number,
  tx: number,
  ty: number,
  options?: { kneeRatio?: number; minDistPx?: number },
): LeaderPath | null {
  const minDist = options?.minDistPx ?? 8;
  const kneeRatio = options?.kneeRatio ?? 0.45;
  const dist = Math.hypot(tx - fx, ty - fy);
  if (!Number.isFinite(dist) || dist < minDist) return null;
  const kx = fx + (tx - fx) * kneeRatio;
  return {
    d: `M ${fx.toFixed(1)} ${fy.toFixed(1)} L ${kx.toFixed(1)} ${fy.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`,
    dot: [tx, ty],
  };
}
