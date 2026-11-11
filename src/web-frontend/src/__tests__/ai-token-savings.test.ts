/**
 * 0-token 快路径的边界测试（知识卡直答 / 同问缓存）
 * ------------------------------------------------------------------
 * 这两个能力最容易"答错"的地方不是实现，而是**该不该接**：
 *  - 动作类 / 实时类问题被知识卡截胡 = 给用户一个静态旧结论（严重失真）；
 *  - 缓存过期/换标点就 miss = 白省不到 token。
 * 所以这里把判断条件与缓存 TTL 钉死。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// vitest 跑在 node 环境，没有 localStorage：用内存实现兜住
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
});

import {
  CACHE_TTL_MS, clearAnswerCache, getCachedAnswer, normalizeQuestion, putCachedAnswer,
} from '@/admin/modules/ai/services/answerCache';
import { shouldTryDirect } from '@/admin/modules/ai/services/directIntents';

describe('shouldTryDirect（知识卡直答准入）', () => {
  it('知识点提问 → 允许直答', () => {
    expect(shouldTryDirect('LOD 分块设多大合适')).toBe(true);
    expect(shouldTryDirect('模型列表在哪')).toBe(true);
    expect(shouldTryDirect('碰撞体素化支持 CPU 吗')).toBe(true);
  });

  it('动作类 → 必须交给模型执行工具', () => {
    expect(shouldTryDirect('帮我改一下模型可见性')).toBe(false);
    expect(shouldTryDirect('把这几个模型删除')).toBe(false);
    expect(shouldTryDirect('生成一个 LOD 任务')).toBe(false);
    expect(shouldTryDirect('静默这条报错 3 天')).toBe(false);
  });

  it('实时类 → 必须走工具取数，不能被静态卡截胡', () => {
    expect(shouldTryDirect('巡检现在有什么问题')).toBe(false);
    expect(shouldTryDirect('最近有没有报错')).toBe(false);
    expect(shouldTryDirect('现在多少模型')).toBe(false);
    expect(shouldTryDirect('平台健康状态如何')).toBe(false);
  });

  it('过短或过长不接（避免把寒暄/长文误判为知识点）', () => {
    expect(shouldTryDirect('你好')).toBe(false);
    expect(shouldTryDirect('啊')).toBe(false);
    expect(shouldTryDirect('x'.repeat(61))).toBe(false);
  });
});

describe('answerCache（同问缓存）', () => {
  beforeEach(() => {
    store.clear();
    vi.useRealTimers();
  });

  it('归一化：空白/标点/大小写不同也算同一问', () => {
    expect(normalizeQuestion('  LOD 分块，设多大？ ')).toBe(normalizeQuestion('lod分块设多大'));
  });

  it('写入后能按归一化 key 命中', () => {
    putCachedAnswer('LOD 分块设多大？', '这是一条足够长的、来自模型的知识型回答内容。');
    expect(getCachedAnswer('LOD分块设多大')).not.toBeNull();
  });

  it('太短的回答不缓存（避免把「已完成。」这类占位当答案）', () => {
    putCachedAnswer('你好', '已完成。');
    expect(getCachedAnswer('你好')).toBeNull();
  });

  it('超过 TTL 视为未命中', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const answer = '本项目全链路使用米制（m），角度使用度（°）；行走门槛按双轴水平跨度 ≥5m 判定。';
    putCachedAnswer('单位是米吗', answer);
    expect(getCachedAnswer('单位是米吗')).not.toBeNull();
    vi.setSystemTime(new Date(Date.now() + CACHE_TTL_MS + 1000));
    expect(getCachedAnswer('单位是米吗')).toBeNull();
  });

  it('清空后不再命中', () => {
    putCachedAnswer('单位是米吗', '本项目全链路使用米制（m），角度使用度（°）；行走门槛按双轴水平跨度 ≥5m 判定。');
    clearAnswerCache();
    expect(getCachedAnswer('单位是米吗')).toBeNull();
  });
});
