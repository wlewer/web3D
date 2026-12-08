import { userScopedKey } from './userScope';

// 自动填写的「手动锁定」持久化：3D 轨迹 / 4D 阵列 / 输出参数各一组。
// 语义：用户手动改过的字段永久不被自动推荐覆盖；「恢复智能自动填充」显式清空。

export interface OcLocks {
  v: 1;
  traj: string[];
  rig: string[];
  options: string[];
}

const KEY = 'oc.framingLocks.v1';

const empty = (): OcLocks => ({ v: 1, traj: [], rig: [], options: [] });

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0))] : [];

/** 容错解析：损坏/旧版本/注入对象一律降级为空，不阻塞页面 */
export function sanitizeLocks(raw: unknown): OcLocks {
  if (!raw || typeof raw !== 'object') return empty();
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return empty();
  return { v: 1, traj: strings(r.traj), rig: strings(r.rig), options: strings(r.options) };
}

export function loadLocks(): OcLocks {
  try {
    const raw = localStorage.getItem(userScopedKey(KEY));
    return raw ? sanitizeLocks(JSON.parse(raw)) : empty();
  } catch {
    return empty();
  }
}

export function saveLocks(l: OcLocks): void {
  try {
    localStorage.setItem(userScopedKey(KEY), JSON.stringify(sanitizeLocks(l)));
  } catch {
    /* 存储满/隐私模式：锁仍在内存态，不阻塞使用 */
  }
}

export const LOCKS_KEY = KEY;
