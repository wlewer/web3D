/**
 * 上传向导「待传/待发布」草稿持久化
 *
 * 场景：向导走到第 2/3 步关掉弹框、或浏览器刷新/断电 —— 已上传但还没发布完的模型不能丢。
 * 只持久化"已有服务端 id"的项（文件对象无法序列化）；未上传的文件在关闭时本来就没入库，不在此列。
 */
import type { PoseDeg } from '../api/modelTransform';

export interface WizardDraft {
  id: string;
  name: string;
  description: string;
  category: string;
  transform: PoseDeg | null;
  posterSaved: boolean;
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
