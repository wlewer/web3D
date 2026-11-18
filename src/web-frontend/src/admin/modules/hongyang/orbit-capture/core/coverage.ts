// P3 角度覆盖刻度盘（Apple capture dial 的只读版）：把计划/已执行机位落到方位×俯仰网格。
// 纯函数，无 DOM；UI 只负责把 planned/done 画成格子。

export interface PoseAngle {
  azimuthDeg: number;
  elevationDeg: number;
}

export interface CoverageRow {
  /** 该行代表的俯仰角（度） */
  el: number;
  /** 每个方位 bin 是否有计划机位 */
  planned: boolean[];
  /** 每个方位 bin 是否已执行 */
  done: boolean[];
}

export interface CoverageGrid {
  azStep: number;
  azBins: number;
  rows: CoverageRow[];
}

/**
 * @param poses      计划机位（顺序即执行顺序）
 * @param doneCount  已执行前 N 个机位
 * @param azStep     方位分箱（默认 30° → 12 列）
 * @param maxRows    俯仰行上限（层数太多时均匀抽 maxRows 行）
 */
export function coverageGrid(
  poses: PoseAngle[],
  doneCount = 0,
  azStep = 30,
  maxRows = 8,
): CoverageGrid {
  const step = isFinite(azStep) && azStep > 0 ? azStep : 30;
  const azBins = Math.max(4, Math.min(24, Math.round(360 / step)));
  const els = [...new Set(poses.map((p) => Math.round(p.elevationDeg)))]
    .filter((v) => isFinite(v))
    .sort((a, b) => b - a);
  const capped = els.length > maxRows
    ? Array.from({ length: maxRows }, (_, i) => els[Math.round((i * (els.length - 1)) / (maxRows - 1))])
    : els;
  const rows: CoverageRow[] = capped.map((el) => ({
    el,
    planned: Array(azBins).fill(false),
    done: Array(azBins).fill(false),
  }));
  if (!rows.length) return { azStep: step, azBins, rows };

  const doneN = Math.max(0, Math.min(poses.length, Math.round(doneCount)));
  poses.forEach((p, i) => {
    let ri = 0;
    let best = Infinity;
    rows.forEach((r, k) => {
      const d = Math.abs(r.el - p.elevationDeg);
      if (d < best) { best = d; ri = k; }
    });
    const az = ((Math.round(p.azimuthDeg / step) % azBins) + azBins) % azBins;
    rows[ri].planned[az] = true;
    if (i < doneN) rows[ri].done[az] = true;
  });
  return { azStep: step, azBins, rows };
}
