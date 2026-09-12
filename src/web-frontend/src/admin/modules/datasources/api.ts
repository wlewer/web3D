/**
 * 数据源管理 - API 客户端
 *
 * 走 `axiosInstance`（baseURL = /api/v1；响应拦截器已 snake→camel；请求体保持 snake_case）。
 * 端点与后端 `app/api/v1/datasources.py` 一一对应。
 */
import axiosInstance from '../../core/providers/axios';
import type { DatasourceRecord, DatasourceTestResult, DatasourceType } from './types';

const BASE = '/datasources';

/** 列表（可选按类型过滤） */
export async function listDatasources(type?: DatasourceType): Promise<DatasourceRecord[]> {
  const resp = await axiosInstance.get(BASE, { params: type ? { type } : undefined });
  const data = resp.data;
  if (Array.isArray(data)) return data as DatasourceRecord[];
  // 兼容可能的信封结构 { data: [...] }
  return Array.isArray(data?.data) ? (data.data as DatasourceRecord[]) : [];
}

/** 新建（body 用 snake_case） */
export async function createDatasource(payload: {
  name: string;
  type: DatasourceType;
  config: Record<string, unknown>;
  refresh_interval?: number;
}): Promise<DatasourceRecord> {
  const resp = await axiosInstance.post(BASE, payload);
  return resp.data as DatasourceRecord;
}

/** 更新（config 缺省 = 保留原配置与密钥） */
export async function updateDatasource(
  id: string,
  payload: {
    name?: string;
    config?: Record<string, unknown>;
    refresh_interval?: number;
    is_active?: boolean;
  },
): Promise<DatasourceRecord> {
  const resp = await axiosInstance.put(`${BASE}/${id}`, payload);
  return resp.data as DatasourceRecord;
}

/** 删除 */
export async function deleteDatasource(id: string): Promise<void> {
  await axiosInstance.delete(`${BASE}/${id}`);
}

/** 连接测试（后端不抛异常，用 ok/error 表达） */
export async function testDatasource(id: string): Promise<DatasourceTestResult> {
  const resp = await axiosInstance.post(`${BASE}/${id}/test`);
  return resp.data as DatasourceTestResult;
}
