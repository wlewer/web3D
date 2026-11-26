// 录制档案跨设备同步（/api/v1/orbit-capture/profiles）
// 本地 localStorage 仍是离线缓存；登录后与服务端按 created_by 隔离的档案合并。
import { axiosInstance } from '@/admin/core/providers';
import { ocSoft } from './diagnostics';
import {
  getAssets, loadProfiles, patchProfileRemote, saveProfilesList, type OcProfile, type OcProfileTrain,
} from './profiles';

export interface RemoteProfile {
  id: string;
  modelKey: string;
  modelName?: string;
  kind?: string;
  hint?: string;
  url?: string;
  snapshot?: Record<string, unknown>;
  snapshotV?: number;
  summary?: Record<string, unknown>;
  runs?: Array<Record<string, unknown>>;
  frames?: number;
  passRate?: number;
  posterData?: string;
  galleryData?: string[];
  starred?: boolean;
  version?: number;
  updatedAt?: string;
  createdAt?: string;
}

export interface RemoteTombstone {
  modelKey: string;
  deletedAt?: string;
}

const silent = { silent: true } as const;

async function fetchTombstones(): Promise<RemoteTombstone[]> {
  try {
    const res = await axiosInstance.get<RemoteTombstone[]>('/orbit-capture/profiles/tombstones', silent);
    return Array.isArray(res.data) ? res.data : [];
  } catch {
    return [];
  }
}

/** 服务端时间可能缺少时区（旧行/SQLite）：按 UTC 解析，避免与本地时间比较整体偏移 */
function parseServerTime(s?: string): number {
  if (!s) return 0;
  const hasTz = /[zZ]$|[+-]\d{2}:\d{2}$/.test(s);
  return Date.parse(hasTz ? s : `${s}Z`) || 0;
}

function remoteToLocal(r: RemoteProfile): OcProfile {
  const updatedAt = parseServerTime(r.updatedAt) || Date.now();
  const raw = (r.summary || {}) as Record<string, unknown>;
  const n = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const summary = {
    mode: raw.mode === '4dgs' ? '4dgs' : '3dgs',
    trajMode: typeof raw.trajMode === 'string' ? raw.trajMode : '',
    tiers: n(raw.tiers),
    gapDeg: n(raw.gapDeg),
    cameras: n(raw.cameras),
    lighting: typeof raw.lighting === 'string' ? raw.lighting : '1.0/1.0',
    passRate: n(raw.passRate),
    frames: n(raw.frames),
  } as OcProfile['summary'];
  return {
    v: 1,
    id: r.modelKey,
    modelKey: r.modelKey,
    name: r.modelName || r.modelKey,
    kind: (r.kind === 'gaussian' ? 'gaussian' : 'mesh'),
    hint: r.hint,
    url: r.url,
    createdAt: parseServerTime(r.createdAt) || updatedAt,
    updatedAt,
    runs: (Array.isArray(r.runs) ? r.runs : []).map((x) => ({
      at: Number((x as { at?: number }).at) || updatedAt,
      mode: ((x as { mode?: string }).mode === '4dgs' ? '4dgs' : '3dgs'),
      frames: Number((x as { frames?: number }).frames) || 0,
      passRate: Number((x as { passRate?: number; pass_rate?: number }).passRate ?? (x as { pass_rate?: number }).pass_rate) || 0,
    })),
    summary,
    snapshot: (r.snapshot && typeof r.snapshot === 'object' ? r.snapshot : {}) as unknown as OcProfile['snapshot'],
    starred: !!r.starred,
    remoteId: r.id,
    remoteVersion: r.version,
    posterData: r.posterData,
    galleryData: r.galleryData,
  } as OcProfile;
}

function localPayload(p: OcProfile, poster?: string, gallery?: string[]) {
  return {
    model_key: p.modelKey,
    model_name: p.name,
    kind: p.kind,
    hint: p.hint,
    url: p.url,
    snapshot: p.snapshot,
    snapshot_v: 1,
    summary: p.summary,
    runs: p.runs.map((r) => ({ at: r.at, mode: r.mode, frames: r.frames, pass_rate: r.passRate })),
    frames: p.summary?.frames ?? 0,
    pass_rate: p.summary?.passRate ?? 0,
    poster_data: poster ?? p.posterData,
    gallery_data: gallery ?? p.galleryData,
    starred: !!p.starred,
    version: p.remoteVersion,
  };
}

/** 拉取服务端档案并合并本地缓存；网络失败返回 null（继续用本地） */
export async function syncRemoteProfiles(): Promise<OcProfile[] | null> {
  try {
    const [profilesRes, tombstones] = await Promise.all([
      axiosInstance.get<RemoteProfile[]>('/orbit-capture/profiles', silent),
      fetchTombstones(),
    ]);
    const remote = Array.isArray(profilesRes.data) ? profilesRes.data.map(remoteToLocal) : [];
    const tomb = new Map(tombstones.map((t) => [t.modelKey, parseServerTime(t.deletedAt)]));
    const localById = new Map(loadProfiles().map((p) => [p.id, p]));
    const out = new Map<string, OcProfile>();
    const toPush: OcProfile[] = [];

    for (const r of remote) {
      const cur = localById.get(r.id);
      const remoteTrain = (r.snapshot as { train?: OcProfileTrain } | undefined)?.train;
      const localTrain = cur?.snapshot?.train;
      if (cur && cur.updatedAt > r.updatedAt) {
        // 本地比服务端新（离线改过/刚录完）→ 保留本地并回写，避免被旧值覆盖；
        // 但服务端新补的「训练关联」不能被旧本地快照抹掉（它描述的是已有训练产物）。
        // 只有本地还没有 train 时才吸收远端旧关联；本地已有（刚手动关联）必须保留本地。
        const keep = remoteTrain && !localTrain
          ? { ...cur, snapshot: { ...(cur.snapshot || {}), train: remoteTrain } }
          : cur;
        out.set(r.id, { ...keep, remoteId: r.remoteId, remoteVersion: r.remoteVersion });
        toPush.push({ ...keep, remoteId: r.remoteId, remoteVersion: r.remoteVersion });
      } else if (!remoteTrain && localTrain) {
        // 服务端更新但没带 train（例如另一台设备只改了取景参数）→ 保留本地训练关联并回写
        const merged = { ...r, snapshot: { ...(r.snapshot || {}), train: localTrain } };
        out.set(r.id, merged);
        toPush.push(merged);
      } else {
        out.set(r.id, r);
      }
      localById.delete(r.id);
    }

    for (const p of localById.values()) {
      const deletedAt = tomb.get(p.id) || 0;
      if (deletedAt && p.updatedAt <= deletedAt) {
        // 其他设备已删除且本地没有更新的修改 → 删除本地副本，避免“删了又回来”
        continue;
      }
      out.set(p.id, p);
      if (!p.remoteId || deletedAt) toPush.push(p); // 本地新档案 / 删除后本地又更新 → 上传复活
    }

    const merged = [...out.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    saveProfilesList(merged);

    for (const p of toPush) {
      const keys = [
        ...(p.posterKey ? [p.posterKey] : []),
        ...(p.runs[0]?.galleryKey ? [p.runs[0].galleryKey] : []),
      ];
      const assets = keys.length ? await getAssets(keys) : {};
      const poster = typeof assets[p.posterKey || ''] === 'string' ? assets[p.posterKey || ''] as string : p.posterData;
      const g = p.runs[0]?.galleryKey ? assets[p.runs[0].galleryKey] : undefined;
      const gallery = Array.isArray(g) ? g : p.galleryData;
      await pushRemoteProfile(p, poster, gallery);
    }
    return merged;
  } catch (e) {
    ocSoft('profiles', 'syncRemoteProfiles', e);
    return null;
  }
}

/** 把一条本地档案推到服务端；409 时拉最新版本重试一次（本地内容优先） */
export async function pushRemoteProfile(p: OcProfile, poster?: string, gallery?: string[]): Promise<void> {
  try {
    let payload = localPayload(p, poster, gallery);
    let res;
    try {
      res = await axiosInstance.put<RemoteProfile>('/orbit-capture/profiles', payload, silent);
    } catch (e: unknown) {
      const status = (e as { response?: { status?: number } }).response?.status;
      if (status !== 409) throw e;
      const list = await axiosInstance.get<RemoteProfile[]>('/orbit-capture/profiles', silent).then((r) => r.data);
      const latest = Array.isArray(list) ? list.find((x) => x.modelKey === p.modelKey) : undefined;
      payload = { ...payload, version: latest?.version };
      res = await axiosInstance.put<RemoteProfile>('/orbit-capture/profiles', payload, silent);
    }
    const saved = res.data;
    patchProfileRemote(p.id, {
      remoteId: saved.id,
      remoteVersion: saved.version,
      posterData: saved.posterData ?? p.posterData,
      galleryData: saved.galleryData ?? p.galleryData,
    });
  } catch (e) {
    ocSoft('profiles', 'pushRemoteProfile', e); // 离线/接口失败不阻塞录制
  }
}

/** 返回是否可安全删除本地副本：远端删除失败时保留本地，避免“本地没了、服务端还在” */
export async function deleteRemoteProfile(p: OcProfile): Promise<boolean> {
  if (!p.remoteId) return true; // 从未同步，本地删除即可
  try {
    await axiosInstance.delete(`/orbit-capture/profiles/${p.remoteId}`, silent);
    return true;
  } catch (e) {
    const status = (e as { response?: { status?: number } }).response?.status;
    if (status === 404) return true; // 其他设备已删
    ocSoft('profiles', 'deleteRemoteProfile', e);
    return false;
  }
}

export async function starRemoteProfile(p: OcProfile, starred: boolean): Promise<void> {
  if (!p.remoteId) {
    await pushRemoteProfile({ ...p, starred });
    return;
  }
  try {
    const res = await axiosInstance.post<RemoteProfile>(`/orbit-capture/profiles/${p.remoteId}/star`, { starred }, silent);
    patchProfileRemote(p.id, { remoteVersion: res.data?.version });
  } catch (e) {
    ocSoft('profiles', 'starRemoteProfile', e);
  }
}
