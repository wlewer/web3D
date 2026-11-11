/**
 * answerCache —— 同问缓存（0 token 复用上一次回答）
 * ------------------------------------------------------------------
 * 只缓存"没调工具"的纯知识型回答：这类答案不依赖实时数据，复用的风险最低。
 * 带 TTL（默认 24h）与条数上限；UI 必须标注"缓存 + 时间"，并提供"重新生成"。
 * 任何调用失败都不影响对话（读写全 try/catch）。
 */
const STORAGE_KEY = 'ai-answer-cache-v1';
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 50;

interface CacheEntry { a: string; ts: number }
type CacheMap = Record<string, CacheEntry>;

/** 归一化：去空白/标点/大小写，避免"同一句话换个标点"就 miss */
export function normalizeQuestion(q: string): string {
  return (q || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、；：,.!?;:"'“”‘’（）()【】\[\]]/g, '');
}

function loadAll(): CacheMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const map = raw ? (JSON.parse(raw) as CacheMap) : {};
    return map && typeof map === 'object' ? map : {};
  } catch {
    return {};
  }
}

function saveAll(map: CacheMap) {
  try {
    const entries = Object.entries(map).sort((a, b) => b[1].ts - a[1].ts).slice(0, MAX_ENTRIES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* 配额/隐私模式：忽略 */
  }
}

export function getCachedAnswer(q: string): CacheEntry | null {
  const key = normalizeQuestion(q);
  if (!key) return null;
  const hit = loadAll()[key];
  if (!hit) return null;
  if (Date.now() - hit.ts > CACHE_TTL_MS) return null;
  return hit;
}

/** 只允许缓存"无工具调用"的回答；调用方负责判断 */
export function putCachedAnswer(q: string, a: string) {
  const key = normalizeQuestion(q);
  if (!key || !a || a.length < 20) return;
  const map = loadAll();
  map[key] = { a, ts: Date.now() };
  saveAll(map);
}

export function clearAnswerCache() {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* 忽略 */ }
}
