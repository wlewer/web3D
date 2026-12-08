// ───────────────────────── 模型档案库（HONGYANG）─────────────────────────
//
// 目标（用户定调）：「一个模型对应一个列表行」，主列表把这个模型用过的录制参数
// 一览无余；点进去是该模型的海报/帧网格，详情是整个参数快照 + 一键套用。
// 下次给同一模型取景时，不用重新试参数 —— 这就是「参数可复现」的 UI 落点。
//
// 数据源不是新造的：录制开始瞬间页面已冻结 traj / options / rec（与导出 ZIP 的
// metadata.json 同源），这里只把它按 modelKey 归集成一份本地索引。
//
// 存储分层（与 core/session.ts 完全隔离，避免 IndexedDB 版本号互相打架）：
//   ① 索引（参数快照 + 决策摘要 + 采集记录元数据）→ localStorage  oc.profiles.v1
//   ② 海报 / 帧网格缩略图（压缩 JPEG dataURL）→ IndexedDB  oc-profiles-v1 / assets
//
// 全部容错：任何一步失败都静默降级，绝不阻塞录制主链路。
// ★ 降级也要留痕：失败统一经官方 errorReporter 上报（soft 级），否则"档案为什么没了"永远成谜。

import type { CaptureOptions, ModelKind, TrajectoryConfig } from './types';
import { ocSoft } from './diagnostics';
import { ownerPrefix, userScopedKey } from './userScope';

/** 训练作品绑定：平台作品链接 + 复查结论 */
export interface OcProfileWork {
  platform: 'zhitianxia' | 'other';
  url: string;
  workId?: string;
  title?: string;
  /** 绑定时间（ms） */
  boundAt: number;
  /** 人工复查结论：模型问题 / 下一轮素材要改什么 */
  note?: string;
}

/** 训练关联：这条录制素材对应的本地/平台训练结果（用于追溯与对比） */
export interface OcProfileTrain {
  platform: 'local' | 'zhitianxia' | 'other';
  /** 本地 OpenSplat 模型 uid（如 robot3000_150k） */
  modelUid?: string;
  /** 录制导入包 uid（orbit_xxx）或视频帧任务 id */
  importUid?: string;
  captureSessionId?: string;
  frameTask?: string;
  iters?: number;
  seeds?: number;
  gauss?: number;
  /** 相对浮点（>1.6×中位距离） */
  relOutliers?: number;
  /** viewer26 截图清晰度（Laplacian 方差） */
  sharpness?: number;
  grade?: 'ok' | 'warn' | 'fail';
  previewUrl?: string;
  note?: string;
  /** ── 训练配方溯源（2026-12-08，用户"最有利参数可溯源"）：只补空不覆盖已有实测 ── */
  /** 留出评测 PSNR（holdout_eval） */
  psnr?: number;
  /** 留出评测 SSIM */
  ssim?: number;
  /** 训练监督分辨率（l3_train.res，清晰度档位主杠杆） */
  res?: number;
  /** densify_until（高斯密度/近距离不掉点主杠杆） */
  densify?: number;
  /** 种子模式（l3_train.seed_mode） */
  seedMode?: string;
}

/** 参数快照：字段名与导出 metadata.json 对齐，详情页可直接核对 */
export interface OcProfileSnapshot {
  traj?: TrajectoryConfig;
  options?: CaptureOptions;
  /** RecSettings（不 import .tsx 组件，避免反向依赖；结构由页面原样写入/还原） */
  rec?: Record<string, unknown>;
  recMode?: '3dgs' | '4dgs';
  gridOn?: boolean;
  /**
   * 训练作品绑定：素材在某平台训练后，把作品链接挂在这条档案上。
   * 存在 snapshot JSON 里，随档案快照跨设备同步，不需要单独建表。
   */
  work?: OcProfileWork;
  /** 训练关联：本地模型 uid / 导入包 / 步数种子高斯/质量（跨设备同步） */
  train?: OcProfileTrain;
  /** 取景时的模型包围球半径，供「层高 ≈ X m」只读核对 */
  boundsRadius?: number;
  /** 阵列实际半径（米），层高 = R ×(sin 上层 − sin 下层) */
  rigRadiusM?: number;
  /**
   * ★ §48 质检自修复后的取景参数：与本条素材同源，供下次同类模型套用时直接带出好参数。
   *   与原始 traj/rig 分开存——原始数据必须忠实反映"这批素材实际用什么参数拍的"，
   *   autoFixed 则是"学到的经验"，两者语义不同不可混写。
   */
  autoFixed?: {
    radiusScale?: number;      // 3D 修复后的距离系数
    rigRadiusM?: number;       // 4D 修复后的阵列半径（米）
    coverBefore: number;       // 修复前覆盖率
    coverAfter: number;        // 修复后覆盖率
    at: number;                // 时间戳
  };
}

/** 主列表决策级摘要：只放 6 个能决定「怎么取景」的字段，全量留给详情（去冗余） */
export interface OcProfileSummary {
  mode: '3dgs' | '4dgs';
  /** 3D = 轨迹模式；4D = 阵列布局 */
  trajMode: string;
  /** 球体层数（3D effectiveTiers / 4D domeTierCount） */
  tiers: number;
  /** 层距（度） */
  gapDeg: number;
  /** 3D = 每圈采样；4D = 机位数 */
  cameras: number;
  /** 灯光 ambient/key/rim */
  lighting: string;
  /** 质检合格率 0~1 */
  passRate: number;
  /** 最近一次采集帧数 */
  frames: number;
  /** 3D 采集方案分（4D 用 training_grade）；训练结果回填后用于校准评分 */
  planScore?: number;
}

export interface OcProfileRun {
  at: number;
  mode: '3dgs' | '4dgs';
  frames: number;
  passRate: number;
  /** 该次采集的帧网格（≤8 张 96px JPEG dataURL）在 IndexedDB 的 key */
  galleryKey?: string;
}

export interface OcProfile {
  v: 1;
  /** = modelKey 的稳定字符串（同一模型多次采集只更新这一条） */
  id: string;
  modelKey: string;
  name: string;
  kind: ModelKind;
  hint?: string;
  url?: string;
  createdAt: number;
  updatedAt: number;
  /** 最新海报（IndexedDB key）；无海报时用官方 thumbnailUrl 兜底 */
  posterKey?: string;
  thumbnailUrl?: string;
  /** 历次采集，最新在前，最多 12 条 */
  runs: OcProfileRun[];
  summary: OcProfileSummary;
  snapshot: OcProfileSnapshot;
  /**
   * ★ 优质标签（用户手动标星）：表示「这套素材标准、训练效果好」——
   *   以后给同类模型取景时优先参考这套参数/轨迹。标星档案在列表置顶排序。
   */
  starred?: boolean;
  /** 标星时间（同分按新旧排序用） */
  starredAt?: number;
  // ── 跨设备同步（服务端档案）──
  /** 服务端档案 uuid；本地新建、尚未同步时为空 */
  remoteId?: string;
  remoteVersion?: number;
  /** 服务端返回的最新海报/网格 dataURL（本地 IndexedDB 未命中时直接显示） */
  posterData?: string;
  galleryData?: string[];
}

export interface ProfileInput {
  modelKey: string;
  name: string;
  kind: ModelKind;
  hint?: string;
  url?: string;
  thumbnailUrl?: string;
  snapshot: OcProfileSnapshot;
  summary: OcProfileSummary;
  frames: number;
  passRate: number;
  /** 首帧压缩后的海报 dataURL */
  poster?: string;
  /** 帧网格缩略图 dataURL（最多 8 张） */
  gallery?: string[];
}

const KEY = 'oc.profiles.v1';
const DB_NAME = 'oc-profiles-v1';
const STORE = 'assets';
/** 单模型最多保留 12 次采集；普通档案上限 40（按最近更新淘汰，标星档案不计入淘汰） */
const MAX_RUNS = 12;
const MAX_PROFILES = 40;
/** 网格缩略图最多 8 张，避免 IndexedDB 被长录制撑爆 */
export const MAX_GALLERY = 8;

export function loadProfiles(): OcProfile[] {
  try {
    const raw = localStorage.getItem(userScopedKey(KEY));
    if (!raw) return [];
    const list = JSON.parse(raw) as OcProfile[];
    return Array.isArray(list)
      ? list.filter((p) => !!p && p.v === 1
        && typeof p.id === 'string' && typeof p.modelKey === 'string'
        && Array.isArray(p.runs) && !!p.snapshot && typeof p.snapshot === 'object')
      : [];
  } catch (e) { ocSoft('profiles', 'loadProfiles(JSON解析)', e); return []; }
}

/** 远程同步合并后整体落盘（仍走标星保护/普通 40 条上限） */
export function saveProfilesList(list: OcProfile[]): void {
  const { kept } = trimProfiles(list);
  persist(kept);
}

/** 更新同步元数据（remoteId/version/图片 dataURL），不改动参数快照 */
export function patchProfileRemote(id: string, patch: Partial<OcProfile>): void {
  const list = loadProfiles();
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) return;
  list[idx] = { ...list[idx], ...patch };
  persist(list);
}

/** ★ §60：返回是否写入成功——调用方据此决定是否回收旧图片（写失败时绝不能删图，否则引用仍在的图被删=数据丢失） */
function persist(list: OcProfile[]): boolean {
  try { localStorage.setItem(userScopedKey(KEY), JSON.stringify(list)); return true; }
  catch (e) { ocSoft('profiles', 'persist(localStorage)', e); return false; }
}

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

/** 写入一张海报 / 一组帧网格；key 由调用方给定 */
export async function putAsset(key: string, data: string | string[]): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ key, data });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  } catch (e) { ocSoft('profiles', 'putAsset(IndexedDB 海报/网格)', e); /* 图片缓存失败不影响档案文字信息 */ }
}

export async function getAssets(keys: string[]): Promise<Record<string, string | string[]>> {
  const out: Record<string, string | string[]> = {};
  try {
    const db = await openDb();
    for (const key of keys) {
      if (!key) continue;
      const rec = await new Promise<{ key: string; data: string | string[] } | undefined>((res, rej) => {
        const tx = db.transaction(STORE, 'readonly');
        const r = tx.objectStore(STORE).get(key);
        r.onsuccess = () => res(r.result as { key: string; data: string | string[] } | undefined);
        r.onerror = () => rej(r.error);
      });
      if (rec) out[key] = rec.data;
    }
    db.close();
  } catch (e) { ocSoft('profiles', 'getAssets(读海报/网格)', e); /* 读不到图就显示占位 */ }
  return out;
}

async function dropAssets(keys: string[]): Promise<void> {
  if (!keys.length) return;
  try {
    const db = await openDb();
    await new Promise<void>((res) => {
      const tx = db.transaction(STORE, 'readwrite');
      for (const k of keys) tx.objectStore(STORE).delete(k);
      tx.oncomplete = () => res();
      tx.onerror = () => res();
    });
    db.close();
  } catch (e) { ocSoft('profiles', 'dropAssets(清理旧图)', e); /* 无害 */ }
}

/**
 * 把一张 objectURL 缩略图压成 JPEG dataURL。
 * ★ 海报 640px（点击放大后仍清晰）/ 网格 224px，单张约 10~40KB，40 个模型也在几 MB 内。
 */
export function makeThumb(src: string, width = 640): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, width / Math.max(1, img.naturalWidth));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const cv = document.createElement('canvas');
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext('2d');
        if (!ctx) { reject(new Error('no 2d context')); return; }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL('image/jpeg', 0.82));
      } catch (e) { reject(e); }
    };
    img.onerror = () => reject(new Error('thumb decode failed'));
    img.src = src;
  });
}

/**
 * 淘汰规则（纯函数，便于单测）：标星档案永不因数量淘汰；
 * 普通档案最多 MAX_PROFILES 条，按 updatedAt 从旧到新淘汰。
 * 这样「优质参数」不会因为一段时间没重采就被静默删掉。
 */
export function trimProfiles(list: OcProfile[]): { kept: OcProfile[]; evicted: OcProfile[] } {
  const starred = list.filter((p) => p.starred);
  const normal = list.filter((p) => !p.starred).sort((a, b) => b.updatedAt - a.updatedAt);
  const kept = [...starred, ...normal.slice(0, MAX_PROFILES)].sort((a, b) => b.updatedAt - a.updatedAt);
  return { kept, evicted: normal.slice(MAX_PROFILES) };
}

/** 新录制快照覆盖旧快照时，保留已绑定的训练作品（作品是模型级信息，不属于某次采集） */
export function mergeSnapshotWork(prev: OcProfile | null, next: OcProfileSnapshot): OcProfileSnapshot {
  const snapshot = { ...next };
  if (prev?.snapshot?.work && !snapshot.work) snapshot.work = prev.snapshot.work;
  return snapshot;
}

/**
 * 录制完成后写档案：同 modelKey 只更新一条，保留 createdAt；
 * 采集记录最新在前，超出 MAX_RUNS 的旧记录连同图片一起清掉。
 */
export function upsertProfile(input: ProfileInput): OcProfile {
  const now = Date.now();
  const list = loadProfiles();
  const idx = list.findIndex((p) => p.id === input.modelKey);
  const prev = idx >= 0 ? list[idx] : null;
  const id = input.modelKey;
  const ns = ownerPrefix();
  const posterKey = input.poster ? `${ns}:poster:${id}:${now}` : prev?.posterKey;
  const galleryKey = input.gallery?.length ? `${ns}:gallery:${id}:${now}` : undefined;

  const run: OcProfileRun = {
    at: now,
    mode: input.summary.mode,
    frames: input.frames,
    passRate: input.passRate,
    galleryKey,
  };
  const runs = [run, ...(prev?.runs ?? [])].slice(0, MAX_RUNS);
  const dropped = (prev?.runs ?? []).slice(MAX_RUNS - 1)
    .map((r) => r.galleryKey).filter((k): k is string => !!k);
  if (prev?.posterKey && posterKey !== prev.posterKey) dropped.push(prev.posterKey);

  const profile: OcProfile = {
    v: 1,
    id,
    modelKey: input.modelKey,
    name: input.name || prev?.name || '',
    kind: input.kind,
    hint: input.hint ?? prev?.hint,
    url: input.url ?? prev?.url,
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
    posterKey,
    thumbnailUrl: input.thumbnailUrl ?? prev?.thumbnailUrl,
    runs,
    summary: input.summary,
    snapshot: mergeSnapshotWork(prev, input.snapshot),
    // ★ 标星是用户决策：重新采集（覆盖 summary/snapshot）绝不能弄丢「优质」标记
    starred: prev?.starred,
    starredAt: prev?.starredAt,
  };

  if (idx >= 0) list[idx] = profile;
  else list.unshift(profile);
  const { kept: trimmed, evicted: evictedProfiles } = trimProfiles(list);
  // 被淘汰档案的图片顺手回收
  const evicted = evictedProfiles.flatMap((p) => [
    ...(p.posterKey ? [p.posterKey] : []),
    ...p.runs.map((r) => r.galleryKey).filter((k): k is string => !!k),
  ]);
  const persisted = persist(trimmed);

  // 图片写入是异步旁路：失败只丢海报，不影响档案文字
  if (input.poster && posterKey) void putAsset(posterKey, input.poster);
  if (input.gallery?.length && galleryKey) void putAsset(galleryKey, input.gallery.slice(0, MAX_GALLERY));
  // ★ §60：只有档案成功落盘才回收旧图。localStorage 写入失败时旧 profile 仍引用旧 posterKey，
  //   此时删图会让旧档案海报永久丢失——宁可留孤儿图占空间，也不能删仍被引用的图。
  if (persisted && (dropped.length || evicted.length)) void dropAssets([...dropped, ...evicted]);
  return profile;
}

export function removeProfile(id: string): OcProfile[] {
  const list = loadProfiles();
  const target = list.find((p) => p.id === id);
  const rest = list.filter((p) => p.id !== id);
  persist(rest);
  if (target) {
    void dropAssets([
      ...(target.posterKey ? [target.posterKey] : []),
      ...target.runs.map((r) => r.galleryKey).filter((k): k is string => !!k),
    ]);
  }
  return rest;
}

/**
 * ★ 优质标签开关：素材标准 / 训练效果好的模型打星，列表置顶、详情挂徽标。
 * 纯本地决策，返回更新后的完整列表（与 removeProfile 同口径）。
 */
export function setProfileStarred(id: string, starred: boolean): OcProfile[] {
  const list = loadProfiles();
  const idx = list.findIndex((p) => p.id === id);
  if (idx >= 0) {
    list[idx] = { ...list[idx], starred, starredAt: starred ? Date.now() : undefined };
    persist(list);
  }
  return list;
}

/** 绑定/解绑训练作品：写入 snapshot.work，随档案快照同步到其他设备 */
export function setProfileWork(id: string, work: OcProfileWork | null): OcProfile[] {
  const list = loadProfiles();
  const idx = list.findIndex((p) => p.id === id);
  if (idx >= 0) {
    const snapshot = { ...(list[idx].snapshot || {}) };
    if (work) snapshot.work = work;
    else delete snapshot.work;
    list[idx] = { ...list[idx], snapshot, updatedAt: Date.now() };
    persist(list);
  }
  return list;
}

/** 写入/清理训练关联（模型完成后补 gauss/清晰度；不覆盖 work 平台绑定） */
export function setProfileTrain(id: string, train: OcProfileTrain | null): OcProfile[] {
  const list = loadProfiles();
  const idx = list.findIndex((p) => p.id === id);
  if (idx >= 0) {
    const snapshot = { ...(list[idx].snapshot || {}) };
    if (train) snapshot.train = train;
    else delete snapshot.train;
    list[idx] = { ...list[idx], snapshot, updatedAt: Date.now() };
    persist(list);
  }
  return list;
}

/** 列表排序口径：标星置顶（新标在前）→ 按最近更新 */
export function sortProfiles(list: OcProfile[]): OcProfile[] {
  return [...list].sort((a, b) => {
    if (!!a.starred !== !!b.starred) return a.starred ? -1 : 1;
    if (a.starred && b.starred) return (b.starredAt ?? 0) - (a.starredAt ?? 0);
    return b.updatedAt - a.updatedAt;
  });
}

/** 卡内最佳训练 PSNR（留出评测；无训练/无评测 → null）。顶栏达标徽标与高分排序的数据源 */
export function bestTrainPsnr(p: OcProfile): number | null {
  const psnr = p.snapshot?.train?.psnr;
  return typeof psnr === 'number' && isFinite(psnr) ? psnr : null;
}

/** 海报网格排序（2026-12-08 用户"最好的高分的优先体现"）：
 *  标星置顶 → 训练过的高分优先（PSNR 降序）→ 未训练按录制合格率 → 更新时间 */
export function sortProfilesByQuality(list: OcProfile[]): OcProfile[] {
  return [...list].sort((a, b) => {
    if (!!a.starred !== !!b.starred) return a.starred ? -1 : 1;
    if (a.starred && b.starred) return (b.starredAt ?? 0) - (a.starredAt ?? 0);
    const pa = bestTrainPsnr(a);
    const pb = bestTrainPsnr(b);
    if (pa !== null && pb !== null) return pb - pa;
    if (pa !== null) return -1;
    if (pb !== null) return 1;
    if ((b.summary.passRate || 0) !== (a.summary.passRate || 0)) {
      return (b.summary.passRate || 0) - (a.summary.passRate || 0);
    }
    return b.updatedAt - a.updatedAt;
  });
}

/** 详情只读核对：物理层高（米）= 阵列半径 × (sin 上层俯仰 − sin 下层俯仰) */export function physicalTierHeight(snapshot: OcProfileSnapshot, gapDeg: number): number | null {
  const r = snapshot.rigRadiusM;
  if (!r || !isFinite(r) || r <= 0 || !isFinite(gapDeg) || gapDeg <= 0) return null;
  return r * Math.sin((gapDeg * Math.PI) / 180);
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
