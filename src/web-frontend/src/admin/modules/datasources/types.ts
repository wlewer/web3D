/**
 * 数据源管理 - 类型定义
 *
 * ★ 字段大小写铁律（见 engine-field-naming 规则）：
 *   - 本模块经 `axiosInstance` 取数 → 响应拦截器已 snake→camel → **读 camelCase**
 *   - 请求体（POST/PUT body）→ **写 snake_case**（后端契约）
 */

export type DatasourceType = 'rest' | 'ws' | 'db' | 'excel';

/** 数据源记录（响应，camelCase） */
export interface DatasourceRecord {
  id: string;
  name: string;
  type: DatasourceType;
  /** 脱敏后的连接配置（密钥字段为 ***） */
  config: Record<string, unknown>;
  /** 是否含密钥字段（前端只显示「已配置」，不见明文） */
  hasSecret: boolean;
  refreshInterval?: number | null;
  isActive: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/** 连接测试结果 */
export interface DatasourceTestResult {
  ok: boolean;
  type: string;
  latencyMs?: number | null;
  statusCode?: number | null;
  sample?: string | null;
  error?: string | null;
}

/** 新建/编辑表单值（UI 层，非后端契约） */
export interface DatasourceFormValue {
  name: string;
  type: DatasourceType;
  /** REST/WS 端点 */
  endpoint: string;
  /** REST 方法 */
  method?: string;
  /** 附加请求头（JSON 文本） */
  headersText?: string;
  /** 鉴权令牌（明文只在提交时上行；编辑留空 = 保留原值） */
  token?: string;
  refreshInterval?: number;
}
