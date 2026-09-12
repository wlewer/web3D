/**
 * datasourceRegistry - 数据源插件注册表（单例）
 *
 * 新增数据源 = registerDatasource(plugin)，调用方零改动（插件化核心）。
 * 内置注册 mock / rest；ws 为 Phase 3 占位。
 *
 * @date 2026-08-23
 */
import type { DatasourcePlugin } from './types';
import { mockPlugin } from './plugins/mockPlugin';
import { restPlugin } from './plugins/restPlugin';
import { wsPlugin } from './plugins/wsPlugin';

const registry = new Map<string, DatasourcePlugin>();

export function registerDatasource(p: DatasourcePlugin): void {
  registry.set(p.source, p);
}

export function getDatasource(source: string): DatasourcePlugin | undefined {
  return registry.get(source);
}

// 内置数据源注册
registerDatasource(mockPlugin);
registerDatasource(restPlugin);
// ★ S1-4：实时数据源（endpoint 形如 /api/v1/dashboard/ws?datasource_id=xxx）
registerDatasource(wsPlugin);
