/** 录制包/机位 → 初训步数：48v 交付档不得低于 1500；包内更优步数保留。 */
export function resolveTrainIters(input: {
  cams?: number;
  metaIters?: number;
  hw48?: number;
  fallback?: number;
}): number {
  const cams = Number(input.cams) || 0;
  const metaIters = Number(input.metaIters) || 0;
  const hw48 = Number(input.hw48) || 1500;
  const fallback = input.fallback === undefined ? 1000 : (Number(input.fallback) || 0);
  return cams >= 48 ? Math.max(metaIters, hw48) : (metaIters || fallback);
}
