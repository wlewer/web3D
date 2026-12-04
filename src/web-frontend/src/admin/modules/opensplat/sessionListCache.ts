/** 会话级列表缓存：刷新页面后先秒开，再后台刷新；过期/损坏自动忽略。 */
export function readSessionCache<T>(key: string, ttlMs: number): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { t?: number; data?: T };
    if (!parsed?.t || Date.now() - parsed.t > ttlMs) return null;
    return parsed.data ?? null;
  } catch {
    return null;
  }
}

export function writeSessionCache<T>(key: string, data: T): void {
  try {
    sessionStorage.setItem(key, JSON.stringify({ t: Date.now(), data }));
  } catch {
    /* 配额不足时忽略，列表仍可用 */
  }
}
