/**
 * 看板布局后端存取（S4-1）
 *
 * 走 `axiosInstance`（baseURL=/api/v1；响应拦截器自动 snake→camel；**请求体写 snake_case**）。
 * 契约与后端 `backend/app/api/v1/dashboard_layouts.py` 一一对应。
 *
 * 设计取舍：
 * - `fetchLayout` 对 **404 返回 null**（= 后端还没有这个布局，属正常状态，调用方回退本地草稿）；
 *   其余错误（网络/401）**抛出**，由调用方决定是否降级 + 提示，避免静默丢失。
 * - `saveLayout` 的 **409 冲突**让调用方感知（乐观锁 CAS），提示用户重新载入后再改。
 */
import axiosInstance from '../../../core/providers/axios';

const BASE = '/dashboard-layouts';

/** 布局记录（响应 camelCase） */
export interface DashboardLayoutRecord {
  id: string;
  templateId: string;
  name?: string | null;
  blocks: Record<string, unknown>[];
  version: number;
  createdAt?: string | null;
  updatedAt?: string | null;
}

function statusOf(err: unknown): number | undefined {
  return (err as { response?: { status?: number } })?.response?.status;
}

/**
 * 取某模板布局；404（尚无后端布局）返回 null，其余错误抛出。
 *
 * ★ P1-1：支持 `signal`——切换模板（路由参数变化）时必须能**中断在途请求**，
 *   否则旧模板的响应可能在切换后回写，导致布局串台。
 */
export async function fetchLayout(
  templateId: string,
  opts?: { signal?: AbortSignal },
): Promise<DashboardLayoutRecord | null> {
  try {
    const resp = await axiosInstance.get(`${BASE}/${encodeURIComponent(templateId)}`, {
      signal: opts?.signal,
    });
    return resp.data as DashboardLayoutRecord;
  } catch (err) {
    if (statusOf(err) === 404) return null;
    throw err;
  }
}

/**
 * 保存布局（upsert）。
 * `version` 传入当前版本 → 走 CAS（服务端 409 冲突）；不传 → 强制覆盖。
 */
export async function saveLayout(
  templateId: string,
  payload: { name?: string; blocks: unknown[]; version?: number },
): Promise<DashboardLayoutRecord> {
  const resp = await axiosInstance.put(`${BASE}/${encodeURIComponent(templateId)}`, {
    name: payload.name,
    blocks: payload.blocks,
    version: payload.version,
  });
  return resp.data as DashboardLayoutRecord;
}

/** 删除后端布局（本地草稿由调用方另行清理） */
export async function deleteLayout(templateId: string): Promise<void> {
  await axiosInstance.delete(`${BASE}/${encodeURIComponent(templateId)}`);
}

/** 是否为乐观锁冲突（供 UI 提示） */
export function isVersionConflict(err: unknown): boolean {
  return statusOf(err) === 409;
}
