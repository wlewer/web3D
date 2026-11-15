/**
 * 图文自动语音导览 —— 文本清洗纯函数层（P0）
 *
 * 规格：docs/04-开发文档/展厅图文自动语音导览设计方案-v1.0.md §3.3
 *
 * ★ 单一真源：清洗规则**只此一份**。P1 后端合成（audio_guide.clean_for_tts）必须与本文件
 *   口径一致，且 `CLEAN_RULE_VERSION` 必须入 hash —— 规则升级后旧音频自动重合成，
 *   否则文本与音频口径会静默漂移且无人察觉（设计 v1.1 §8.2 缺口①）。
 *
 * 设计要点：
 *   - 纯函数、零 DOM 依赖 ⇒ 可直接单测，前后端可共用同一套规则描述；
 *   - 「空/纯标点/仅图片」必须判为**不可朗读**（按钮不渲染），语音是增强不是必填项。
 *
 * @date 2026-10-17
 */

/** 朗读文本上限（讲解音频 2~3 分钟是博物馆惯例时长） */
export const MAX_TTS_CHARS = 800;

/**
 * 清洗规则版本。★ 任何一条规则变更都必须自增本号 ——
 * 它会进入 P1 的 hash，保证规则升级后旧音频失效重合成。
 */
export const CLEAN_RULE_VERSION = '1';

/** Markdown 图片 `![alt](url)` → 整体丢弃（仅图片不算正文） */
const MD_IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g;
/** Markdown 链接 `[text](url)` → 保留可读文案 */
const MD_LINK_RE = /\[([^\]]*)\]\([^)]*\)/g;
/** 裸 URL */
const URL_RE = /https?:\/\/\S+|www\.\S+/gi;
/** emoji / 变体选择符 / 零宽连字（TTS 会读出怪名或跳过） */
const EMOJI_RE =
  /[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu;
/** Markdown 强调/引用/表格符号 */
const MD_MARK_RE = /[`*_#>~|]/g;
/** 行首列表符号 */
const LIST_BULLET_RE = /^\s*[-*+•]\s+/gm;
/** 标点前的多余空格（"你好 。" → "你好。"） */
const SPACE_BEFORE_PUNCT_RE = /\s+([。，、；：！？,.!?;:])/g;

/**
 * 组装朗读文本：多段按「标题。正文」顺序拼接，段间补句号形成自然停顿。
 *
 * 为什么在**清洗前**拼接：段与段之间需要句号分隔，而句号是朗读停顿的依据；
 * 先清洗会把各段自带的结尾标点与分隔句号混在一起，难以归一。
 *
 * @param parts 片段（null/空串自动跳过，调用方无需预过滤）
 */
export function composeSpeech(parts: Array<string | null | undefined> | string | null | undefined): string {
  const list = Array.isArray(parts) ? parts : [parts];
  return list
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .map((p) => p.trim())
    .join('。')
    .replace(/。{2,}/g, '。');
}

/**
 * 清洗为适合 TTS 朗读的纯文本。
 *
 * 规则（与 CLEAN_RULE_VERSION 绑定）：
 *   ① Markdown 图片整体丢弃（仅图片 ⇒ 结果为空 ⇒ 不出按钮）
 *   ② Markdown 链接保留文案、裸 URL 丢弃
 *   ③ emoji、变体选择符、零宽连字丢弃
 *   ④ 行首列表符号、Markdown 强调/引用符号丢弃
 *   ⑤ 空白/换行归一为单空格（朗读时即自然停顿）
 *   ⑥ 标点前多余空格归一
 *   ⑦ 超长截断并追加省略提示
 */
export function cleanForTts(raw: string, maxChars: number = MAX_TTS_CHARS): string {
  if (!raw) return '';
  let s = raw;
  s = s.replace(MD_IMAGE_RE, '');
  s = s.replace(MD_LINK_RE, '$1');
  s = s.replace(URL_RE, '');
  s = s.replace(EMOJI_RE, '');
  s = s.replace(LIST_BULLET_RE, '');
  s = s.replace(MD_MARK_RE, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(SPACE_BEFORE_PUNCT_RE, '$1');
  if (s.length > maxChars) {
    s = `${s.slice(0, maxChars).trimEnd()}…（内容较长，已省略后续）`;
  }
  return s;
}

/** 去除标点与符号后是否还剩实质内容（防「纯标点」被判为可读） */
const PUNCT_SYMBOL_RE = /[\s\p{P}\p{S}]/gu;

/**
 * 是否存在**可朗读**的正文。
 *
 * 空正文 / 纯标点 / 仅图片 ⇒ false ⇒ 按钮不渲染（设计 §3.1「自动降噪」）。
 * 语音是增强项，正文缺失时体检不报错、按钮直接消失。
 */
export function hasSpeakableText(parts: Array<string | null | undefined> | string | null | undefined): boolean {
  const cleaned = cleanForTts(composeSpeech(parts));
  return cleaned.replace(PUNCT_SYMBOL_RE, '').length > 0;
}

/** 组装 + 清洗一步到位（组件/后端共用的便捷入口） */
export function buildSpeechText(
  parts: Array<string | null | undefined> | string | null | undefined,
  maxChars: number = MAX_TTS_CHARS,
): string {
  return cleanForTts(composeSpeech(parts), maxChars);
}
