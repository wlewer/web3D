/**
 * 后端熔断器（netCircuit）
 * ---------------------------------------------------------------------------
 * 背景（2026-11-12 崩溃排查）：
 *   后端一重启/挂掉，后台几十个接口同时失败（vite 日志里成片的 ECONNREFUSED），
 *   每个失败还会触发错误上报与重试，短时间内形成**请求风暴**，
 *   浏览器渲染进程的 CPU / 内存被打满 → 标签页被回收（RESULT_CODE_KILLED）。
 *
 * 作用：
 *   · 连续 N 次「网络层失败」（拿不到响应）→ 打开熔断，M 毫秒内新请求**立即失败**
 *     （不再发网络请求、不发上报），避免风暴；
 *   · 任何一次成功响应 → 立即复位；
 *   · 白名单（登录/刷新 token/健康检查）不受熔断影响，保证能恢复。
 *
 * 只做"快速失败"，不改变任何成功路径的行为。
 */

const FAIL_THRESHOLD = 6;      // 连续网络失败次数
const OPEN_MS = 8000;          // 熔断保持时长

let consecutiveFailures = 0;
let openUntil = 0;

/** 白名单：这些请求即使熔断也要发（用于恢复与登录） */
const WHITELIST = ['/auth/login', '/auth/refresh', '/auth/logout', '/system/health', '/system/ops/db'];

function isWhitelisted(url?: string): boolean {
  if (!url) return false;
  return WHITELIST.some((w) => url.includes(w));
}

export function isCircuitOpen(url?: string): boolean {
  if (isWhitelisted(url)) return false;
  return Date.now() < openUntil;
}

export function recordSuccess(): void {
  consecutiveFailures = 0;
  openUntil = 0;
}

/** 网络层失败（无 response：断网/后端未启动/被拒） */
export function recordNetworkFailure(): void {
  consecutiveFailures += 1;
  if (consecutiveFailures >= FAIL_THRESHOLD) {
    openUntil = Date.now() + OPEN_MS;
    consecutiveFailures = 0;
    console.warn(`[netCircuit] 后端连续 ${FAIL_THRESHOLD} 次无响应 → 熔断 ${OPEN_MS / 1000}s（请求快速失败，避免请求风暴）`);
  }
}

/** 业务错误（有 response，如 4xx/5xx）不算网络故障，但要清零网络失败计数 */
export function recordHttpResponse(): void {
  consecutiveFailures = 0;
}

export function circuitRemainMs(): number {
  return Math.max(0, openUntil - Date.now());
}
