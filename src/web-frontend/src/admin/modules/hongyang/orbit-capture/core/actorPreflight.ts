// P1b 演员入舞台预检：实际网格高度与声明 heightM 差异过大时提示。
// 只告警、不改变换；避免 Fox 类异单位资产静默进入采集。
export interface HeightCheck {
  ok: boolean;
  ratio: number;
  message?: string;
}

/** 让实际高度等于声明高度所需的相对缩放；异常值返回 null */
export function scaleFixRatio(actualHeight: number, declaredHeight: number): number | null {
  if (!Number.isFinite(actualHeight) || actualHeight <= 0 || !Number.isFinite(declaredHeight) || declaredHeight <= 0) return null;
  const r = declaredHeight / actualHeight;
  if (!Number.isFinite(r) || r < 0.05 || r > 20) return null;
  return r;
}

export function checkActorHeight(actualHeight: number, declaredHeight: number, minRatio = 0.5, maxRatio = 2.0): HeightCheck {
  if (!Number.isFinite(actualHeight) || actualHeight <= 0 || !Number.isFinite(declaredHeight) || declaredHeight <= 0) {
    return { ok: true, ratio: 1 };
  }
  const ratio = actualHeight / declaredHeight;
  if (ratio >= minRatio && ratio <= maxRatio) return { ok: true, ratio };
  const dir = ratio > maxRatio ? '偏大' : '偏小';
  return {
    ok: false,
    ratio,
    message: `实际高度 ${actualHeight.toFixed(2)}m 相对声明 ${declaredHeight.toFixed(2)}m ${dir}（${ratio.toFixed(2)}×），请检查资产单位/尺度`,
  };
}
