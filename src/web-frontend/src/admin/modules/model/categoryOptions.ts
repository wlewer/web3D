/**
 * 模型类型字典（服务端统一管理，前端做内存缓存 + 订阅）
 *
 * - 权威数据：GET /api/v1/model-categories（后台可新增/改名/排序/停用）
 * - 本地兜底：内置 13 类（后端不可达时下拉仍可用）
 * - 历史自定义类型曾存 localStorage，这里首次加载会自动迁移到服务端并清空本地
 * - 所有下拉/标签统一走这里：getCategoryOptions() / categoryLabel()
 */
import type { ModelCategory } from '@/admin/core/types';
import { modelCategoriesApi, type ModelCategoryItem } from './api/modelCategories';

export const BUILTIN_CATEGORIES: Array<{ value: ModelCategory; label: string }> = [
  { value: 'character', label: '角色' },
  { value: 'scene', label: '场景' },
  { value: 'prop', label: '道具' },
  { value: 'vehicle', label: '载具' },
  { value: 'box', label: '盒子' },
  { value: 'animation', label: '动画' },
  { value: 'nature', label: '自然' },
  { value: 'animal', label: '动物' },
  { value: 'architecture', label: '建筑' },
  { value: 'food', label: '食品' },
  { value: 'industry', label: '工业' },
  { value: 'art', label: '艺术' },
  { value: 'other', label: '其他' },
];

const LEGACY_KEY = 'web3d:model-custom-categories:v1';

let cache: ModelCategoryItem[] | null = null;
let version = 0;
const listeners = new Set<() => void>();

function notify(): void {
  version += 1;
  listeners.forEach((cb) => cb());
}

export function subscribeCategories(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getCategoriesVersion(): number { return version; }

/** 已加载的服务端字典（未加载时 null） */
export function getCachedCategories(): ModelCategoryItem[] | null { return cache; }

/** 迁移历史本地自定义类型（一次性，成功后清空本地键） */
async function migrateLegacyLocal(): Promise<void> {
  let names: string[] = [];
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return;
    const arr = JSON.parse(raw);
    names = Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch { return; }
  for (const name of names) {
    try { await modelCategoriesApi.create({ label: name }); } catch { /* 已存在/失败都忽略 */ }
  }
  try { localStorage.removeItem(LEGACY_KEY); } catch { /* ignore */ }
}

/** 拉取服务端字典（管理页/列表/向导共用） */
export async function refreshCategories(): Promise<ModelCategoryItem[]> {
  await migrateLegacyLocal();
  const res = await modelCategoriesApi.list(true);
  cache = res.data?.data || [];
  notify();
  return cache || [];
}

/** 新增类型（服务端），成功后刷新缓存并返回新建项 */
export async function createCategory(label: string): Promise<ModelCategoryItem | null> {
  const name = label.trim();
  if (!name) return null;
  try {
    const res = await modelCategoriesApi.create({ label: name });
    await refreshCategories();
    return res.data;
  } catch (e) {
    // 已存在（409）→ 直接复用已有项，避免"新增失败"导致类型没应用上
    const status = (e as { response?: { status?: number } }).response?.status;
    if (status === 409) {
      const list = await refreshCategories();
      return list.find((c) => c.code === name || c.label === name) || null;
    }
    throw e;
  }
}

/** 下拉选项：服务端(enabled) 优先；未加载时用内置兜底；extra 用于补齐列表里出现的历史值 */
export function getCategoryOptions(extra?: Array<string | undefined>): Array<{ value: string; label: string }> {
  const out: Array<{ value: string; label: string }> = [];
  const seen = new Set<string>();
  const push = (value: string, label: string): void => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push({ value, label });
  };

  if (cache && cache.length) {
    cache.filter((c) => c.enabled).forEach((c) => push(c.code, c.label));
  } else {
    BUILTIN_CATEGORIES.forEach((c) => push(c.value, c.label));
  }
  (extra || []).filter(Boolean).forEach((v) => {
    const value = String(v);
    if (seen.has(value)) return;
    const found = cache?.find((c) => c.code === value);
    push(value, found?.label || value);
  });
  return out;
}

/** 展示名：字典 label 优先（含停用项）→ 内置 → 原值 */
export function categoryLabel(value?: string | null): string {
  if (!value) return '未分类';
  const hit = cache?.find((c) => c.code === value);
  if (hit) return hit.label;
  return BUILTIN_CATEGORIES.find((c) => c.value === value)?.label || value;
}
