/**
 * 运行时读取模型空间标定（真实高度 / 朝向 / 遮挡代理）。
 *
 * ★ 为什么运行时必须读而不是写死：触发半径按米配、展签按米 sizing，
 *   而 3DGS 只有渲染单位。写死一个数字意味着"换模型就整体错位"，
 *   而且不会报错——只会安静地让面板尺寸和触发圈都不对。
 *   标定在后台「模型列表 → 标定」维护，这里取回来，是"后台配置 → 端上效果"的最后一环。
 */
import { buildApiUrl } from '../../../../utils/apiConfig';

export interface SpatialProfile {
  realHeightMeters: number | null;
  rotation: number[] | null;
  occluders: Array<{ kind: string; center?: Record<string, number>; size?: Record<string, number>; note?: string }>;
  version: number;
  unconfigured: boolean;
}

const EMPTY: SpatialProfile = { realHeightMeters: null, rotation: null, occluders: [], version: 0, unconfigured: true };
const cache = new Map<string, SpatialProfile>();

export async function fetchSpatialProfile(modelId: string | null | undefined): Promise<SpatialProfile> {
  if (!modelId) return EMPTY;
  const hit = cache.get(modelId);
  if (hit) return hit;
  try {
    // 必须走 buildApiUrl：VITE_API_BASE_URL 不含 /api/v1，自己拼会 404（本项目实测踩过）
    const res = await fetch(buildApiUrl(`/api/v1/models/${modelId}/spatial-profile`));
    if (!res.ok) return EMPTY;
    const json = await res.json();
    const d = json?.data ?? {};
    const profile: SpatialProfile = {
      realHeightMeters: typeof d.realHeightMeters === 'number' ? d.realHeightMeters : null,
      rotation: Array.isArray(d.rotation) ? d.rotation : null,
      occluders: Array.isArray(d.occluders) ? d.occluders : [],
      version: typeof d.version === 'number' ? d.version : 0,
      unconfigured: !!d.unconfigured,
    };
    cache.set(modelId, profile);
    return profile;
  } catch {
    return EMPTY; // 离线/未登录：退回未标定，让上层按退化模式走，而不是抛断渲染
  }
}
