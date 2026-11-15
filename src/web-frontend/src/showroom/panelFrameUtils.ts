/**
 * 展厅数据面板 · 取数公共工具（DOM 层与真 3D 层共用）
 * ============================================================================
 * 抽取自 `ScenePanelLayer` / `ScenePanelSurfaceLayer` 的重复实现（2026-09-19 质量审查）。
 * 契约与后端一致：
 *   · 匿名白名单代理 `GET /api/v1/scenes/public/{sceneId}/panel-frame`
 *   · 历史回填 `GET …/panel-history?minutes=5`
 *   · 断连判定 `STALE_AFTER_MS`；403/404 视为永久失败（停轮询）
 *   · 分享链接 `?pt=` → publish_token（场景设置令牌后必须携带）
 */
import { buildApiUrl } from '@/utils/apiConfig';

/** 匿名取帧令牌：展厅分享链接 ?pt=…（未设置令牌的场景不校验） */
export const PANEL_PUBLISH_TOKEN = (() => {
  try {
    return new URLSearchParams(window.location.search).get('pt') || '';
  } catch {
    return '';
  }
})();

/** 断连判定阈值（ms）：超时未续帧 →「数据已过期 mm:ss」并冻结上一帧 */
export const PANEL_STALE_AFTER_MS = 5000;

export interface PanelFramePayload {
  data: Record<string, unknown> | null;
  raw: Record<string, unknown> | null;
  fallback: boolean;
  error: string | null;
  updated_at: string | null;
  server_ts?: string | null;
}

export interface PanelHistorySeries {
  label: string;
  path: string;
  unit?: string | null;
  points: { ts: string | null; value: number }[];
}

/** 永久性失败（区别于网络抖动）：404=面板/场景不存在，403=令牌无效 */
export class PanelFrameHTTPError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/** 点路径取值（与后端 resolve_json_path 同语义） */
export function readPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  // ★ 2026-11-09：兼容 JSONPath 写法 `$.temp`。
  //   旧实现按 '.' 切分会得到 ['$','temp']，第一个段在数据里找不到 → 直接 undefined，
  //   表现就是「填了 $.temp 却永远显示 —」。作者/模板包普遍写 `$.x`，这里统一剥掉根标记。
  const clean = path.trim().replace(/^\$\.?/, '');
  for (const seg of clean.split('.')) {
    if (!seg) continue;
    if (cur && typeof cur === 'object' && seg in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[seg];
    } else if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      return undefined;
    }
  }
  return cur;
}

/** 值格式化（含单位；空值 → —） */
export function formatPanelValue(v: unknown, unit?: string): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') {
    const text = Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 10 ? 2 : 1);
    return unit ? `${text} ${unit}` : text;
  }
  const n = Number(v);
  if (Number.isFinite(n)) return unit ? `${n.toFixed(2)} ${unit}` : String(v);
  return `${v}${unit ? ` ${unit}` : ''}`;
}

/** mm:ss（过期走字） */
export function formatStaleClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * 取一帧（匿名白名单代理；404/403 → PanelFrameHTTPError）。
 *
 * `entityId`：实体下钻（S3.5，点商品 → 面板按实体取数）。**仅**对声明了
 * `binding.entityScope='selected'` 的面板才有服务端意义；其它情况传了也会被忽略
 * （服务端白名单校验），故调用方无需自行判断，可统一传「当前所选商品的 entityId」。
 */
/** 编辑器「预览」模式（?preview=1）：没有发布快照，取数要走草稿通道 */
export function isPreviewMode(): boolean {
  try { return new URLSearchParams(window.location.search).get('preview') === '1'; } catch { return false; }
}

/**
 * 草稿预览取数（2026-11-12）：
 *   公开 panel-frame 只服务**已发布快照** ⇒ 草稿预览里面板/展签永远停在演示帧，
 *   用户看到的就是"动态数据没上屏"。预览模式改走与编辑器「测试取数」同一个口
 *   `/dashboard/frames?datasource_id&fields`（登录态，按面板绑定字段映射成 label→值）。
 */
async function fetchPreviewPanelFrame(
  binding: { datasourceId: string; fields: Array<{ label: string; path: string }> },
  signal?: AbortSignal,
): Promise<PanelFramePayload | null> {
  const fields = Object.fromEntries(binding.fields.filter((f) => f.path).map((f) => [f.label, f.path]));
  const qs = new URLSearchParams({
    datasource_id: binding.datasourceId,
    fields: JSON.stringify(fields),
  });
  let token = '';
  try { token = localStorage.getItem('access_token') || ''; } catch { /* ignore */ }
  const resp = await fetch(buildApiUrl(`/api/v1/dashboard/frames?${qs.toString()}`), {
    signal,
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (!resp.ok) throw new PanelFrameHTTPError(resp.status);
  const body = (await resp.json()) as { data?: Record<string, unknown> | null; fallback?: boolean; error?: string | null; updated_at?: string | null };
  return {
    data: body?.data ?? null,
    raw: body?.data ?? null,
    fallback: !!body?.fallback,
    error: body?.error ?? null,
    updated_at: body?.updated_at ?? null,
  };
}

export async function fetchPanelFrame(
  sceneId: string, panelId: string, signal?: AbortSignal, entityId?: string | null,
  /** ★ 预览模式下的草稿绑定（有则走 /dashboard/frames，不再依赖发布快照） */
  draftBinding?: { datasourceId: string; fields: Array<{ label: string; path: string }> },
): Promise<PanelFramePayload | null> {
  if (isPreviewMode() && draftBinding?.datasourceId) {
    return fetchPreviewPanelFrame(draftBinding, signal);
  }
  const qs = new URLSearchParams({ panel_id: panelId });
  if (PANEL_PUBLISH_TOKEN) qs.set('token', PANEL_PUBLISH_TOKEN);
  if (entityId) qs.set('entity_id', entityId);
  const resp = await fetch(
    buildApiUrl(`/api/v1/scenes/public/${encodeURIComponent(sceneId)}/panel-frame?${qs.toString()}`),
    { signal },
  );
  if (!resp.ok) throw new PanelFrameHTTPError(resp.status);
  const payload = (await resp.json()) as { data?: PanelFramePayload };
  return payload?.data ?? null;
}

/** 取历史序列（P2 回填：最近 N 分钟，缺省 5） */
export async function fetchPanelHistory(
  sceneId: string, panelId: string, minutes = 5, signal?: AbortSignal,
): Promise<PanelHistorySeries[] | null> {
  const qs = new URLSearchParams({ panel_id: panelId, minutes: String(minutes) });
  if (PANEL_PUBLISH_TOKEN) qs.set('token', PANEL_PUBLISH_TOKEN);
  const resp = await fetch(
    buildApiUrl(`/api/v1/scenes/public/${encodeURIComponent(sceneId)}/panel-history?${qs.toString()}`),
    { signal },
  );
  if (!resp.ok) throw new PanelFrameHTTPError(resp.status);
  const payload = (await resp.json()) as { data?: { series?: PanelHistorySeries[] } };
  return payload?.data?.series ?? null;
}
