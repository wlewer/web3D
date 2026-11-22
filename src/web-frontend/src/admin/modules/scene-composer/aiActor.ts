// AI 图片 → 3D 演员：复用既有 Generation 接口，生成结果直接当作演员模型 URL。
// 不注册模型库、不新增后端表：modelId 用任务 ID 派生，URL 指向生成下载接口。
import { buildApiUrl } from '@/utils/apiConfig';
import type { ModelRef } from './types';

// 统一走 Hunyuan3D 入口：云模式同步完成，mock/local 模式返回 processing 由状态轮询兜底。
// TripoSR 端点在本仓库缺少 check_status，下载链路不可用，故不复用。
export const AI_ACTOR_ENDPOINT = '/api/v1/generation/upload';
export const AI_ACTOR_TIMEOUT_MS = 180_000;

export class GenerationError extends Error {}

export function aiActorRef(taskId: string, name: string): ModelRef {
  return {
    modelId: `ai_${taskId}`,
    name,
    url: buildApiUrl(`/api/v1/generation/download/${taskId}`),
    format: 'glb',
  };
}

export function aiActorDisplayName(taskId: string): string {
  return `AI 演员 ${taskId.replace(/^[a-z0-9]+_/i, '').slice(0, 6) || taskId.slice(0, 6)}`;
}

export async function submitAiActorImage(
  file: File,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const form = new FormData();
  form.append('file', file);
  let res: Response;
  try {
    res = await fetchImpl(buildApiUrl(AI_ACTOR_ENDPOINT), { method: 'POST', body: form });
  } catch (err) {
    throw new GenerationError(`上传失败：${(err as Error)?.message || '网络错误'}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let detail = text;
    try {
      const parsed = JSON.parse(text) as { detail?: string };
      if (parsed?.detail) detail = String(parsed.detail);
    } catch { /* 非 JSON 错误体按原文展示 */ }
    throw new GenerationError(`上传失败 HTTP ${res.status}${detail ? `：${detail.slice(0, 160)}` : ''}`);
  }
  const data = await res.json().catch(() => null) as { uid?: string; task_id?: string } | null;
  const taskId = data?.uid || data?.task_id;
  if (!taskId) throw new GenerationError('生成服务未返回任务 ID');
  return String(taskId);
}

export interface WaitAiActorOptions {
  intervalMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** 轮询到 completed 才返回；failed / 超时 / HTTP 错误都抛出可读原因 */
export async function waitForAiActor(
  taskId: string,
  opts: WaitAiActorOptions = {},
): Promise<void> {
  const interval = opts.intervalMs ?? 1500;
  const timeout = opts.timeoutMs ?? AI_ACTOR_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms); }));
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    let res: Response;
    try {
      res = await fetchImpl(buildApiUrl(`/api/v1/generation/status/${taskId}`));
    } catch (err) {
      throw new GenerationError(`状态查询失败：${(err as Error)?.message || '网络错误'}`);
    }
    if (!res.ok) throw new GenerationError(`状态查询失败 HTTP ${res.status}`);
    const status = await res.json().catch(() => ({})) as { status?: string; message?: string };
    if (status.status === 'completed') return;
    if (status.status === 'failed') {
      throw new GenerationError(String(status.message || '生成失败'));
    }
    await sleep(interval);
  }
  throw new GenerationError('生成超时（3 分钟），可稍后重试');
}
