// 用户级录制会话/锁跨设备同步（/api/v1/orbit-capture/state）
// 服务端按登录用户隔离；本地 localStorage 仍作为离线缓存。
import { axiosInstance } from '@/admin/core/providers';
import { ocSoft } from './diagnostics';

export interface RemoteState {
  session: Record<string, unknown>;
  locks: Record<string, unknown>;
  clientSavedAt: number;
  version: number;
}

const silent = { silent: true } as const;
let remoteVersion = 0;

export async function fetchRemoteState(): Promise<RemoteState | null> {
  try {
    const res = await axiosInstance.get<{
      session?: Record<string, unknown>;
      locks?: Record<string, unknown>;
      clientSavedAt?: number;
      version?: number;
    }>('/orbit-capture/state', silent);
    const d = res.data || {};
    remoteVersion = Number(d.version) || 0;
    return {
      session: d.session || {},
      locks: d.locks || {},
      clientSavedAt: Number(d.clientSavedAt) || 0,
      version: remoteVersion,
    };
  } catch (e) {
    ocSoft('session', 'fetchRemoteState', e);
    return null;
  }
}

/** 保存用户状态；409 时取服务端最新版本重试一次（本地刚编辑的内容优先） */
export async function pushRemoteState(
  session: Record<string, unknown>,
  locks: Record<string, unknown>,
): Promise<void> {
  const payload = { session, locks, client_saved_at: Date.now() };
  try {
    let res;
    try {
      res = await axiosInstance.put('/orbit-capture/state', { ...payload, version: remoteVersion || undefined }, silent);
    } catch (e: unknown) {
      if ((e as { response?: { status?: number } }).response?.status !== 409) throw e;
      const latest = await fetchRemoteState();
      res = await axiosInstance.put('/orbit-capture/state', { ...payload, version: latest?.version || undefined }, silent);
    }
    remoteVersion = Number((res.data as { version?: number })?.version) || remoteVersion;
  } catch (e) {
    ocSoft('session', 'pushRemoteState', e); // 离线不阻塞录制
  }
}
