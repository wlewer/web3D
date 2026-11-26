import { adminFetch } from '@/admin/core/utils/adminFetch';
import type { DevItem, FeatureStatus, FeatureSyncResult, Project, Stats, Tag } from './types';

const base = '/dev-knowledge';

export const devKnowledgeApi = {
  projects: () => adminFetch<{ projects: Project[] }>(`${base}/projects`),
  features: () => adminFetch<{ features: FeatureStatus[] }>(`${base}/features`),
  syncFeatures: (featureKeys: string[] = []) =>
    adminFetch<FeatureSyncResult>(`${base}/features/sync`, {
      method: 'POST', body: JSON.stringify({ feature_keys: featureKeys }),
    }),
  createProject: (body: { name: string; key?: string; description?: string }) =>
    adminFetch<{ id: string }>(`${base}/projects`, { method: 'POST', body: JSON.stringify(body) }),
  tags: (projectId: string) => adminFetch<{ tags: Tag[] }>(`${base}/projects/${projectId}/tags`),
  createTag: (projectId: string, body: { name: string; color: string }) =>
    adminFetch<Tag>(`${base}/projects/${projectId}/tags`, { method: 'POST', body: JSON.stringify(body) }),
  items: (params: Record<string, string | number | boolean | undefined>) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== '' && value !== undefined && value !== false) query.set(key, String(value));
    });
    return adminFetch<{ items: DevItem[] }>(`${base}/items?${query.toString()}`);
  },
  item: (id: string) => adminFetch<DevItem>(`${base}/items/${id}`),
  createItem: (body: Record<string, unknown>) =>
    adminFetch<{ id: string; public_id: string }>(`${base}/items`, { method: 'POST', body: JSON.stringify(body) }),
  updateItem: (id: string, body: Record<string, unknown>) =>
    adminFetch<DevItem>(`${base}/items/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  transition: (id: string, body: { stage: string; note: string; expected_version: number }) =>
    adminFetch<DevItem>(`${base}/items/${id}/stage`, { method: 'POST', body: JSON.stringify(body) }),
  addAttempt: (id: string, body: Record<string, unknown>) =>
    adminFetch<{ id: string }>(`${base}/items/${id}/attempts`, { method: 'POST', body: JSON.stringify(body) }),
  addEvidence: (id: string, body: Record<string, unknown>) =>
    adminFetch<{ id: string }>(`${base}/items/${id}/evidence`, { method: 'POST', body: JSON.stringify(body) }),
  addRelation: (id: string, body: Record<string, unknown>) =>
    adminFetch<{ id: string }>(`${base}/items/${id}/relations`, { method: 'POST', body: JSON.stringify(body) }),
  addComment: (id: string, content: string) =>
    adminFetch<{ id: string }>(`${base}/items/${id}/comments`, { method: 'POST', body: JSON.stringify({ content }) }),
  deleteItem: (id: string) => adminFetch<{ ok: boolean }>(`${base}/items/${id}`, { method: 'DELETE' }),
  stats: (projectId: string) => adminFetch<Stats>(`${base}/stats?project_id=${encodeURIComponent(projectId)}`),
};
