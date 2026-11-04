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

// ★★ 2026-11-04（LOD 大模型卡顿治理）：打点请求必须可整体关闭 + 限流。
//   现状：后端"scope 未开启则不记录"，但**请求照发**——showcase 每次揭幕/遥测/转发
//   都会 POST 一次 0.3KB，实测 Network 里成百上千条 push 与 webp 分块抢连接，拖慢流式加载。
//   关闭方式：URL 带 ?dbg=0，或 localStorage.wb_debug_push='0'（运维/访客侧都生效）。
//   限流：任意 60s 窗口最多 120 条，超出直接丢弃（宁可少打点，不影响业务）。
const PUSH_OFF = (() => {
  try {
    if (typeof location !== 'undefined' && /[?&]dbg=0(?:[&#]|$)/.test(location.search)) return true;
    return localStorage.getItem('wb_debug_push') === '0';
  } catch {
    return false;
  }
})();
let _winStart = 0;
let _winCount = 0;

export function debugPush(
  scope: string,
  message: string,
  fields?: Record<string, unknown>,
  level: 'debug' | 'info' | 'warn' | 'error' = 'info',
): void {
  if (PUSH_OFF) return;                                   // ★ 全局关闭（?dbg=0 / localStorage）
  try {
    const now = Date.now();
    if (now - _winStart > 60000) { _winStart = now; _winCount = 0; }
    if (++_winCount > 120) return;                        // ★ 每分钟最多 120 条，防洪泛抢连接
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
