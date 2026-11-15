/**
 * 探针会话判定（前端统一真源）
 * ------------------------------------------------------------------
 * 用于：心跳上报 probe、页内内存/自愈守卫跳过、E2E 测试不被自家监控打断。
 * 判据：navigator.webdriver / UA(HeadlessChrome|Playwright|Headless) / ?probe=1 / localStorage 覆盖。
 */
export function isProbeSession(): boolean {
  try {
    if ((navigator as any).webdriver === true) return true;
    const ua = navigator.userAgent || '';
    if (/HeadlessChrome|Playwright|Headless/i.test(ua)) return true;
    if (new URLSearchParams(window.location.search).has('probe')) return true;
    if (localStorage.getItem('web3d:probe') === '1') return true;
  } catch {
    /* 探测失败按"人工"处理（宁可多提示，不误关真实用户的护栏） */
  }
  return false;
}
