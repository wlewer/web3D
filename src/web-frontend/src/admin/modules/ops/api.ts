/**
 * 运维中心 API（任务管理 / 运维管理）
 * ------------------------------------------------------------------
 * 对应后端 /api/v1/system/ops/*：定时任务 CRUD + 立即执行 + 执行记录、
 * 打包作业（真实调用仓库 build-*.bat）+ 日志尾巴、当前数据库状态。
 */
import axiosInstance from '../../core/providers/axios';

export interface OpsTask {
  id: string;
  code: string;
  name: string;
  cron: string;
  handler: string;
  params: string;
  enabled: number;
  skip_if_running: number;
  max_instances: number;
  last_run_at?: string | null;
  last_status?: string | null;
  last_error?: string | null;
  next_run_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskRun {
  id: string;
  task_id: string;
  code: string;
  name: string;
  mode: 'cron' | 'manual';
  status: 'running' | 'success' | 'failed' | 'skipped';
  started_at: string;
  finished_at?: string | null;
  duration_ms?: number | null;
  result?: unknown;
  error?: string | null;
}

export interface JobFile {
  path: string;
  name: string;
  is_dir: boolean;
  exists: boolean;
  size_mb?: number | null;
}

export interface OpsJob {
  id: string;
  kind: string;
  title?: string;
  status: 'queued' | 'running' | 'success' | 'failed' | 'canceled';
  progress?: number;
  message?: string | null;
  log_path?: string | null;
  log_exists?: boolean;
  artifacts?: string[];
  files?: JobFile[];
  created_by?: string;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface OpsSummary {
  db: { engine: string; url_masked: string; path?: string | null; size_mb?: number | null; tables?: number | null; rows?: number | null };
  scheduler: { running: boolean; started_at?: string | null; last_tick?: string | null; last_error?: string | null };
  tasks: { total: number; enabled: number };
  recent_runs: TaskRun[];
  recent_jobs: OpsJob[];
  handlers: { code: string; title: string }[];
}

export const opsApi = {
  summary: () => axiosInstance.get<OpsSummary>('/system/ops/summary').then((r) => r.data),
  dbStatus: () => axiosInstance.get('/system/ops/db').then((r) => r.data),
  tasks: () => axiosInstance.get<{ items: OpsTask[]; handlers: { code: string; title: string }[] }>('/system/ops/tasks').then((r) => r.data),
  saveTask: (body: Partial<OpsTask> & { code: string; name: string }) =>
    axiosInstance.post('/system/ops/tasks', body).then((r) => r.data),
  deleteTask: (id: string) => axiosInstance.delete(`/system/ops/tasks/${encodeURIComponent(id)}`).then((r) => r.data),
  enableTask: (id: string, enabled: boolean) =>
    axiosInstance.post(`/system/ops/tasks/${encodeURIComponent(id)}/enable`, null, { params: { enabled } }).then((r) => r.data),
  runTask: (id: string) => axiosInstance.post(`/system/ops/tasks/${encodeURIComponent(id)}/run`).then((r) => r.data),
  runs: (params: { task_id?: string; status?: string; limit?: number }) =>
    axiosInstance.get<{ items: TaskRun[] }>('/system/ops/runs', { params }).then((r) => r.data.items),
  runLog: (runId: string, tail = 300) =>
    axiosInstance.get(`/system/ops/runs/${encodeURIComponent(runId)}/log`, { params: { tail } }).then((r) => r.data),
  selfcheck: () => axiosInstance.post('/system/ops/selfcheck').then((r) => r.data),
  sourceBackup: (includeDb: boolean) =>
    axiosInstance.post('/system/ops/source-backup', { include_db: includeDb, confirm: true }).then((r) => r.data),
  jobs: (params: { kind?: string; limit?: number }) =>
    axiosInstance.get<{ items: OpsJob[] }>('/system/ops/jobs', { params }).then((r) => r.data.items),
  schedulerStart: () => axiosInstance.post('/system/ops/scheduler/start').then((r) => r.data),
  schedulerStop: () => axiosInstance.post('/system/ops/scheduler/stop').then((r) => r.data),
  /** 数据转换预检（ORM 表 + 源表行数） */
  convertPreview: () => axiosInstance.get('/system/ops/db-convert/preview').then((r) => r.data),
  /** 数据转换（默认导出 SQL；可选同时写入 PG） */
  convert: (body: { emit_sql: boolean; pg_url?: string; mode?: 'upsert' | 'overwrite' }) =>
    axiosInstance.post('/system/ops/db-convert', { ...body, confirm: true }).then((r) => r.data),
  /** 交付产物（release-offline / 前端 dist / 转换 SQL） */
  artifacts: () => axiosInstance.get('/system/ops/artifacts').then((r) => r.data),
  migratePreview: (pg_url: string) =>
    axiosInstance.post('/system/db/migrate/preview', { pg_url }).then((r) => r.data),
  migrate: (pg_url: string, mode: 'upsert' | 'overwrite') =>
    axiosInstance.post('/system/ops/migrate', { pg_url, mode, confirm: true }).then((r) => r.data),
  pack: (kind: 'pack_frontend' | 'pack_backend' | 'pack_offline') =>
    axiosInstance.post('/system/ops/pack', { kind, confirm: true }).then((r) => r.data),
  jobLog: (id: string, tail = 300) =>
    axiosInstance.get(`/system/ops/jobs/${encodeURIComponent(id)}/log`, { params: { tail } }).then((r) => r.data),
  /** 在本机文件管理器定位产物（打开所在文件夹；文件会被选中；已清理的退到所在目录） */
  reveal: (path: string): Promise<RevealResult> =>
    axiosInstance.post('/system/ops/reveal', { path }).then((r) => r.data),
  /** 打包必需项清单（每次打包都按它核对） */
  packContract: (): Promise<{ count: number; items: PackContractItem[] }> =>
    axiosInstance.get('/system/ops/pack-contract').then((r) => r.data),
  /** 核对源码包完整性（留空 = 最新包） */
  packVerify: (path = ''): Promise<PackVerifyResult> =>
    axiosInstance.post('/system/ops/pack-verify', { path }).then((r) => r.data),
};

export interface PackContractItem {
  kind: 'file' | 'dir';
  path: string;
  label: string;
  ok?: boolean;
  detail?: string;
}

export interface PackVerifyResult {
  ok: boolean;
  zip?: string;
  path?: string;
  size_mb?: number;
  files?: number;
  passed?: number;
  total?: number;
  missing?: PackContractItem[];
  items?: PackContractItem[];
  sidecar?: string | null;
  error?: string;
}

export interface RevealResult {
  ok: boolean;
  path?: string;
  is_dir?: boolean;
  requested?: string;
  /** parent = 产物已被清理，打开的是所在目录 */
  fallback?: string;
  message?: string;
  error?: string;
}
