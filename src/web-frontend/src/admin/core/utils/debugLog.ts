/**
 * 前端动作打点 → 后端全局 Debug 日志（前缀 `[UI]`，与后端处理落在同一条时间线）。
 *
 * 用途：把"我点了什么"和"后端做了什么"对齐，排查时不用猜顺序。
 * 受后端同一套开关控制（scope 未开启则不记录），失败静默、绝不阻塞交互。
 *
 * ★ 2026-11-02 用原生 fetch，不再复用 admin 的 axios 实例 —— 这不是风格选择，是止血：
 *   该实例的响应拦截器把 401 一律当「登录过期」，会清 token 并 `location.href='/admin/login'`。
 *   打点因此从"旁路观测"变成"能改用户所在页面的动作"：公开入口（showcase 等）的访客没有
 *   token ⇒ 转发 viewer 诊断时 401 ⇒ 人直接被踢到后台登录页，正在跑的揭幕/交互随之销毁。
 *   探针实测：/showcase 点开模型 25s 后页面停在 /admin/login，这就是 #48 两轮"遥测一条不出"
 *   的真身（不是定时器没跑，是宿主页面已经不在了）。
 *   观测通道必须对业务页面零副作用 ⇒ 自己发请求、自己吞错误。
 */

const PUSH_URL = '/api/v1/settings/debug/push';

export function debugPush(
  scope: string,
  message: string,
  fields?: Record<string, unknown>,
  level: 'debug' | 'info' | 'warn' | 'error' = 'info',
): void {
  try {
    const token = localStorage.getItem('access_token');   // 后台页有登录态就带上，公开页没有也照常上报
    void fetch(PUSH_URL, {
      method: 'POST',
      headers: token
        ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
        : { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope, message, fields: fields || {}, level }),
    }).catch(() => { /* 打点失败不影响业务，也绝不跳转 */ });
  } catch {
    /* 忽略 */
  }
}

export default debugPush;
