import { describe, expect, it, vi } from 'vitest';
import { GenerationError, submitGenerationImage as submitAiActorImage, waitGeneration as waitForAiActor } from '@/utils/generationClient';
import { aiActorRef } from './aiActor';

function resp(body: unknown, ok = true, status = 200): Response {
  return {
    ok, status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as Response;
}

describe('aiActorRef', () => {
  it('用任务 ID 派生模型引用，URL 指向生成下载接口', () => {
    const ref = aiActorRef('triposr_abc12345', 'AI 演员 abc123');
    expect(ref.modelId).toBe('ai_triposr_abc12345');
    expect(ref.format).toBe('glb');
    expect(ref.url).toContain('/api/v1/generation/download/triposr_abc12345');
  });
});

describe('submitAiActorImage', () => {
  it('返回 uid', async () => {
    const fetchImpl = vi.fn(async () => resp({ uid: 'triposr_x', status: 'processing' })) as unknown as typeof fetch;
    await expect(submitAiActorImage(new File(['x'], 'a.png', { type: 'image/png' }), fetchImpl))
      .resolves.toBe('triposr_x');
  });

  it('无任务 ID 时报可读错误', async () => {
    const fetchImpl = vi.fn(async () => resp({ status: 'processing' })) as unknown as typeof fetch;
    await expect(submitAiActorImage(new File(['x'], 'a.png'), fetchImpl))
      .rejects.toThrow('生成服务未返回任务 ID');
  });

  it('HTTP 错误带状态码', async () => {
    const fetchImpl = vi.fn(async () => resp('boom', false, 500)) as unknown as typeof fetch;
    await expect(submitAiActorImage(new File(['x'], 'a.png'), fetchImpl))
      .rejects.toThrow('HTTP 500');
  });

  it('后端 detail 提取为可读原因', async () => {
    const fetchImpl = vi.fn(async () => resp({ detail: 'Generation failed: Invalid port' }, false, 500)) as unknown as typeof fetch;
    await expect(submitAiActorImage(new File(['x'], 'a.png'), fetchImpl))
      .rejects.toThrow('Invalid port');
  });
});

describe('waitForAiActor', () => {
  const noSleep = async () => {};

  it('completed 即返回', async () => {
    const fetchImpl = vi.fn(async () => resp({ status: 'completed' })) as unknown as typeof fetch;
    await expect(waitForAiActor('triposr_x', { fetchImpl, sleep: noSleep })).resolves.toBeUndefined();
  });

  it('failed 抛后端原因', async () => {
    const fetchImpl = vi.fn(async () => resp({ status: 'failed', message: '显存不足' })) as unknown as typeof fetch;
    await expect(waitForAiActor('triposr_x', { fetchImpl, sleep: noSleep }))
      .rejects.toThrow('显存不足');
  });

  it('一直 processing 则超时', async () => {
    const fetchImpl = vi.fn(async () => resp({ status: 'processing' })) as unknown as typeof fetch;
    await expect(waitForAiActor('triposr_x', { fetchImpl, sleep: noSleep, timeoutMs: 0 }))
      .rejects.toBeInstanceOf(GenerationError);
  });
});
