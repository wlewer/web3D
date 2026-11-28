import type { OcProfileTrain } from './profiles';

/** 训练模型在模型列表中的最小形状（/experimental/opensplat/models 的条目） */
export interface TrainedModelItem {
  uid: string;
  gaussian_count?: number | string | null;
  meta?: Record<string, any> | null;
  task?: Record<string, any> | null;
}

/**
 * 档案 train.modelUid 与模型列表 uid 对齐：模型文件名可能带/不带 opensplat_ 前缀。
 * 返回唯一命中的模型，未命中返回 undefined。
 */
export function matchTrainedModel(tr: OcProfileTrain, models: TrainedModelItem[]): TrainedModelItem | undefined {
  if (!tr?.modelUid) return undefined;
  const id = tr.modelUid;
  const bare = id.replace(/^opensplat_/, '');
  return (
    models.find((m) => m.uid === id)
    ?? models.find((m) => m.uid === bare)
    ?? models.find((m) => m.uid.replace(/^opensplat_/, '') === id)
  );
}

/** 模型步数口径与模型列表一致：final_step → train_iters → iters → task.iters */
export function trainedModelSteps(m: TrainedModelItem): number | undefined {
  const v = m.meta?.final_step ?? m.meta?.train_iters ?? m.meta?.iters ?? m.task?.iters;
  return v == null || v === '' ? undefined : Number(v);
}

/**
 * 训练完成后档案质量字段的回填补丁：只补空值，绝不覆盖已有实测/人工值。
 * 无匹配或无需回填时返回空对象。
 */
export function pickTrainEnrich(tr: OcProfileTrain, models: TrainedModelItem[]): Partial<OcProfileTrain> {
  const m = matchTrainedModel(tr, models);
  if (!m) return {};
  const patch: Partial<OcProfileTrain> = {};
  if (tr.gauss == null && m.gaussian_count != null) {
    const g = Number(m.gaussian_count);
    if (Number.isFinite(g)) patch.gauss = g;
  }
  if (tr.iters == null) {
    const s = trainedModelSteps(m);
    if (s != null && Number.isFinite(s)) patch.iters = s;
  }
  if (tr.relOutliers == null) {
    const raw = m.meta?.quality?.rel_outliers;
    const rel = raw == null || raw === '' ? undefined : Number(raw);
    // meta 存百分数（12.5），档案存小数（0.125）；展示端统一 ×100
    if (rel != null && Number.isFinite(rel)) patch.relOutliers = rel / 100;
  }
  return patch;
}
