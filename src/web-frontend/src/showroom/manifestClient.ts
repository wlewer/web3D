/**
 * 前台展厅 —— 公开清单数据访问层（E3 纯消费端）
 *
 * 数据源：GET /api/v1/scenes/public/{scene_id}/manifest（匿名可读，仅 published）
 * 结构真源：backend/app/services/scene_manifest.py（build_manifest / build_product）
 *
 * 纪律：
 *   - 本文件是 manifest v3 的**前端只读镜像**，禁止在此发明后端没有的字段。
 *   - 匿名端点用原生 fetch（不走 admin axiosInstance，避免无谓的鉴权头与 401 拦截器）。
 *
 * @date 2026-09-12
 */
import { buildApiUrl } from '@/utils/apiConfig';
import type { ModelTransformParams } from '@/types/render-config';

/** 清单等待上限：超过则中止并提示重试，避免慢网下永久卡在 loading */
const MANIFEST_TIMEOUT_MS = 15000;

/** 模型引用（清单内 URL 已是绝对地址，历史数据兜底再解析一次） */
export interface ManifestModel {
  modelId: string | null;
  name: string | null;
  url: string | null;
  format: string | null;
  streaming: boolean;
  thumbnail?: string | null;
  /**
   * 资产级渲染校正（倒立/侧躺修正）。
   * 类型复用编排器同一真源 `@/types/render-config`，禁止在展厅侧另立形状。
   */
  modelTransform?: ModelTransformParams | null;
}

/** 摆放变换（米 / 欧拉角 XYZ·度 / 统一缩放；rotationY 旧键仅在归一前可能出现） */
export interface ManifestTransform {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: number;
}

/** 子标注（worldAnchor 为服务端派生便捷值） */
export interface ManifestNote {
  id: string;
  title: string;
  anchor: [number, number, number];
  worldAnchor: [number, number, number];
}

/** 编号热点 */
export interface ManifestHotspot {
  seq: number;
  anchor: [number, number, number];
  worldAnchor: [number, number, number];
  offsetAlong: number;
}

/** 商品实例的运营信息（编排器 SceneInfo 的快照，字段可缺省） */
export interface ManifestInfo {
  category?: string;
  tagline?: string;
  price?: string;
  specs?: Array<[string, string]>;
  summary?: string;
}

/** 尺度校准依据（实高反推） */
export interface ManifestFit {
  realHeightMm?: number;
  modelHeightM?: number;
  modelBottomM?: number;
  autoScaled?: boolean;
}

/** 商品条目（productKey = 编排器 instanceId，前台选中态唯一键） */
export interface ManifestProduct {
  productKey: string;
  seq: number;
  alias: string;
  model: ManifestModel;
  transform: ManifestTransform;
  fit: ManifestFit;
  info: ManifestInfo;
  notes: ManifestNote[];
  hotspot: ManifestHotspot | null;
  /** ★ 拍照海报（优先于 model.thumbnail 用于左栏卡片） */
  posterImage?: string | null;
  /** ★ 拍摄时的镜头坐标（点击左栏卡片 → 相机 flyTo 到此位置） */
  shotCamera?: {
    position: [number, number, number];
    target: [number, number, number];
    zoom?: number;
  } | null;
}

/** 空间底模（场景级） */
export interface ManifestRoom {
  model: ManifestModel;
  transform: ManifestTransform;
  defaultCamera: {
    id: string;
    label: string;
    position: [number, number, number];
    target: [number, number, number];
    zoom?: number;
  } | null;
  /** 空间介绍（前台右栏空态展示） */
  description?: string;
}

/** SceneManifest v3 顶层结构 */
export interface SceneManifest {
  manifestVersion: number;
  sceneId: string;
  name: string;
  generatedAt: string | null;
  coordinateSystem: Record<string, string>;
  room: ManifestRoom | null;
  products: ManifestProduct[];
  stats: { productCount: number; hotspotCount: number; noteCount: number };
  cruise: { enabled: boolean; intervalMs: number };
}

/**
 * 拉取公开清单。404 = 未发布或不存在（草稿永不可匿名读）。
 *
 * ★ 中断纪律（项目 P0）：外部 signal（组件卸载/切场景）与本函数自带的**超时**任一触发即中止请求，
 *   避免「组件已卸载请求还在跑」与慢网下永久挂起（loading 永远为 true）。
 *   中止/超时抛 AbortError / TimeoutError，调用方据此静默或提示重试。
 */
export async function fetchPublicManifest(sceneId: string, signal?: AbortSignal): Promise<SceneManifest> {
  const ctrl = new AbortController();
  const forward = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', forward, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(new DOMException('清单加载超时', 'TimeoutError')), MANIFEST_TIMEOUT_MS);

  try {
    const resp = await fetch(buildApiUrl(`/api/v1/scenes/public/${encodeURIComponent(sceneId)}/manifest`), {
      signal: ctrl.signal,
    });
    if (resp.status === 404) {
      throw new Error('场景未发布或不存在');
    }
    if (!resp.ok) {
      throw new Error(`清单加载失败（HTTP ${resp.status}）`);
    }
    // 实测响应为包装结构：{success, sceneId, name, status, publishedAt, version, data: <SceneManifest>}
    // 兼容裸 manifest（直接含 products）的形态，防止后端响应包装层变化时前台崩掉。
    const payload = (await resp.json()) as Record<string, unknown>;
    const wrapped = payload.data as SceneManifest | undefined;
    const candidate = (wrapped && Array.isArray(wrapped.products) ? wrapped : payload) as SceneManifest;
    if (!candidate || !Array.isArray(candidate.products)) {
      throw new Error('清单格式异常');
    }
    return candidate;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

/** 从当前 URL 取场景 id（/showroom?scene=<id>） */
export function sceneIdFromUrl(): string | null {
  const q = new URLSearchParams(window.location.search);
  return q.get('scene') || null;
}
