/**
 * 标注列表查询测试（★ P0-6 回归保护 / 规范 §13 的「可自动化」要求）
 *
 * 说明：被测函数签名约束 `T extends ExtendedAnnotation`，而测试只关心少数几个字段，
 * 故按项目既有惯例用 `any` 构造最小样本（同 `editorStore.test.ts`）。
 */
import { describe, it, expect } from 'vitest';
import { filterAndSortAnnotations } from './annotationListQuery';

/** 造一条最小标注 */
const mk = (id: string, patch: Record<string, unknown> = {}): any => ({
  id, type: 'pin', title: id, number: 1, ...patch,
});

const LIST: any[] = [
  mk('a1', { number: 3, title: '泵房温度', type: 'measure' }),
  mk('a2', { number: 1, title: '大门', subtitle: '南门', type: 'pin', level: 2 }),
  mk('a3', { number: 2, title: '危险区', type: 'hazard', level: 1 }),
];

const q = (patch: Partial<{ query: string; typeFilter: string; sortKey: 'default' | 'number' | 'type' | 'level' }> = {}) => ({
  query: '', typeFilter: 'all', sortKey: 'default' as const, ...patch,
});

describe('filterAndSortAnnotations', () => {
  it('默认：返回全部且保持原顺序', () => {
    const out = filterAndSortAnnotations(LIST, q());
    expect(out.map((x) => x.id)).toEqual(['a1', 'a2', 'a3']);
  });

  it('按类型过滤', () => {
    expect(filterAndSortAnnotations(LIST, q({ typeFilter: 'hazard' })).map((x) => x.id)).toEqual(['a3']);
  });

  it('类型缺失时按 pin 处理（与画布默认一致）', () => {
    const list: any[] = [{ id: 'x', title: 'x' }];
    expect(filterAndSortAnnotations(list, q({ typeFilter: 'pin' })).length).toBe(1);
    expect(filterAndSortAnnotations(list, q({ typeFilter: 'measure' })).length).toBe(0);
  });

  it('搜索命中 标题 / 副标题 / 类型 / id（大小写不敏感）', () => {
    expect(filterAndSortAnnotations(LIST, q({ query: '温度' })).map((x) => x.id)).toEqual(['a1']);
    expect(filterAndSortAnnotations(LIST, q({ query: '南门' })).map((x) => x.id)).toEqual(['a2']);
    expect(filterAndSortAnnotations(LIST, q({ query: 'HAZARD' })).map((x) => x.id)).toEqual(['a3']);
    expect(filterAndSortAnnotations(LIST, q({ query: 'a2' })).map((x) => x.id)).toEqual(['a2']);
  });

  it('搜索无匹配 → 空数组', () => {
    expect(filterAndSortAnnotations(LIST, q({ query: '不存在的东西' }))).toEqual([]);
  });

  it('搜索与类型过滤叠加（AND 关系）', () => {
    expect(filterAndSortAnnotations(LIST, q({ query: 'a', typeFilter: 'measure' })).map((x) => x.id)).toEqual(['a1']);
  });

  it('排序：按编号升序', () => {
    expect(filterAndSortAnnotations(LIST, q({ sortKey: 'number' })).map((x) => x.number)).toEqual([1, 2, 3]);
  });

  it('排序：按类型（字母序）', () => {
    expect(filterAndSortAnnotations(LIST, q({ sortKey: 'type' })).map((x) => x.type)).toEqual([
      'hazard', 'measure', 'pin',
    ]);
  });

  it('排序：按层级降序，缺省视为 0', () => {
    expect(filterAndSortAnnotations(LIST, q({ sortKey: 'level' })).map((x) => x.id)).toEqual(['a2', 'a3', 'a1']);
  });

  it('排序不修改原数组顺序（纯函数）', () => {
    const before = LIST.map((x) => x.id);
    filterAndSortAnnotations(LIST, q({ sortKey: 'number' }));
    expect(LIST.map((x) => x.id)).toEqual(before);
  });
});
