/**
 * wsPlugin - 实时数据源（WebSocket）
 *
 * ★ 实现（S1-4）：把 `binding.endpoint` 交给中立层 `getBindingWsClient`：
 *   - endpoint 形如 `/api/v1/dashboard/ws?datasource_id=xxx`（相对路径自动转 ws://）
 *   - 客户端按 URL 复用连接、自动重连与心跳、闲置自动关闭（无泄漏）
 *   - 有帧则立即返回；无帧最多等 4s，超时抛错 → `resolveBinding` 自动降级 mock（永不白屏）
 *
 * ★ 返回 `frame.raw ?? frame.data`：raw 是未映射的原始负载，
 *   交由 `resolveBinding` 统一按 `binding.fields` 的 JSON 路径解析（与 rest 语义一致）。
 *
 * @date 2026-09-11（S1 数据管道 · 实时）
 */
import { getBindingWsClient } from '../../../../../core/ws/bindingWsClient';
import type { AnnotationBinding } from '../../types/ModelAnnotationTypes';
import type { DatasourcePlugin, ResolveContext } from '../types';

export const wsPlugin: DatasourcePlugin = {
  source: 'ws',
  // ws 由服务端推送驱动；Hook 仍按 interval 取「最新缓存帧」，故此处标 false 仅作语义说明
  supportsPolling: false,
  async resolve(binding: AnnotationBinding, _ctx: ResolveContext, signal?: AbortSignal) {
    if (!binding.endpoint) throw new Error('ws binding 缺少 endpoint');

    const client = getBindingWsClient(binding.endpoint);
    if (!client) throw new Error('ws endpoint 无效');

    // ★ 透传 AbortSignal：组件卸载/切换选中即中止等待（不必干等首帧超时）
    const frame = await client.getFrame(undefined, signal);
    return frame.raw ?? frame.data ?? {};
  },
};
