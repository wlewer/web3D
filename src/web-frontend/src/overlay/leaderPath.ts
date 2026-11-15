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
  options?: { kneeRatio?: number; minDistPx?: number; cornerPx?: number },
): LeaderPath | null {
  const minDist = options?.minDistPx ?? 8;
  const kneeRatio = options?.kneeRatio ?? 0.45;
  const dist = Math.hypot(tx - fx, ty - fy);
  if (!Number.isFinite(dist) || dist < minDist) return null;
  const kx = fx + (tx - fx) * kneeRatio;
  // ★ 圆角折线（2026-11-13 用户：圆角折线）：折角用二次贝塞尔倒圆，半径受两段长度限制
  const radius = Math.max(0, options?.cornerPx ?? 10);
  const seg1 = Math.abs(kx - fx);
  const seg2 = Math.hypot(tx - kx, ty - fy);
  const rr = Math.min(radius, seg1 / 2, seg2 / 2);
  if (rr < 0.5) {
    return {
      d: `M ${fx.toFixed(1)} ${fy.toFixed(1)} L ${kx.toFixed(1)} ${fy.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`,
      dot: [tx, ty],
    };
  }
  const dir = kx >= fx ? 1 : -1;
  const ax = kx - dir * rr;                     // 水平段末端
  const ux = (tx - kx) / seg2;
  const uy = (ty - fy) / seg2;
  const bx = kx + ux * rr;                      // 斜线段起点
  const by = fy + uy * rr;
  return {
    d: `M ${fx.toFixed(1)} ${fy.toFixed(1)} L ${ax.toFixed(1)} ${fy.toFixed(1)} Q ${kx.toFixed(1)} ${fy.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`,
    dot: [tx, ty],
  };
}
