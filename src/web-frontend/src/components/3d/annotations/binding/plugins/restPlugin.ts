/**
 * restPlugin - 真实 REST 数据源
 *
 * ★ 2026-08-24（S1 可移植层）：地址统一走 `getAnnotationApiAdapter().fetchBinding`（默认 buildApiUrl；
 *   独立项目可替换 adapter，插件零改动）。
 * ★ 支持 AbortSignal：组件卸载 / 切换选中即中断（本项目 P0 fetch 纪律）。
 *
 * @date 2026-08-23
 */
import { getAnnotationApiAdapter } from '../../api/annotationAdapter';
import type { AnnotationBinding } from '../../types/ModelAnnotationTypes';
import type { DatasourcePlugin, ResolveContext } from '../types';

export const restPlugin: DatasourcePlugin = {
  source: 'rest',
  supportsPolling: true,
  async resolve(binding: AnnotationBinding, _ctx: ResolveContext, signal?: AbortSignal) {
    if (!binding.endpoint) throw new Error('rest binding 缺少 endpoint');
    const payload = await getAnnotationApiAdapter().fetchBinding(binding.endpoint, { signal });
    return unwrapFrame(payload);
  },
};

/**
 * 统一数据帧信封 `{data, raw, ...}` → 取 `raw`（未映射负载）。
 * 目的：绑定 `/api/v1/dashboard/frames` 时，`binding.fields` 可直接写 `env.temperature`，
 * 无需前缀 `raw.`；非信封结构的普通接口原样返回（零影响）。
 */
function unwrapFrame(payload: unknown): unknown {
  if (payload && typeof payload === 'object' && 'raw' in payload && 'data' in payload) {
    const env = payload as { raw?: unknown; data?: unknown };
    return env.raw ?? env.data;
  }
  return payload;
}
