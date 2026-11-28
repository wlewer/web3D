import { describe, expect, it } from 'vitest';
import { matchTrainedModel, pickTrainEnrich, trainedModelSteps, type TrainedModelItem } from './trainEnrich';
import type { OcProfileTrain } from './profiles';

const tr = (patch: Partial<OcProfileTrain> = {}): OcProfileTrain => ({
  platform: 'local',
  modelUid: 'opensplat_ab12cd34',
  ...patch,
} as OcProfileTrain);

const model = (patch: Partial<TrainedModelItem> = {}): TrainedModelItem => ({
  uid: 'opensplat_ab12cd34',
  gaussian_count: 149815,
  meta: { final_step: 3000 },
  ...patch,
});

describe('matchTrainedModel', () => {
  it('精确命中 uid', () => {
    expect(matchTrainedModel(tr(), [model()])?.uid).toBe('opensplat_ab12cd34');
  });
  it('档案带前缀、文件不带前缀也能命中', () => {
    expect(matchTrainedModel(tr(), [model({ uid: 'ab12cd34' })])?.uid).toBe('ab12cd34');
  });
  it('档案不带前缀、文件带前缀也能命中', () => {
    expect(matchTrainedModel(tr({ modelUid: 'ab12cd34' }), [model()])?.uid).toBe('opensplat_ab12cd34');
  });
  it('无匹配返回 undefined', () => {
    expect(matchTrainedModel(tr(), [model({ uid: 'other' })])).toBeUndefined();
    expect(matchTrainedModel({ platform: 'local' } as OcProfileTrain, [model()])).toBeUndefined();
  });
});

describe('trainedModelSteps', () => {
  it('优先 final_step', () => {
    expect(trainedModelSteps(model({ meta: { final_step: 800, train_iters: 7000 } }))).toBe(800);
  });
  it('回退 train_iters / iters / task.iters', () => {
    expect(trainedModelSteps(model({ meta: { train_iters: 7000 } }))).toBe(7000);
    expect(trainedModelSteps(model({ meta: { iters: 1500 } }))).toBe(1500);
    expect(trainedModelSteps(model({ meta: null, task: { iters: 600 } }))).toBe(600);
  });
  it('缺失返回 undefined', () => {
    expect(trainedModelSteps(model({ meta: null, task: null }))).toBeUndefined();
  });
});

describe('pickTrainEnrich', () => {
  it('缺 gauss/iters 时补齐', () => {
    expect(pickTrainEnrich(tr(), [model()])).toEqual({ gauss: 149815, iters: 3000 });
  });
  it('已有值不覆盖', () => {
    expect(pickTrainEnrich(tr({ gauss: 1, iters: 2 }), [model()])).toEqual({});
  });
  it('只补缺失的一半', () => {
    expect(pickTrainEnrich(tr({ gauss: 1 }), [model()])).toEqual({ iters: 3000 });
  });
  it('模型缺计数时不写 NaN', () => {
    expect(pickTrainEnrich(tr(), [model({ gaussian_count: null, meta: null })])).toEqual({});
  });
  it('meta.quality.rel_outliers 存在时回填相对浮点（百分数转小数）', () => {
    expect(pickTrainEnrich(tr(), [model({ meta: { final_step: 2000, quality: { rel_outliers: 12.5 } } })]))
      .toEqual({ gauss: 149815, iters: 2000, relOutliers: 0.125 });
  });
  it('已有 relOutliers 不覆盖', () => {
    expect(pickTrainEnrich(tr({ relOutliers: 0.05 }), [model({ meta: { final_step: 3000, quality: { rel_outliers: 20 } } })]))
      .toEqual({ gauss: 149815, iters: 3000 });
  });
  it('rel_outliers 为 null/空串时不写假 0', () => {
    const base = tr({ gauss: 1, iters: 2 });
    expect(pickTrainEnrich(base, [model({ meta: { quality: { rel_outliers: null } } })])).toEqual({});
    expect(pickTrainEnrich(base, [model({ meta: { quality: { rel_outliers: '' } } })])).toEqual({});
  });
  it('无匹配返回空补丁', () => {
    expect(pickTrainEnrich(tr(), [])).toEqual({});
  });
});
