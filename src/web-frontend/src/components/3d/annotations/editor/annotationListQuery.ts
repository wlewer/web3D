/**
 * 标注列表查询（过滤 + 排序）——**纯函数**，便于单测
 *
 * ★ 规范 §13 要求 P0-6 的「过滤/排序」必须是**可自动化验证**的，故从组件里抽出。
 * 排序一律返回**新数组**（不改入参），默认序则原样返回（保持创建顺序 = 用户心智顺序）。
 */
import type { ExtendedAnnotation } from './editorTypes';

export type ListSortKey = 'default' | 'number' | 'type' | 'level';

export interface ListQuery {
  /** 关键词（命中 标题 / 副标题 / 类型 / id，大小写不敏感） */
  query: string;
  /** 'all' 或某个标注类型 */
  typeFilter: string;
  sortKey: ListSortKey;
}

/** 按查询条件过滤并排序标注列表 */
export function filterAndSortAnnotations<T extends ExtendedAnnotation>(list: T[], q: ListQuery): T[] {
  const kw = q.query.trim().toLowerCase();
  const out = list.filter((a) => {
    if (q.typeFilter !== 'all' && (a.type || 'pin') !== q.typeFilter) return false;
    if (!kw) return true;
    return (
      (a.title ?? '').toLowerCase().includes(kw) ||
      (a.subtitle ?? '').toLowerCase().includes(kw) ||
      (a.type ?? '').toLowerCase().includes(kw) ||
      a.id.toLowerCase().includes(kw)
    );
  });

  switch (q.sortKey) {
    case 'number':
      return [...out].sort((x, y) => (x.number ?? 0) - (y.number ?? 0));
    case 'type':
      return [...out].sort((x, y) => String(x.type ?? '').localeCompare(String(y.type ?? '')));
    case 'level':
      return [...out].sort(
        (x, y) => Number((y as { level?: number }).level ?? 0) - Number((x as { level?: number }).level ?? 0),
      );
    default:
      return out;
  }
}
