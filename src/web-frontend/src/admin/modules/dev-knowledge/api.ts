import { adminFetch } from '@/admin/core/utils/adminFetch';
import type {
  ChangeGateDetail, ChangeGateItem, ChangeGateSummary, DevItem, FeatureStatus,
  FeatureSyncResult, ModelComparison, ModelFamily, ModelRun, Project, Stats, Tag,
} from './types';

const base = '/dev-knowledge';
const gateBase = '/system/change-gate';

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
  modelRuns: (params: { family_key?: string; q?: string; limit?: number } = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== '' && value !== undefined) query.set(key, String(value));
    });
    return adminFetch<{ runs: ModelRun[]; families: ModelFamily[] }>(`${base}/model-runs?${query.toString()}`);
  },
  syncModelRuns: (uids: string[] = []) =>
    adminFetch<{ imported: number; updated: number; skipped: number; scanned: number; errors: string[] }>(
      `${base}/model-runs/sync`, { method: 'POST', body: JSON.stringify({ uids }) },
    ),
  updateModelRun: (id: string, body: Record<string, unknown>) =>
    adminFetch<ModelRun>(`${base}/model-runs/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  compareModelRuns: (leftId: string, rightId: string) =>
    adminFetch<ModelComparison>(`${base}/model-runs/compare?left_id=${encodeURIComponent(leftId)}&right_id=${encodeURIComponent(rightId)}`),
  evaluateModelRun: (id: string) =>
    adminFetch<ModelRun>(`${base}/model-runs/${id}/evaluate`, { method: 'POST' }),
  promoteModelRun: (id: string, body: Record<string, unknown>) =>
    adminFetch<ModelRun>(`${base}/model-runs/${id}/promotion`, { method: 'POST', body: JSON.stringify(body) }),
  markModelBaseline: (id: string) =>
    adminFetch<ModelRun>(`${base}/model-runs/${id}/baseline`, { method: 'POST' }),
  modelCard: (id: string) =>
    adminFetch<{ json: Record<string, unknown>; markdown: string }>(`${base}/model-runs/${id}/model-card`),
  modelManifest: (id: string) =>
    adminFetch<Record<string, unknown>>(`${base}/model-runs/${id}/manifest`),
  modelProvenance: (id: string) =>
    adminFetch<Record<string, unknown>>(`${base}/model-runs/${id}/provenance`),
  exportModelGltf: (id: string) =>
    adminFetch<{
      uid: string; url: string; size_mb: number; format: string;
      extension: string; validator: Record<string, unknown>;
      official_validator?: { ok?: boolean; validator_version?: string };
      cached: boolean;
    }>(`${base}/model-runs/${id}/export/gltf`, { method: 'POST' }),
};

export interface ChangeGateQuery {
  status?: string;
  tier?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export const changeGateApi = {
  changes: (params: ChangeGateQuery = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== '' && value !== undefined) query.set(key, String(value));
    });
    return adminFetch<{ items: ChangeGateItem[]; total: number }>(
      `${gateBase}/changes?${query.toString()}`,
    );
  },
  change: (id: string) => adminFetch<ChangeGateDetail>(`${gateBase}/changes/${encodeURIComponent(id)}`),
  summary: () => adminFetch<ChangeGateSummary>(`${gateBase}/summary`),
  sync: (body: { dry_run?: boolean; limit?: number } = {}) =>
    adminFetch<Record<string, unknown>>(`${gateBase}/sync`, {
      method: 'POST', body: JSON.stringify(body),
    }),
  link: (id: string, devItemId: string) =>
    adminFetch<{ ok: boolean }>(`${gateBase}/changes/${encodeURIComponent(id)}/link`, {
      method: 'POST', body: JSON.stringify({ dev_item_id: devItemId }),
    }),
};
