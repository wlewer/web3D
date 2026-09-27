/**
 * ★★ 剪影缓存单一真源（2026-09-26 闭环收口）
 *
 * 角色：把「首次加载算出的剪切轮廓」持久化到 IndexedDB，供同模型后续加载毫秒级回填，
 * 从而满足用户定稿诉求「触发即出轮廓」。**所有渐进路径（SOG / PLY·SPLAT / SPZ）共用本模块**，
 * 禁止在任何路径内再写第二套缓存实现（同物异名铁律）。
 *
 * 设计要点（每条都是实测踩出来的，改动前先读）：
 * 1. **key 规范为仅 pathname（去 origin/query）**：实测同一模型首次以相对路径、二次以带
 *    origin 的绝对路径加载，source 形态不一致 → key 漂移必 miss。query（`?ts=` 等）同样剔除。
 * 2. **key 携带内容指纹**：`${count}:${fp}`。count 之外再叠加指纹（SOG=meta.json 文本哈希、
 *    PLY/SPLAT/SPZ=文件字节数）——重新转换/替换源文件后 count 可能相同，仅靠 count 会命中
 *    旧剪影（幽灵轮廓）。指纹不符 → key 自然不同 → 落回首次计算，闭环自愈。
 * 3. **位置 Uint16 量化**（bbox 归一化，亚毫米精度，点云无可见损失）：体量减半（12MB→6MB），
 *    IndexedDB 读取快约一倍——这是把二次加载压进 500ms 的关键。
 * 4. **edge 位随缓存落盘**：剪影是「双层样式」（结构顶边缘亮而大 / 内部暗而小）。命中路径
 *    若拿不到 edge 位，剪影会退化成均匀微尘、且填充期「先描边」队列为空 → 与首次视觉不一致。
 * 5. **LRU 淘汰**：每条 3~7MB，无上限会让 IndexedDB 无界增长（超额后浏览器直接拒绝写入，
 *    表现为「缓存突然全部失效」）。写入后按条数 + 总字节双阈值淘汰最久未用。
 * 6. **任何缓存失败都不阻断加载**：全部异常静默降级为「正常扫描」。
 *
 * 调试探针：`window.__silDebug`（kind/src/key/hit/n/readMs/revealMs/writeMs）。
 */
/** 探针来源路径标识（e2e 判读用） */
export type SilCacheProbeKind = 'sog' | 'ply' | 'splat' | 'spz';

/** 算法/格式版本：缓存结构与算法语义变更时必须 +1（旧 key 自然失效，不污染新缓存） */
/**
 * ★ 采样语义变更必须 +1（2026-09-27 修真 bug）：
 *   窗口数 72→192、采样比例 0.25→0.12 属于**剪影语义变更**，但版本号没动 ⇒ 命中旧缓存、
 *   画面仍是旧采样结果（e2e 表现为「改了参数指标纹丝不动」，且抓到的帧带彩色=根本不是薄膜帧）。
 *   key 里只有 pathname+点数+内容指纹，**采样参数不在 key 中**，故版本是唯一失效手段。
 */
export const SIL_CACHE_VER = 7;
/**
 * ★ v6 → v7（2026-09-27，修「第二次加载变成立方体框架」）：
 *   量化 bbox（`SilCacheEntry.mn/mx`）的来源/语义发生过变更，而版本号没动 ⇒ 老设备上
 *   已写入的缓存会用**旧 bbox** 反量化，把整片点云 clamp 进错误的立方体，画面表现即
 *   用户截图里的「稀疏立体网格 / 假框架轮廓，且固定不动」；同一模型首次加载（miss，
 *   直接用解码位置）却完全正常 —— 典型的「第一次好、第二次坏」。
 *   版本 +1 让全部旧 key 自然失效；同时 `loadSogs` 命中端新增 bbox 与 meta 的对照校验
 *   （偏差 >5% 即丢弃重算）作为第二道自愈。
 */

const DB_NAME = 'wb-sil-cache';
const DB_VERSION = 2;
const STORE = 'sil';
const META_STORE = 'sil-meta';

/** 条数上限（超出按 LRU 淘汰） */
const MAX_ENTRIES = 12;
/** 总字节上限（超出按 LRU 淘汰） */
const MAX_BYTES = 96 * 1024 * 1024;

export interface SilCacheEntry {
  /** 位置：Uint16 量化（bbox 归一化），长度 n*3 */
  pos: Uint16Array;
  /** 点数 */
  n: number;
  /** 量化 bbox（min/max，世界坐标） */
  mn: number[];
  mx: number[];
  /**
   * 逐点边缘位（双层剪影样式）。长度 n；无结构判定语义的路径（SPZ）可省。
   * 1=结构顶边缘（亮而大，填充期转描边队列），0=内部（暗而小）。
   */
  edge?: Uint8Array;
  /** 源点绝对序号（PLY/SPLAT 路径必需：骨架缓冲按源点序索引；SOG 为密集序可省） */
  idx?: Uint32Array;
  // ★ 不存颜色：第二层「微尘剪影」是**无色**规格（2026-09-26 四层定稿）——
  //   色彩是第四层（真高斯）的专属语义，剪影层两路径统一中性灰，缓存无需颜色。
}

interface SilMetaRecord {
  at: number;
  bytes: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      // ★ 连接生命周期（P1 健壮性）：缓存的 IDBDatabase 在「他页删除/升级该库」「存储被
      //   浏览器回收」后会变成死连接——此后所有读写静默抛错 → 剪影缓存永久失效且无提示
      //   （用户观感＝「缓存突然不灵了」）。监听 close/versionchange 即清空句柄，下次重开。
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => {
        try { db.close(); } catch { /* ignore */ }
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;   // 打开失败不缓存失败的 Promise（否则本次会话永久降级）
      resolve(null);
    };
  });
  return dbPromise;
}

/**
 * 32 位 FNV-1a 文本哈希：SOG 路径的内容指纹（meta.json 文本，含 codebook）。
 * 重新转换必然重生成 codebook → 指纹变化；成本 ~0.1ms（几 KB 文本），可在热路径调用。
 */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * 缓存 key 单一生成出口。禁止在各路径内自行拼接 key（同物异名铁律）。
 * @param src 模型入口 URL（相对/绝对均可，内部规范为仅 pathname）
 * @param count 总点数（口径与骨架分配一致）
 * @param fingerprint 内容指纹：SOG=`fnv1a(meta.json 文本)`；PLY/SPLAT/SPZ=文件字节数
 */
export function silKeyOf(src: string, count: number, fingerprint: number): string {
  let path = src.replace(/\?[^#]*$/, '');
  try {
    path = new URL(src, typeof location !== 'undefined' ? location.href : undefined).pathname;
  } catch { /* blob:/data: 等 → 原样保留 */ }
  return `sil:v${SIL_CACHE_VER}:${path}:${count}:${fingerprint >>> 0}`;
}

export async function getSilCache(key: string): Promise<SilCacheEntry | null> {
  try {
    const db = await openDb();
    if (!db) return null;
    const entry = await new Promise<SilCacheEntry | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get(key);
      r.onsuccess = () => resolve(r.result as SilCacheEntry | undefined);
      r.onerror = () => reject(r.error);
    });
    if (!entry || !entry.pos || !(entry.n > 0)) return null;
    touchMeta(db, key);   // LRU 记账（fire-and-forget，不阻塞热路径）
    return entry;
  } catch {
    return null;
  }
}

export async function putSilCache(key: string, entry: SilCacheEntry): Promise<number> {
  try {
    const db = await openDb();
    if (!db) return 0;
    const bytes = entryBytes(entry);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE, META_STORE], 'readwrite');
      tx.objectStore(STORE).put(entry, key);
      tx.objectStore(META_STORE).put({ at: Date.now(), bytes } satisfies SilMetaRecord, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    void evict(db);
    return bytes;
  } catch {
    return 0;   // 缓存失败不阻断加载
  }
}

function touchMeta(db: IDBDatabase, key: string): void {
  try {
    const tx = db.transaction(META_STORE, 'readwrite');
    const store = tx.objectStore(META_STORE);
    const r = store.get(key);
    r.onsuccess = () => {
      const prev = r.result as SilMetaRecord | undefined;
      store.put({ at: Date.now(), bytes: prev?.bytes ?? 0 } satisfies SilMetaRecord, key);
    };
  } catch { /* 记账失败无碍 */ }
}

function entryBytes(e: SilCacheEntry): number {
  return e.pos.byteLength + (e.edge?.byteLength ?? 0) + (e.idx?.byteLength ?? 0);
}

/**
 * LRU 淘汰：条数与总字节双阈值。孤儿记录（有数据无 meta，如旧版本写入）一并清理。
 * 写入后异步执行，不影响调用方。
 */
async function evict(db: IDBDatabase): Promise<void> {
  try {
    const metas = await new Promise<Map<string, SilMetaRecord>>((resolve, reject) => {
      const out = new Map<string, SilMetaRecord>();
      const tx = db.transaction(META_STORE, 'readonly');
      const store = tx.objectStore(META_STORE);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) { resolve(out); return; }
        out.set(String(cur.key), cur.value as SilMetaRecord);
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
    const keys = await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction([STORE, META_STORE], 'readonly');
      const req = tx.objectStore(STORE).getAllKeys();
      req.onsuccess = () => resolve(req.result.map(String));
      req.onerror = () => reject(req.error);
    });
    const orphans = keys.filter((k) => !metas.has(k));
    const records = [...metas.entries()].map(([k, v]) => ({ k, at: v.at || 0, bytes: v.bytes || 0 }));
    // 最久未用在前
    records.sort((a, b) => a.at - b.at);
    let count = keys.length - orphans.length;
    let total = records.reduce((s, r) => s + r.bytes, 0);
    const doomed = [...orphans];
    for (const r of records) {
      if (count <= MAX_ENTRIES && total <= MAX_BYTES) break;
      doomed.push(r.k);
      count -= 1;
      total -= r.bytes;
    }
    if (!doomed.length) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE, META_STORE], 'readwrite');
      const data = tx.objectStore(STORE);
      const meta = tx.objectStore(META_STORE);
      for (const k of doomed) { data.delete(k); meta.delete(k); }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* 淘汰失败无碍（下次写入再试） */ }
}

// ── 量化 / 反量化（各路径共用，禁止各写一份） ────────────────────────────────

/**
 * 位置量化（bbox 归一化 → Uint16）。`idx` 为 null 时按密集序读取（SOG）；
 * 否则按 idx[i] 从源缓冲取值（PLY/SPLAT 的散写缓冲）。
 * @returns 量化数组（长度 n*3）
 */
export function quantizePos(
  src: Float32Array,
  idx: Uint32Array | null,
  n: number,
  mn: number[],
  mx: number[],
): Uint16Array {
  const out = new Uint16Array(n * 3);
  const dx = mx[0] - mn[0] || 1;
  const dy = mx[1] - mn[1] || 1;
  const dz = mx[2] - mn[2] || 1;
  for (let i = 0; i < n; i += 1) {
    const s = (idx ? idx[i] : i) * 3;
    const t0 = (src[s] - mn[0]) / dx;
    const t1 = (src[s + 1] - mn[1]) / dy;
    const t2 = (src[s + 2] - mn[2]) / dz;
    out[i * 3] = t0 <= 0 ? 0 : t0 >= 1 ? 65535 : ((t0 * 65535) + 0.5) | 0;
    out[i * 3 + 1] = t1 <= 0 ? 0 : t1 >= 1 ? 65535 : ((t1 * 65535) + 0.5) | 0;
    out[i * 3 + 2] = t2 <= 0 ? 0 : t2 >= 1 ? 65535 : ((t2 * 65535) + 0.5) | 0;
  }
  return out;
}

/** 单点反量化（命中回填路径逐点调用，无分配） */
export function dequantizePoint(q: Uint16Array, i: number, mn: number[], mx: number[], out: [number, number, number]): void {
  out[0] = mn[0] + (q[i * 3] / 65535) * (mx[0] - mn[0]);
  out[1] = mn[1] + (q[i * 3 + 1] / 65535) * (mx[1] - mn[1]);
  out[2] = mn[2] + (q[i * 3 + 2] / 65535) * (mx[2] - mn[2]);
}

/**
 * 整块反量化（SPZ 等「密集序、需要 Float32 连续缓冲」的路径用）。
 * @returns 长度 n*3 的 Float32Array
 */
export function dequantizeAll(q: Uint16Array, n: number, mn: number[], mx: number[]): Float32Array {
  const out = new Float32Array(n * 3);
  const dx = mx[0] - mn[0];
  const dy = mx[1] - mn[1];
  const dz = mx[2] - mn[2];
  for (let i = 0; i < n; i += 1) {
    out[i * 3] = mn[0] + (q[i * 3] / 65535) * dx;
    out[i * 3 + 1] = mn[1] + (q[i * 3 + 1] / 65535) * dy;
    out[i * 3 + 2] = mn[2] + (q[i * 3 + 2] / 65535) * dz;
  }
  return out;
}

// ── 统一探针（window.__silDebug，全路径一份，便于 e2e 一次性判读冷/热） ──────

/**
 * 每轮加载开始时重置探针。
 * ★ 必要性：`silProbe` 是**合并写入**（保留上一轮的 writeMs/bytes 等字段），若不在加载
 *   起点清空，缓存命中轮会读到上一轮的 writeMs，e2e 与人工排查都会被误导。
 */
export function silProbeReset(): void {
  if (typeof window === 'undefined') return;
  (window as unknown as { __silDebug?: Record<string, unknown> }).__silDebug = { startedAt: Date.now() };
}

export function silProbe(patch: {
  kind: SilCacheProbeKind;
  src: string;
  key: string;
  hit: boolean;
  n: number | null;
  readMs: number;
  revealMs?: number;
  writeMs?: number;
  bytes?: number;
  [k: string]: unknown;
}): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as { __silDebug?: Record<string, unknown> };
  const prev = w.__silDebug ?? {};
  w.__silDebug = { ...prev, ...patch };
}
