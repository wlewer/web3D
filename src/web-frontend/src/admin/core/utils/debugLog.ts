import axiosInstance from '../providers/axios';

/**
 * 前端动作打点 → 后端全局 Debug 日志（前缀 `[UI]`，与后端处理落在同一条时间线）。
 *
 * 用途：把"我点了什么"和"后端做了什么"对齐，排查时不用猜顺序。
 * 受后端同一套开关控制（scope 未开启则不记录），失败静默、绝不阻塞交互。
 */
export function debugPush(
  scope: string,
  message: string,
  fields?: Record<string, unknown>,
  level: 'debug' | 'info' | 'warn' | 'error' = 'info',
): void {
  try {
    void axiosInstance
      .post('/settings/debug/push', { scope, message, fields: fields || {}, level })
      .catch(() => { /* 打点失败不影响业务 */ });
  } catch {
    /* 忽略 */
  }
}

export default debugPush;
