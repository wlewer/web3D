// 3D 生成接口客户端（录制棚模型中心与舞台 AI 演员共用，避免两套实现漂移）
import { buildApiUrl } from './apiConfig';

export const GENERATION_UPLOAD_ENDPOINT = '/api/v1/generation/upload';
export const GENERATION_TIMEOUT_MS = 180_000;

export class GenerationError extends Error {}

export function generationDownloadUrl(taskId: string): string {
  return buildApiUrl(`/api/v1/generation/download/${taskId}`);
}

export async function submitGenerationImage(
  file: File,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const form = new FormData();
  form.append('file', file);
  const token = (() => { try { return localStorage.getItem('access_token'); } catch { return null; } })();
  let res: Response;
  try {
    res = await fetchImpl(buildApiUrl(GENERATION_UPLOAD_ENDPOINT), {
      method: 'POST',
      body: form,
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    });
  } catch (err) {
    throw new GenerationError(`上传失败：${(err as Error)?.message || '网络错误'}`);
  }
  if (!res.ok) {
    let detail = await res.text().catch(() => '');
    try {
      const parsed = JSON.parse(detail) as { detail?: string };
      if (parsed?.detail) detail = parsed.detail;
    } catch { /* 非 JSON 错误体按原文 */ }
    throw new GenerationError(`上传失败 HTTP ${res.status}${detail ? `：${String(detail).slice(0, 160)}` : ''}`);
  }
  const data = await res.json().catch(() => null) as { uid?: string; task_id?: string } | null;
  const taskId = data?.uid || data?.task_id;
  if (!taskId) throw new GenerationError('生成服务未返回任务 ID');
  return String(taskId);
}

export interface WaitGenerationOptions {
  intervalMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** 返回 true 时中止轮询（弹窗关闭/换任务） */
  shouldAbort?: () => boolean;
}

/** 轮询到 completed 才返回；failed / 超时 / HTTP 错误都抛出可读原因 */
export async function waitGeneration(
  taskId: string,
  opts: WaitGenerationOptions = {},
): Promise<void> {
  const interval = opts.intervalMs ?? 1500;
  const timeout = opts.timeoutMs ?? GENERATION_TIMEOUT_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms); }));
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    if (opts.shouldAbort?.()) throw new GenerationError('已取消');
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
    if (opts.shouldAbort?.()) throw new GenerationError('已取消');
    await sleep(interval);
  }
  throw new GenerationError('生成超时（3 分钟），可稍后重试');
}
