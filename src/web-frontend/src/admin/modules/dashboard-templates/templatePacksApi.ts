/**
 * 模板库 · 成套模板包 API（海报 / 视频 / 展签）
 *
 * 后端：`backend/app/api/v1/template_packs.py`（JSON 存储，零新表）
 * 编辑器（3D空间编辑 → 组件库）与后台（模板库页签）读同一份数据，避免两处清单漂移。
 */
import { axiosInstance } from '@/admin/core/providers';

export type PackKind = 'poster' | 'video' | 'sign' | 'screen' | 'card';

export interface TemplatePack {
  id: string;
  kind: PackKind;
  name: string;
  desc: string;
  /** 海报=图片直链；视频=mp4/HLS；展签可空（纯文字）；大屏=index.html */
  assetUrl: string;
  thumbUrl: string;
  size: { w: number; h: number };
  text: string;
  audioMode: 'near' | 'muted' | 'always';
  enabled: boolean;
  sort: number;
  /** 子类型（按行业规范分型）：poster=portrait/landscape/square；video=vod/live/local；
   *  sign=plate/card/safety；screen=fhd/qhd */
  variant: string;
  /** 各类专属扩展（展签 rows[]、视频 loop、海报 cta/link…）；自由 JSON，新增字段零迁移 */
  extra: Record<string, unknown>;
  updatedAt: string;
}

export type TemplatePackInput = Omit<TemplatePack, 'id' | 'updatedAt'>;

const R = '/template-packs';

export async function listPacks(kind?: PackKind, enabledOnly = false): Promise<TemplatePack[]> {
  const qs = new URLSearchParams();
  if (kind) qs.set('kind', kind);
  if (enabledOnly) qs.set('enabledOnly', 'true');
  const resp = await axiosInstance.get(`${R}?${qs.toString()}`);
  return (resp.data?.data ?? []) as TemplatePack[];
}

export async function createPack(input: TemplatePackInput): Promise<TemplatePack> {
  const resp = await axiosInstance.post(R, input);
  return resp.data as TemplatePack;
}

export async function updatePack(id: string, input: TemplatePackInput): Promise<TemplatePack> {
  const resp = await axiosInstance.put(`${R}/${encodeURIComponent(id)}`, input);
  return resp.data as TemplatePack;
}

export async function deletePack(id: string): Promise<void> {
  await axiosInstance.delete(`${R}/${encodeURIComponent(id)}`);
}

export async function togglePack(id: string, enabled: boolean): Promise<TemplatePack> {
  const resp = await axiosInstance.post(`${R}/${encodeURIComponent(id)}/toggle?enabled=${enabled}`);
  return resp.data as TemplatePack;
}

export const KIND_LABEL: Record<PackKind, string> = {
  screen: '大屏',
  poster: '海报',
  video: '视频',
  sign: '展签',
  card: '标签卡',
};
