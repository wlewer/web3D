// 长动作分段计划（纯函数）：把一条 clip 切成不超过单次帧预算的窗口。
// 末尾不足一段时向前重叠，保证每段有效运动时长，不把尾巴单独判 T0。

export interface RigSegment {
  index: number;
  startSec: number;
  endSec: number;
  effectiveSec: number;
  overlapPrevSec: number;
}

export interface SegmentPlan {
  totalSec: number;
  segmentSec: number;
  segments: RigSegment[];
  /** 当前 startSec 落在哪一段（0-based）；未命中返回 -1 */
  currentIndex: number;
}

export function planRigSegments(
  totalSec: number,
  segmentSec: number,
  currentStartSec = 0,
  minEffectiveSec = 1,
): SegmentPlan {
  const total = Number.isFinite(totalSec) && totalSec > 0 ? totalSec : 0;
  const seg = Number.isFinite(segmentSec) && segmentSec > 0 ? segmentSec : 2;
  const minEff = Math.max(0.1, Math.min(seg, Number.isFinite(minEffectiveSec) ? minEffectiveSec : 1));
  if (total <= 0) return { totalSec: 0, segmentSec: seg, segments: [], currentIndex: -1 };

  const starts: number[] = [];
  let s = 0;
  // 正常整段：留出最后 minEff 秒，避免把尾巴切成不达标小段
  while (s + seg <= total + 1e-6) {
    starts.push(+s.toFixed(6));
    s += seg;
  }
  const tail = +(total - s).toFixed(6);
  if (tail > 1e-6) {
    if (tail >= minEff) {
      starts.push(+s.toFixed(6));
    } else {
      // 尾巴太短：最后一段向前推，和前段重叠
      const last = Math.max(0, +(total - seg).toFixed(6));
      if (!starts.length || Math.abs(last - starts[starts.length - 1]) > 1e-6) starts.push(last);
    }
  }

  const segments = starts.map((start, i) => {
    const end = Math.min(total, +(start + seg).toFixed(6));
    const prevEnd = i > 0 ? Math.min(total, +(starts[i - 1] + seg).toFixed(6)) : 0;
    return {
      index: i,
      startSec: start,
      endSec: end,
      effectiveSec: +(end - start).toFixed(6),
      overlapPrevSec: i > 0 ? +Math.max(0, prevEnd - start).toFixed(6) : 0,
    };
  });

  const cur = Number.isFinite(currentStartSec) ? currentStartSec : 0;
  const currentIndex = segments.findIndex((x) => Math.abs(x.startSec - cur) < 1e-4);
  return { totalSec: +total.toFixed(6), segmentSec: seg, segments, currentIndex };
}
