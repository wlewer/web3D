/**
 * 模型分类（类型）选项与自定义分类
 * - 内置分类 = 后端枚举（13 类）
 * - 自定义分类存 localStorage：模型列表可直接新增/改成任意名称（后端 ModelUpdate.category 允许自定义字符串）
 * - 所有下拉/标签统一走这里，避免"列表看不到类型 / 不能改"的问题
 */
import type { ModelCategory } from '@/admin/core/types';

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

const STORAGE_KEY = 'web3d:model-custom-categories:v1';

export function loadCustomCategories(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

/** 新增自定义分类（重名/内置名忽略），返回最新列表 */
export function addCustomCategory(label: string): string[] {
  const name = label.trim();
  const cur = loadCustomCategories();
  if (!name) return cur;
  if (BUILTIN_CATEGORIES.some((c) => c.label === name || c.value === name)) return cur;
  if (!cur.includes(name)) cur.push(name);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cur)); } catch { /* 忽略写失败 */ }
  return cur;
}

/** 下拉选项：内置 + 自定义（value=label，保持可读；内置仍用英文 key 兼容老数据） */
export function getCategoryOptions(extra?: Array<string | undefined>): Array<{ value: string; label: string }> {
  const seen = new Set<string>();
  const out: Array<{ value: string; label: string }> = [];
  for (const c of BUILTIN_CATEGORIES) {
    if (seen.has(c.value)) continue;
    seen.add(c.value);
    out.push(c);
  }
  for (const name of [...loadCustomCategories(), ...(extra || []).filter(Boolean) as string[]]) {
    const key = String(name);
    if (seen.has(key)) continue;
    // 内置英文 key 已含 → 跳过；未知值按自定义显示
    if (BUILTIN_CATEGORIES.some((c) => c.value === key || c.label === key)) continue;
    seen.add(key);
    out.push({ value: key, label: key });
  }
  return out;
}

/** 展示名：内置→中文；自定义→原样；未知→原值 */
export function categoryLabel(value?: string | null): string {
  if (!value) return '未分类';
  return BUILTIN_CATEGORIES.find((c) => c.value === value)?.label || value;
}
