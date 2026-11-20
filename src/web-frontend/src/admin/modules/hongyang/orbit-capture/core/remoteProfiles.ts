// 录制档案跨设备同步（/api/v1/orbit-capture/profiles）
// 本地 localStorage 仍是离线缓存；登录后与服务端按 created_by 隔离的档案合并。
import { axiosInstance } from '@/admin/core/providers';
import { ocSoft } from './diagnostics';
import {
  getAssets, loadProfiles, patchProfileRemote, saveProfilesList, type OcProfile,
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

const silent = { silent: true } as const;

function remoteToLocal(r: RemoteProfile): OcProfile {
  const updatedAt = Date.parse(r.updatedAt || '') || Date.now();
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
    createdAt: Date.parse(r.createdAt || '') || updatedAt,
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
    const res = await axiosInstance.get<RemoteProfile[]>('/orbit-capture/profiles', silent);
    const remote = Array.isArray(res.data) ? res.data.map(remoteToLocal) : [];
    const local = loadProfiles();
    const byId = new Map(local.map((p) => [p.id, p]));
    for (const r of remote) {
      const cur = byId.get(r.id);
      if (!cur || r.updatedAt >= cur.updatedAt) byId.set(r.id, r);
      else byId.set(r.id, { ...cur, remoteId: r.remoteId, remoteVersion: r.remoteVersion, posterData: cur.posterData || r.posterData, galleryData: cur.galleryData || r.galleryData });
    }
    const merged = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    saveProfilesList(merged);

    // 首次接入服务端：把本地已有档案迁上去（含海报/最新网格），实现旧数据跨设备
    for (const p of merged.filter((x) => !x.remoteId)) {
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

export async function deleteRemoteProfile(p: OcProfile): Promise<void> {
  if (!p.remoteId) return;
  try {
    await axiosInstance.delete(`/orbit-capture/profiles/${p.remoteId}`, silent);
  } catch (e) {
    ocSoft('profiles', 'deleteRemoteProfile', e);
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
