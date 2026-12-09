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
  // ── 训练配方溯源（2026-12-08）：PSNR/SSIM（结果）+ res/densify/seedMode（配方），
  //    只补空不覆盖——用户"最有利数据参数可溯源"的档案侧落点。
  const he = (m.meta?.holdout_eval ?? {}) as Record<string, unknown>;
  if (tr.psnr == null && Number.isFinite(Number(he.psnr))) patch.psnr = Number(he.psnr);
  if (tr.ssim == null && Number.isFinite(Number(he.ssim))) patch.ssim = Number(he.ssim);
  const l3 = (m.meta?.l3_train ?? {}) as Record<string, unknown>;
  if (tr.res == null && l3.res != null && Number.isFinite(Number(l3.res))) patch.res = Number(l3.res);
  const dens = l3.densify_until ?? m.meta?.densify_until; // 老流水线写在顶层
  if (tr.densify == null && dens != null && Number.isFinite(Number(dens))) patch.densify = Number(dens);
  if (tr.seedMode == null && l3.seed_mode) patch.seedMode = String(l3.seed_mode);
  return patch;
}
