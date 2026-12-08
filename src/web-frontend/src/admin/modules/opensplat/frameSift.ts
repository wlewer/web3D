export interface SiftFrameLike {
  name: string;
  sift?: number | string;
  dropped?: boolean;
}

export interface SiftPlan<T extends SiftFrameLike> {
  usable: T[];
  low: T[];
  excludeLow: boolean;
  droppedNames: Set<string>;
}

/**
 * 视频帧导入前的 SIFT 取舍。
 * - orbit/known-pose 素材不套用；
 * - 高低特征混合时剔除 <600 帧；
 * - 整片都低特征（更像合成/低纹理）时保留全部，只给警告。
 */
export function planSiftFilter<T extends SiftFrameLike>(
  frames: T[],
  excludedNames: Set<string>,
  skip: boolean,
): SiftPlan<T> {
  const usable = frames.filter((f) => !f.dropped && !excludedNames.has(f.name));
  const low = skip ? [] : usable.filter((f) => {
    const n = Number(f.sift);
    return Number.isFinite(n) && n > 0 && n < 600;
  });
  const excludeLow = low.length > 0 && low.length < usable.length;
  return {
    usable,
    low,
    excludeLow,
    droppedNames: new Set(excludeLow ? low.map((f) => f.name) : []),
  };
}
