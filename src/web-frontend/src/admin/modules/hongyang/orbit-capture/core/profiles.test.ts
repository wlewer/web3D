import { describe, it, expect } from 'vitest';
import { mergeSnapshotWork, trimProfiles, type OcProfile } from './profiles';

const profile = (id: string, updatedAt: number, starred = false): OcProfile => ({
  v: 1,
  id,
  modelKey: id,
  name: id,
  kind: 'mesh',
  createdAt: updatedAt,
  updatedAt,
  runs: [],
  summary: {
    mode: '3dgs', trajMode: 'spherical', tiers: 2, gapDeg: 30, cameras: 24,
    lighting: '1/1/0', passRate: 1, frames: 80,
  },
  snapshot: {},
  starred,
  starredAt: starred ? updatedAt : undefined,
});

describe('作品绑定：重新录制不丢作品', () => {
  const work = {
    platform: 'zhitianxia' as const,
    url: 'https://3d.explorerglobal.cn/model/gx4o8v42',
    workId: 'gx4o8v42',
    boundAt: 123,
  };

  it('新采集快照没有 work 时沿用旧绑定', () => {
    const prev = profile('m1', 1);
    prev.snapshot = { work };
    expect(mergeSnapshotWork(prev, { recMode: '3dgs' }).work).toEqual(work);
  });

  it('新快照显式带 work 时以新值为准', () => {
    const prev = profile('m1', 1);
    prev.snapshot = { work };
    const next = { ...work, workId: 'new-id', url: 'https://3d.explorerglobal.cn/model/new-id' };
    expect(mergeSnapshotWork(prev, { work: next }).work).toEqual(next);
  });
});

describe('档案淘汰：标星优先保护', () => {  it('普通档案超过 40 条时只淘汰最旧普通档案', () => {
    const normal = Array.from({ length: 45 }, (_, i) => profile(`n${i}`, i + 1));
    const { kept, evicted } = trimProfiles(normal);
    expect(kept).toHaveLength(40);
    expect(evicted).toHaveLength(5);
    expect(evicted.map((p) => p.id).sort()).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
  });

  it('标星档案不占普通配额，也不被淘汰', () => {
    const starred = [profile('s1', 1, true), profile('s2', 2, true)];
    const normal = Array.from({ length: 42 }, (_, i) => profile(`n${i}`, 100 + i));
    const { kept, evicted } = trimProfiles([...starred, ...normal]);
    expect(kept.filter((p) => p.starred)).toHaveLength(2);
    expect(kept.filter((p) => !p.starred)).toHaveLength(40);
    expect(evicted.every((p) => !p.starred)).toBe(true);
    expect(evicted).toHaveLength(2);
  });

  it('普通档案按最近更新保留', () => {
    const list = Array.from({ length: 41 }, (_, i) => profile(`n${i}`, i));
    const { kept } = trimProfiles(list);
    expect(kept.some((p) => p.id === 'n0')).toBe(false);
    expect(kept.some((p) => p.id === 'n40')).toBe(true);
  });
});
