/**
 * dashboardWsPlugin - 看板侧实时数据源（WebSocket）
 *
 * ★ 与标注侧 `components/3d/annotations/binding/plugins/wsPlugin.ts` **同构但代码独立**：
 *   看板模块不 import 3D 标注组件（避免 admin → annotation 反向耦合）。
 *   两侧共用中立层 `core/ws/bindingWsClient`（连接复用/重连/心跳/闲置关闭）。
 *
 * ★ 用法：`block.binding = { source: 'ws', endpoint: '/api/v1/dashboard/ws?datasource_id=xxx', fields: {...} }`
 *   - endpoint 相对路径自动转 ws://（并自动附加 token）
 *   - 无帧最多等 4s → 抛错 → `resolveDashboardBinding` 降级 mock（看板永不白屏）
 *
 * @date 2026-09-11（S1 数据管道 · 实时）
 */
import { getBindingWsClient } from '../../../../core/ws/bindingWsClient';
import type { DashboardBinding } from '../templateAssets';
import type { DashboardDatasource, ResolveContext } from './dashboardBinding';

export const dashboardWsDatasource: DashboardDatasource = {
  source: 'ws',
  // ws 由推送驱动；Hook 仍按 interval 取「最新缓存帧」
  supportsPolling: false,
  async resolve(binding: DashboardBinding, _ctx: ResolveContext, signal?: AbortSignal) {
    if (!binding.endpoint) throw new Error('ws binding 缺少 endpoint');

    const client = getBindingWsClient(binding.endpoint);
    if (!client) throw new Error('ws endpoint 无效');

    // ★ 透传 AbortSignal：区块卸载/重绑即中止等待
    const frame = await client.getFrame(undefined, signal);
    return frame.raw ?? frame.data ?? {};
  },
};
