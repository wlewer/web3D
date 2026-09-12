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

/** 模型引用（清单内 URL 已是绝对地址，历史数据兜底再解析一次） */
export interface ManifestModel {
  modelId: string | null;
  name: string | null;
  url: string | null;
  format: string | null;
  streaming: boolean;
  thumbnail?: string | null;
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

/** 拉取公开清单。404 = 未发布或不存在（草稿永不可匿名读）。 */
export async function fetchPublicManifest(sceneId: string): Promise<SceneManifest> {
  const resp = await fetch(buildApiUrl(`/api/v1/scenes/public/${encodeURIComponent(sceneId)}/manifest`));
  if (resp.status === 404) {
    throw new Error('场景未发布或不存在');
  }
  if (!resp.ok) {
    throw new Error(`清单加载失败（HTTP ${resp.status}）`);
  }
  // 实测响应为包装结构：{success, sceneId, name, status, publishedAt, version, data: <SceneManifest>}
  // 兼容裸 manifest（直接含 products）的形态，防止后端响应包装层变化时前台崩掉。
  const payload = (await resp.json()) as Record<string, unknown>;
  const candidate = ((payload as any)?.data && Array.isArray((payload as any).data?.products)
    ? (payload as any).data
    : payload) as SceneManifest;
  if (!candidate || !Array.isArray(candidate.products)) {
    throw new Error('清单格式异常');
  }
  return candidate;
}

/** 从当前 URL 取场景 id（/showroom?scene=<id>） */
export function sceneIdFromUrl(): string | null {
  const q = new URLSearchParams(window.location.search);
  return q.get('scene') || null;
}
