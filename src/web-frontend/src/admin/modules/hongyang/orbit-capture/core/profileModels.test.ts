import { describe, expect, it } from 'vitest';
import { matchProfileModels, pickCurrentModel, modelToCard } from './profileModels';

const model = (uid: string, meta: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  uid,
  name: `${uid}.ply`,
  meta,
  modified_ts: (extra.modified_ts as number) ?? 1,
  gaussian_count: extra.gaussian_count ?? 1000,
  display_name: extra.display_name,
});

const profile = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  name: 'RobotExpressive',
  modelKey: 'https://threejs.org/examples/models/gltf/RobotExpressive/RobotExpressive.glb',
  snapshot: {},
  ...over,
});

describe('matchProfileModels', () => {
  it('matches by import uid from snapshot.train', () => {
    const p = profile({ snapshot: { train: { importUid: 'orbit_a' } } });
    const cards = matchProfileModels(p, [
      model('m1', { import_uid: 'orbit_a', final_step: 1000, image_count: 48 }),
      model('m2', { import_uid: 'orbit_b' }),
    ]);
    expect(cards.map((c) => c.uid)).toEqual(['m1']);
    expect(cards[0].steps).toBe(1000);
    expect(cards[0].views).toBe(48);
  });

  it('falls back to capture family key vs profile name', () => {
    const cards = matchProfileModels(profile(), [
      model('m1', { capture_family_key: 'robotexpressive-commercial', import_uid: 'orbit_x' }),
      model('m2', { capture_family_key: 'brainstem', import_uid: 'orbit_y' }),
    ]);
    expect(cards.map((c) => c.uid)).toEqual(['m1']);
  });

  it('dedupes by uid and ignores checkpoints-less entries without identity', () => {
    const cards = matchProfileModels(profile(), [
      model('m1', { capture_family_key: 'robotexpressive' }),
      model('m1', { capture_family_key: 'robotexpressive' }),
      model('m2', {}),
    ]);
    expect(cards).toHaveLength(1);
  });

  it('orders by moment m0 -> m15, then by modified time', () => {
    const families = { capture_family_key: 'robotexpressive' };
    const cards = matchProfileModels(profile(), [
      model('late', { ...families, import_uid: 'orbit_b' }, { display_name: '素材·m15·24v·1000步', modified_ts: 2 }),
      model('early', { ...families, import_uid: 'orbit_a' }, { display_name: '素材·m0·24v·1000步', modified_ts: 9 }),
      model('plain', { ...families, import_uid: 'orbit_c' }, { display_name: '素材·48v·1000步', modified_ts: 5 }),
    ]);
    expect(cards.map((c) => c.uid)).toEqual(['early', 'late', 'plain']);
  });

  it('keeps only the best version per import pack (higher steps, then newer)', () => {
    const p = profile({ snapshot: { train: { importUid: 'orbit_a' } } });
    const cards = matchProfileModels(p, [
      model('m1000', { import_uid: 'orbit_a', final_step: 1000 }, { modified_ts: 9 }),
      model('m2000', { import_uid: 'orbit_a', final_step: 2000 }, { modified_ts: 5 }),
      model('m2000b', { import_uid: 'orbit_a', final_step: 2000 }, { modified_ts: 7 }),
    ]);
    expect(cards.map((c) => c.uid)).toEqual(['m2000b']);
  });

  it('pickCurrentModel prefers explicit uid else the last completed', () => {
    const cards = [modelToCard(model('a', { display_name: 'A' })), modelToCard(model('b', { display_name: 'B' }))];
    expect(pickCurrentModel(cards, 'a')?.uid).toBe('a');
    expect(pickCurrentModel(cards)?.uid).toBe('b');
    expect(pickCurrentModel([], 'x')).toBeUndefined();
  });

  it('surfaces holdout metrics for card display', () => {
    const c = modelToCard(model('m1', { final_step: 1000, image_count: 48, holdout_eval: { psnr: 33.16, ssim: 0.985 } }));
    expect(c.psnr).toBe(33.16);
    expect(c.ssim).toBe(0.985);
  });
});
