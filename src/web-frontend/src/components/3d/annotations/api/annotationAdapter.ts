/**
 * AnnotationApiAdapter - 标注内核 ↔ 宿主 的数据适配层（可移植性核心，F6）
 *
 * ★ 设计目的：标注内核（core/api/binding/components）**不 import 任何宿主模块**。
 *   所有对后端/宿主 API 的调用都走本适配器接口，宿主只需注入实现：
 *   - 同项目内：默认实现走 `buildApiUrl`（项目红线3），零改动；
 *   - 独立项目：`setAnnotationApiAdapter(自定义实现)` 一行切换，内核零改动。
 *
 * ★ 收敛点：全项目标注相关的 `buildApiUrl` 依赖只允许出现在本文件，
 *   其余（annotation.api.ts / binding plugins）一律经本适配器。
 *
 * @date 2026-08-24（S1 · 可移植层）
 */
import { buildApiUrl } from '../../../../utils/apiConfig';
import { fetchBindingShared } from '../../../../core/data/bindingRestCache';

/** 标注列表响应（与后端 AnnotationResponse 对齐） */
export interface AnnotationListResponse {
  success: boolean;
  total: number;
  data: Record<string, any>[];
}

/** 适配器契约：宿主必须/可选实现的能力 */
export interface AnnotationApiAdapter {
  /** 读取模型标注（表优先，后端已做 blob 兜底） */
  listAnnotations(modelId: string, token?: string): Promise<Record<string, any>[]>;
  /**
   * 整集保存标注（upsert + 软删缺失项；token 必填=写鉴权）。
   * ★ P0-7 乐观锁：version 为客户端加载时看到的模型 updated_at 基线，传回以触发 409 并发冲突；
   *   返回最新基线 version 供客户端下次保存使用。
   */
  saveAnnotations(
    modelId: string,
    items: Record<string, any>[],
    token: string,
    version?: string | null,
  ): Promise<{ items: Record<string, any>[]; version?: string }>;
  /** ★ P0-7：仅取模型标注版本基线（ISO8601），用于保存后重新对齐 CAS 基线 */
  getAnnotationsMeta(modelId: string, token?: string): Promise<{ version?: string }>;
  /** 数据源 fetch（binding rest 插件用；支持 AbortSignal 中断） */
  fetchBinding(endpoint: string, opts?: { signal?: AbortSignal }): Promise<any>;
  /**
   * 上行同步（CAS）：把变更序列推给 /api/v1/sync/push。
   * changes 格式：{ table, sync_key, operation, data }[]（annotation 维度）。
   */
  syncPush(modelId: string, changes: Record<string, any>[], token: string): Promise<Record<string, any>>;
  /**
   * 下行同步（since 游标增量）：从 /api/v1/sync/pull 拉取变更。
   * 返回 { changes, server_time }。since 为上次 server_time（ISO8601）。
   */
  syncPull(modelId: string, token: string, since?: string): Promise<Record<string, any>>;
  /**
   * ★ Phase 4：发布标注快照（POST /api/v1/models/{id}/publish → metadata_json.published + 审计）。
   * 可选方法；宿主未实现时由调用方降级为仅打开预览。
   */
  publishModel?(modelId: string, token: string): Promise<{ published?: { annotations: Record<string, any>[]; version?: number } }>;
  /**
   * ★ Phase 4：读取发布快照（GET /api/v1/models/{id}/published，无鉴权）。
   * 未发布/失败返回 null → 调用方回退 listAnnotations。可选方法。
   */
  fetchPublished?(modelId: string, token?: string): Promise<{ annotations: Record<string, any>[]; version?: number } | null>;
}

/** 默认实现：走 buildApiUrl（项目标准，可被 setAnnotationApiAdapter 替换） */
export const defaultAnnotationApiAdapter: AnnotationApiAdapter = {
  async listAnnotations(modelId, token) {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    // ★ 必须含 /api/v1 前缀，buildApiUrl 只负责拼接 base 地址
    const resp = await fetch(buildApiUrl(`/api/v1/models/${modelId}/annotations`), { headers });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const j = (await resp.json()) as AnnotationListResponse;
    return Array.isArray(j?.data) ? j.data : [];
  },
  async saveAnnotations(modelId, items, token, version) {
    const body: Record<string, any> = { items };
    // ★ P0-7：仅当基线存在才传 version（缺省=强制覆盖，向后兼容）
    if (version != null) body.version = version;
    const resp = await fetch(buildApiUrl(`/api/v1/models/${modelId}/annotations`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      // ★ P0-7：409 冲突时把服务端 detail（含 server_version）透传给调用方
      if (resp.status === 409) {
        let detail: any = null;
        try { detail = await resp.json(); } catch { /* ignore */ }
        const err: any = new Error(detail?.message || `HTTP ${resp.status}`);
        err.status = 409;
        err.serverVersion = detail?.server_version;
        throw err;
      }
      throw new Error(`HTTP ${resp.status}`);
    }
    const j = (await resp.json()) as AnnotationListResponse & { version?: string };
    return { items: Array.isArray(j?.data) ? j.data : [], version: j?.version };
  },
  async getAnnotationsMeta(modelId, token) {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const resp = await fetch(buildApiUrl(`/api/v1/models/${modelId}/annotations`), { headers });
    if (!resp.ok) return { version: undefined };
    const j = (await resp.json()) as AnnotationListResponse & { version?: string };
    return { version: j?.version };
  },
  async fetchBinding(endpoint, opts) {
    // ★ 共享取数（按 URL 复用 + TTL + 并发去重）：多视图同端点不再重复打后端；
    //   token 由 bindingRestCache 统一附加（无 token → 后端 401 → binding 层降级 mock）
    return fetchBindingShared(buildApiUrl(endpoint), { signal: opts?.signal });
  },
  async syncPush(_modelId, changes, token) {
    const resp = await fetch(buildApiUrl('/api/v1/sync/push'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ changes }),
    });
    if (!resp.ok) throw new Error(`sync/push HTTP ${resp.status}`);
    return resp.json();
  },
  async syncPull(_modelId, token, since) {
    const qs = since ? `?since=${encodeURIComponent(since)}` : '';
    const resp = await fetch(buildApiUrl(`/api/v1/sync/pull${qs}`), {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) throw new Error(`sync/pull HTTP ${resp.status}`);
    return resp.json();
  },
  async publishModel(modelId, token) {
    const resp = await fetch(buildApiUrl(`/api/v1/models/${modelId}/publish`), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) throw new Error(`publish HTTP ${resp.status}`);
    return resp.json();
  },
  async fetchPublished(modelId) {
    try {
      const resp = await fetch(buildApiUrl(`/api/v1/models/${modelId}/published`), {
        headers: { Accept: 'application/json' },
      });
      if (resp.status === 404 || !resp.ok) return null;
      const j = await resp.json();
      return j?.published ?? null;
    } catch {
      return null; // 网络/未发布 → 回退 listAnnotations
    }
  },
};

/** 当前生效的适配器（默认 = buildApiUrl 实现；独立项目可替换） */
let activeAdapter: AnnotationApiAdapter = defaultAnnotationApiAdapter;

/** 注入自定义适配器（独立项目/测试换后端时调用，内核零改动） */
export function setAnnotationApiAdapter(adapter: AnnotationApiAdapter): void {
  activeAdapter = adapter;
}

/** 获取当前适配器（内核内部统一入口） */
export function getAnnotationApiAdapter(): AnnotationApiAdapter {
  return activeAdapter;
}
