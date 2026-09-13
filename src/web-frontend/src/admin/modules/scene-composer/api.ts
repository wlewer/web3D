/**
 * 场景编排器 —— 数据访问层
 *
 * 1) 模型库：复用 `modelApi.getList`（axios 已转 camelCase）
 * 2) 场景读写：**E1 已落地**，直连后端 `scenes` API（2026-09-11）
 *      GET    /api/v1/scenes                 列表
 *      POST   /api/v1/scenes                 新建
 *      GET    /api/v1/scenes/{id}            取文档
 *      PUT    /api/v1/scenes/{id}            整集保存（乐观锁，409 冲突）
 *      DELETE /api/v1/scenes/{id}            软删
 *      POST   /api/v1/scenes/{id}/publish    发布（体检不过 400）
 *      GET    /api/v1/scenes/{id}/manifest   实时清单（编辑器预览）
 *
 * ★ 离线兜底（不可省）：网络层失败（无 response）时把整份文档写 localStorage 并
 *   回报 `offline: true`——编排成果是运营的劳动量，**绝不能因为后端掉线就丢**。
 *   注意区分：409/400 等业务错误**不降级**（否则用户会误以为存上了）。
 *
 * @date 2026-09-11
 */
import { axiosInstance } from '@/admin/core/providers';
import { modelApi } from '../model/api';
import { getEngineBase } from '@/utils/apiConfig';
import { isRenderableFormat, isSplatFormat } from './format';
import type { ModelRef, SceneDocument } from './types';

/** 本地暂存 key（与离线兜底共用） */
const LOCAL_KEY = 'web3d:scene-composer:v1';

/** 把模型库的相对资源路径解析为可加载的绝对地址 */
export function resolveModelUrl(url: string): string {
  if (!url) return '';
  if (/^(https?:)?\/\//.test(url) || url.startsWith('data:') || url.startsWith('blob:')) return url;
  const base = getEngineBase();
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

/** 模型库记录 → 编排器用的引用（含 URL 解析） */
function toModelRef(raw: any): ModelRef {
  const streaming = !!raw.streamUrl || raw.format === 'streaming';
  // 资产级渲染校正（倒立/侧躺修正等）：模型库 metadata_json.renderConfig.modelTransform 单一真源
  // （axios 拦截器双写保留原 snake key，与 GalleryPage 读取方式一致）
  const rc = raw.metadata_json?.renderConfig ?? raw.metadataJson?.renderConfig;
  return {
    modelId: String(raw.id),
    name: raw.displayName || raw.name || '未命名模型',
    url: resolveModelUrl(raw.modelUrl || raw.modelUrlFallback || ''),
    format: raw.format || 'unknown',
    streaming,
    thumbnail: raw.thumbnailUrl ? resolveModelUrl(raw.thumbnailUrl) : undefined,
    modelTransform: rc?.modelTransform ?? undefined,
  };
}

/**
 * 拉取可用于编排的模型清单。
 * @param options.onlySplat true=只要高斯族（作为空间底模 / 乘场高斯实例）
 *   注：商品实例现已支持**全格式**（高斯族 + 网格族），所以「添加商品」不再限制 onlySplat。
 */
export async function fetchModels(options?: {
  pageSize?: number;
  onlySplat?: boolean;
}): Promise<ModelRef[]> {
  const pageSize = options?.pageSize ?? 200;
  const resp = await modelApi.getList({ page: 1, pageSize });
  const list: any[] = (resp as any)?.data?.data ?? (resp as any)?.data?.items ?? [];
  return list
    .filter((m) => isRenderableFormat(String(m.format)) && m.status !== 'rejected')
    .filter((m) => (options?.onlySplat ? isSplatFormat(String(m.format)) : true))
    .map(toModelRef)
    .filter((m) => !!m.url);
}

/* ==========================================================================
 * 场景读写（后端 scenes API）
 * ========================================================================== */

/** 列表摘要（与后端 SceneSummary 对齐） */
export interface SceneSummary {
  id: string;
  name: string;
  slug?: string | null;
  status: string;
  version: number;
  coverUrl?: string | null;
  roomModelId?: string | null;
  instanceCount: number;
  hotspotCount: number;
  updatedAt?: string | null;
  createdAt?: string | null;
}

export interface SaveResult {
  ok: boolean;
  /** 服务端递增后的 version，前端用它做下一次 CAS 基线 */
  version?: number;
  /** true = 乐观锁冲突（409），此时**不要**覆盖本地内容，提示用户重载 */
  conflict?: boolean;
  /** true = 网络不可达，已降级写入浏览器本地（内容未丢） */
  offline?: boolean;
  message?: string;
}

export interface PublishResult {
  ok: boolean;
  message: string;
  hotspotCount?: number;
  /** 阻断级问题清单（服务端体检返回） */
  problems?: string[];
}

/** 无 response = 网络层失败（后端没起 / 断网），与业务错误（4xx/5xx）区分开 */
function isNetworkError(err: any): boolean {
  return !err?.response;
}

/** 业务错误信息提取（FastAPI detail 可能是字符串或数组） */
function detailOf(err: any, fallback: string): string {
  const d = err?.response?.data?.detail;
  if (typeof d === 'string') return d;
  if (Array.isArray(d)) return d.map((x: any) => x?.msg || JSON.stringify(x)).join('；');
  return fallback;
}

/** 离线兜底读写 */
export function saveLocalDoc(doc: SceneDocument): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(doc));
  } catch (e) {
    console.warn('[scene-composer] 本地暂存失败（可能超出配额）', e);
  }
}

export function loadLocalDoc(): SceneDocument | null {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SceneDocument;
    return parsed && Array.isArray(parsed.instances) ? parsed : null;
  } catch {
    return null;
  }
}

export const sceneApi = {
  /** 场景列表（按最近更新排序） */
  async listScenes(): Promise<SceneSummary[]> {
    const resp = await axiosInstance.get('/scenes');
    return ((resp.data?.data ?? []) as SceneSummary[]).filter((s) => !!s?.id);
  },

  /** 新建场景（id 由服务端生成，前端不可自造） */
  async createScene(name = '未命名展厅'): Promise<SceneDocument | null> {
    const resp = await axiosInstance.post('/scenes', { name });
    return (resp.data?.data ?? null) as SceneDocument | null;
  },

  /** 取场景文档 */
  async fetchScene(id: string): Promise<SceneDocument | null> {
    const resp = await axiosInstance.get(`/scenes/${id}`);
    return (resp.data?.data ?? null) as SceneDocument | null;
  },

  /** 整集保存（乐观锁）。冲突不降级；网络失败降级到本地暂存。 */
  async saveScene(doc: SceneDocument, version?: number): Promise<SaveResult> {
    const body = {
      name: doc.name,
      status: doc.status,
      version, // 缺省 = 强制覆盖
      room: doc.room,
      instances: doc.instances,
      cruise: doc.cruise,
    };
    try {
      const resp = await axiosInstance.put(`/scenes/${doc.id}`, body);
      const payload = resp.data ?? {};
      return {
        ok: true,
        version: payload.version ?? payload.data?.version,
      };
    } catch (err: any) {
      if (err?.response?.status === 409) {
        return {
          ok: false,
          conflict: true,
          message: detailOf(err, '场景已被他人更新，请重新载入后再编辑'),
        };
      }
      if (isNetworkError(err)) {
        saveLocalDoc(doc);
        return {
          ok: true,
          offline: true,
          message: '后端不可达，已暂存到浏览器本地（恢复连接后请再编辑一次以同步）',
        };
      }
      return { ok: false, message: detailOf(err, `保存失败（HTTP ${err?.response?.status}）`) };
    }
  },

  /** 软删场景 */
  async deleteScene(id: string): Promise<boolean> {
    await axiosInstance.delete(`/scenes/${id}`);
    return true;
  },

  /** 发布（服务端体检不过 → ok:false + problems） */
  async publishScene(id: string): Promise<PublishResult> {
    try {
      const resp = await axiosInstance.post(`/scenes/${id}/publish`);
      return {
        ok: true,
        message: resp.data?.message || '已发布',
        hotspotCount: resp.data?.hotspotCount,
      };
    } catch (err: any) {
      // ★ 严格区分「体检不过(400)」与「网络/服务端故障」：后者不是体检问题，
      //   否则 500/断网会被误导性展示成"场景配置有问题"，让运营白改配置。
      const status = err?.response?.status;
      const detail = detailOf(err, '发布失败');
      if (status === 400) {
        const problems = detail.split('；').filter(Boolean);
        return { ok: false, message: problems[0] || '发布未通过体检', problems };
      }
      if (!err?.response) {
        return { ok: false, message: '网络不可达，发布失败：请检查后端连接后重试' };
      }
      return { ok: false, message: `发布失败（HTTP ${status}）：${detail}` };
    }
  },

  /** 实时清单（编辑器预览，含未发布草稿） */
  async fetchLiveManifest(id: string): Promise<Record<string, unknown> | null> {
    const resp = await axiosInstance.get(`/scenes/${id}/manifest`);
    return (resp.data ?? null) as Record<string, unknown> | null;
  },
};

export type SceneApi = typeof sceneApi;
