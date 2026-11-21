// ───────────────────────── 会话持久化（HONGYANG）─────────────────────────
//
// 目标（用户定调）：画布里的模型 + 全部采集参数在刷新 / 断网后依然保留——
// 「只要没换模型，回来就还是那个模型 + 那套参数」，不用每次重新选。
//
// 两层存储：
//   ① 参数快照（options / traj / rec 配置 / 画幅 / 网格 / 模型引用）
//      → localStorage（JSON，几十 KB）
//   ② 模型文件字节 → IndexedDB（.spz/.glb 可能几 MB~几十 MB，
//      localStorage 放不下；字节缓存让「断网恢复」成为可能——
//      刷新后直接从本地字节出图，不再依赖外网/后端在线）
//
// 全部容错：任何一步失败都静默降级为「无会话」，绝不阻塞正常使用。
// ★ 降级也要留痕：失败统一经官方 errorReporter 上报（soft 级），否则"会话为什么没了"永远成谜。

import { ocSoft } from './diagnostics';

/** 会话里保存的模型引用：key 是字节缓存的索引 */
export interface OcSessionModel {
  /** 字节缓存 key：URL 模型 = 原始 URL；本地文件 = file:<名>:<字节数> */
  key: string;
  /** 展示名（面板标签 / 视口 hint） */
  name: string;
  kind: 'mesh' | 'gaussian';
  /**
   * ★ 原始文件名/URL（带扩展名）：恢复时 blob URL 没有扩展名，
   * 视口必须靠它判定 .spz/.glb/.ply 走哪条解析管线；
   * 缺了它 .spz 缓存会被 PLYLoader 当成 PLY 解析出空几何（实测报错）。
   */
  hint?: string;
  /** 原始 URL（字节缓存未命中时在线兜底；本地文件没有） */
  url?: string;
}

export interface OcSession {
  v: 1;
  savedAt: number;
  model?: OcSessionModel;
  options?: unknown;
  traj?: unknown;
  rec?: unknown;
  recMode?: '3dgs' | '4dgs';
  gridOn?: boolean;
}

const SESSION_KEY = 'oc.session.v1';

export function saveSession(s: Omit<OcSession, 'v' | 'savedAt'>): void {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ ...s, v: 1, savedAt: Date.now() }));
  } catch (e) { ocSoft('session', 'saveSession(localStorage)', e); /* 隐私模式 / 容量满：降级 */ }
}

/**
 * ★ §39 结构校验：旧实现只查 v===1，损坏的数值字段（如 captureHeight=NaN 经 JSON 变 null、
 *   或字符串）会流到 aspectDims → RT 尺寸 NaN → 出帧失败。这里做字段级 normalize：
 *   关键数值非法则丢弃该字段（使用方回退默认），对象字段非 object 则丢弃。
 *   不引入依赖、不拒绝整个会话——部分损坏仍能恢复其余参数。
 */
function sanitizeSession(s: OcSession): OcSession {
  if (s.options && typeof s.options === 'object') {
    const o = s.options as Record<string, unknown>;
    const h = o.captureHeight;
    if (typeof h !== 'number' || !Number.isFinite(h) || h < 256 || h > 4096) delete o.captureHeight;
    const fov = o.fovDeg;
    if (typeof fov !== 'number' || !Number.isFinite(fov) || fov <= 0 || fov >= 180) delete o.fovDeg;
  }
  if (s.traj && typeof s.traj !== 'object') delete s.traj;
  if (s.rec && typeof s.rec !== 'object') delete s.rec;
  return s;
}

export function loadSession(): OcSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as OcSession;
    if (!s || s.v !== 1 || typeof s !== 'object') return null;
    return sanitizeSession(s);
  } catch (e) { ocSoft('session', 'loadSession(JSON解析)', e); return null; }
}

// ── 模型字节缓存（IndexedDB）──

const DB_NAME = 'oc-cache-v1';
const STORE = 'models';
/** 缓存总量上限：超出按最旧淘汰（模型大多 5~60MB，5 个 60MB 也才 300MB） */
const MAX_CACHE_BYTES = 400 * 1024 * 1024;

function openDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

export interface CachedModel {
  key: string;
  name: string;
  buf: ArrayBuffer;
  ts: number;
}

export async function cacheModelBytes(key: string, name: string, buf: ArrayBuffer): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ key, name, buf, ts: Date.now() } satisfies CachedModel);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    void pruneCache();
  } catch (e) { ocSoft('session', 'cacheModelBytes(IndexedDB)', e); /* 缓存失败不影响功能 */ }
}

export async function getCachedModel(key: string): Promise<CachedModel | null> {
  try {
    const db = await openDb();
    const rec = await new Promise<CachedModel | undefined>((res, rej) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get(key);
      r.onsuccess = () => res(r.result as CachedModel | undefined);
      r.onerror = () => rej(r.error);
    });
    db.close();
    return rec ?? null;
  } catch (e) { ocSoft('session', 'getCachedModel', e); return null; }
}

export async function pruneCache(maxBytes = MAX_CACHE_BYTES): Promise<void> {
  try {
    const db = await openDb();
    const all = await new Promise<CachedModel[]>((res, rej) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).getAll();
      r.onsuccess = () => res((r.result ?? []) as CachedModel[]);
      r.onerror = () => rej(r.error);
    });
    let total = all.reduce((a, m) => a + m.buf.byteLength, 0);
    if (total <= maxBytes) { db.close(); return; }
    const oldest = [...all].sort((a, b) => a.ts - b.ts);
    for (const m of oldest) {
      if (total <= maxBytes) break;
      await new Promise<void>((res, rej) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(m.key);
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      total -= m.buf.byteLength;
    }
    db.close();
  } catch (e) { ocSoft('session', 'pruneCache', e); /* 淘汰失败无害 */ }
}

/** 本地文件 → 稳定缓存 key（同名同大小的文件视为同一份） */
export function fileCacheKey(name: string, size: number): string {
  return `file:${name}:${size}`;
}
