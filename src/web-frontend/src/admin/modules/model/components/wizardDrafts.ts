/**
 * 上传向导「待传/待发布」草稿持久化
 *
 * 场景：向导走到第 2/3 步关掉弹框、或浏览器刷新/断电 —— 已上传但还没发布完的模型不能丢。
 * 只持久化"已有服务端 id"的项（文件对象无法序列化）；未上传的文件在关闭时本来就没入库，不在此列。
 */
import { axiosInstance } from '@/admin/core/providers';
import type { PoseDeg } from '../api/modelTransform';

export interface WizardDraft {
  id: string;
  name: string;
  description: string;
  category: string;
  transform: PoseDeg | null;
  posterSaved: boolean;
  /** 服务端海报 URL（thumbnail_url）；本地抓拍的 dataURL 只在本次会话有效 */
  posterUrl?: string;
  streamUrl?: string;
  modelUrl?: string;
  savedAt: number;
}

const STORAGE_KEY = 'web3d:upload-wizard-drafts:v1';
const EVT = 'wizard-drafts:changed';

export function loadDrafts(): WizardDraft[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((d) => d && typeof d.id === 'string');
  } catch {
    return [];
  }
}

export function saveDrafts(list: WizardDraft[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    window.dispatchEvent(new Event(EVT));
  } catch {
    // 配额满/隐私模式：静默失败（不影响主流程）
  }
}

export function removeDrafts(ids: string[]): void {
  const drop = new Set(ids);
  saveDrafts(loadDrafts().filter((d) => !drop.has(d.id)));
}

export function clearDrafts(): void {
  saveDrafts([]);
}

/** 监听草稿变化（同页自定义事件 + 跨标签页 storage）——返回取消订阅函数 */
export function subscribeDrafts(cb: () => void): () => void {
  const onStorage = (e: StorageEvent): void => { if (e.key === STORAGE_KEY) cb(); };
  window.addEventListener(EVT, cb);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVT, cb);
    window.removeEventListener('storage', onStorage);
  };
}

/** 服务端"待完善"模型 → 草稿（跨设备/清缓存可恢复）
 *  合并策略：以服务端为准（已发布/已删的本地项自动淘汰），本地未保存的编辑优先保留
 */
export async function syncServerDrafts(): Promise<WizardDraft[]> {
  const res = await axiosInstance.get<{ data: Array<Record<string, unknown>> }>('/models/drafts');
  const rows = res.data?.data || [];
  const local = loadDrafts();
  const localMap = new Map(local.map((d) => [d.id, d]));

  const toDeg = (rad: number): number => {
    const deg = Math.round((rad * 180) / Math.PI * 10000) / 10000;
    return deg;
  };
  const mapped: WizardDraft[] = rows.map((r) => {
    const id = String(r.id);
    const meta = (r.metadataJson || {}) as { renderConfig?: { modelTransform?: { rotation?: number[]; position?: number[]; scale?: unknown } } };
    const mt = meta.renderConfig?.modelTransform;
    const base = localMap.get(id);
    const serverDraft: WizardDraft = {
      id,
      name: String(r.name || ''),
      description: String(r.description || ''),
      category: String(r.category || 'other'),
      transform: mt?.rotation ? {
        rotation: [toDeg(Number(mt.rotation[0] || 0)), toDeg(Number(mt.rotation[1] || 0)), toDeg(Number(mt.rotation[2] || 0))],
        position: (mt.position || [0, 0, 0]) as [number, number, number],
        scale: typeof mt.scale === 'number' ? mt.scale : 1,
      } : null,
      posterSaved: !!r.thumbnailUrl,
      posterUrl: (r.thumbnailUrl as string) || undefined,
      streamUrl: (r.streamUrl as string) || undefined,
      modelUrl: (r.modelUrl as string) || undefined,
      savedAt: Date.now(),
    };
    if (!base) return serverDraft;
    return {
      ...serverDraft,
      // 本地可能有尚未 PUT 的编辑，优先保留
      name: base.name || serverDraft.name,
      description: base.description || serverDraft.description,
      category: base.category || serverDraft.category,
      transform: base.transform ?? serverDraft.transform,
      posterSaved: base.posterSaved || serverDraft.posterSaved,
    };
  });

  saveDrafts(mapped);
  return mapped;
}
