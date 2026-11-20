// 用户级本地持久化命名空间。
// 同一浏览器可能被多个账号使用；会话/锁/档案若继续用全局 key，会互相串数据。
// 这里从 user_info / JWT sub 取用户 id，所有本地键加 `:<uid>` 后缀。

const CLAIM_KEY = 'oc.scopeClaimed.v1';

function ls(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

export function currentUserId(): string {
  const s = ls();
  if (!s) return '';
  try {
    const u = JSON.parse(s.getItem('user_info') || 'null');
    if (u && typeof u.id === 'string' && u.id) return u.id;
  } catch { /* noop */ }
  try {
    const token = s.getItem('access_token') || '';
    const b64 = token.split('.')[1];
    if (b64) {
      const b = b64.replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(atob(b));
      if (payload && typeof payload.sub === 'string' && payload.sub) return payload.sub;
    }
  } catch { /* noop */ }
  return '';
}

/** 当前用户作用域（无登录时 anon） */
export function ownerPrefix(): string {
  return currentUserId() || 'anon';
}

/**
 * 用户级 key。首次启用时把旧版无作用域数据“认领”给第一个登录用户，
 * 之后其他账号不会看到这份旧数据（避免跨账号泄漏）。
 */
export function userScopedKey(base: string): string {
  const uid = currentUserId();
  const s = ls();
  if (!uid || !s) return base;
  const key = `${base}:${uid}`;
  try {
    if (s.getItem(key) == null) {
      const claimed = s.getItem(CLAIM_KEY);
      if (!claimed) {
        const legacy = s.getItem(base);
        if (legacy != null) s.setItem(key, legacy);
        s.setItem(CLAIM_KEY, uid);
      }
    }
  } catch { /* 隐私模式 */ }
  return key;
}
