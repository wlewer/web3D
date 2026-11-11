/**
 * 中文原文 → 译文 的本地字典（构建期产物，运行时零 API）
 *
 * 来源：src/i18n/translation-cache.json（scripts/i18n 生成，含前端/后台/导入的人工译文）
 * 用途：给「数据驱动文案」用 —— 菜单名、枚举值、后端固定错误信息等
 *      这些字符串来自接口/配置，不走 t.xxx，但都是"固定文案"，可直接按中文原文查表。
 *
 * 原则：查不到就返回原文（绝不留空、绝不报错）。
 */
import cache from './translation-cache.json';
import type { Language } from './languages';

type Entry = Record<string, string | undefined>;

/** 中文原文 → { 'en-US': ..., 'ja-JP': ..., 'ko-KR': ... } */
const dict: Record<string, Entry> = (() => {
  const merged: Record<string, Entry> = {};
  const namespaces = ((cache as any)?.namespaces || {}) as Record<string, Record<string, Record<string, unknown>>>;
  for (const ns of Object.keys(namespaces)) {
    const table = namespaces[ns] || {};
    for (const [zh, langs] of Object.entries(table)) {
      if (!zh || !langs || typeof langs !== 'object') continue;
      merged[zh] = { ...(merged[zh] || {}), ...(langs as Entry) };
    }
  }
  return merged;
})();

/** 按中文原文查译文；未命中返回原文 */
export function dictLookup(text: string, lang: Language | string): string {
  if (!text || lang === 'zh-CN') return text;
  const entry = dict[text.trim()];
  if (!entry) return text;
  const hit = entry[lang];
  if (hit && hit !== text) return hit;
  // 目标语言未收录 → 回落英文（国际用户至少可读），绝不回落中文造成中英混杂
  const en = entry['en-US'];
  return en && en !== text ? en : text;
}

/**
 * 函数式文案入口（硬编码文案批量改造用）：key 就是中文原文本身。
 *
 *   <Text>{tf('模型总数')}</Text>      /      <Input placeholder={tf('请输入名称')} />
 *
 * 优点：无需维护 key 命名、无需改语言包结构、中文模式返回原文（零风险）；
 *      译文来自本地字典（translation-cache.json），**运行时零 API**。
 * 语言切换：setLanguage 会刷新页面，保证整页一致。
 */
export function tf(zh: string): string {
  if (!zh) return zh;
  const lang = (typeof localStorage !== 'undefined' && localStorage.getItem('language')) || 'zh-CN';
  return dictLookup(zh, lang);
}

/** 当前字典条目数（调试/巡检用） */
export function dictSize(): number {
  return Object.keys(dict).length;
}
