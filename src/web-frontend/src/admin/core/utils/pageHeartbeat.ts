/**
 * pageHeartbeat —— 前端页面心跳（用于检测渲染进程崩溃）
 * ------------------------------------------------------------------
 * 为什么需要：页面被 OOM/GPU 驱动杀掉（RESULT_CODE_KILLED）时，window.onerror 完全没有机会执行，
 * 现有异常采集会漏掉这类"整页没了"的崩溃。心跳 + 正常离开标记可以把这类事件变成可巡检的数据：
 *   · 每 15s POST /system/page/heartbeat（记录 route/最后在线）
 *   · pagehide/beforeunload 时 POST /system/page/leave（clean_exit=1）
 *   · 后端巡检发现 clean_exit=0 且 3 分钟无心跳 → 疑似崩溃
 * 失败静默，绝不影响页面。
 */

const BEAT_MS = 15000;

/** 自动化探针（Playwright）会话：UA 带 Headless 或 URL 带 ?probe=1 时不上报为"真实用户" */
function isProbe(): boolean {
  try {
    return /HeadlessChrome|Playwright/.test(navigator.userAgent)
      || (navigator as any).webdriver === true
      || new URLSearchParams(window.location.search).has('probe');
  } catch {
    return false;
  }
}

/** 崩溃取证：JS 堆大小 + 标签可见性 + canvas 数（≈WebGL 上下文数；只数不新建，避免额外占显存） */
function snapshot() {
  const mem = (performance as any).memory;
  return {
    heap_mb: mem?.usedJSHeapSize ? +(mem.usedJSHeapSize / 1048576).toFixed(1) : undefined,
    visibility: document.visibilityState,
    gl_ctx: document.getElementsByTagName('canvas').length,
  };
}

function sessionId(): string {
  try {
    const key = 'page-session-id';
    const stored = sessionStorage.getItem(key);
    if (stored) return stored;
    const sid = (window.crypto as any)?.randomUUID?.() || `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(key, sid);
    return sid;
  } catch {
    return `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function startPageHeartbeat(): () => void {
  if (typeof window === 'undefined') return () => {};
  const sid = sessionId();
  const probe = isProbe();
  const post = (path: string) => {
    try {
      const token = localStorage.getItem('access_token');
      if (!token) return;
      const snap = path === 'heartbeat' ? snapshot() : {};
      void fetch(`/api/v1/system/page/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          session_id: sid,
          route: `${window.location.pathname}${window.location.search}`,
          probe,
          webdriver: (navigator as any).webdriver === true,
          ...snap,
        }),
        keepalive: true,
      }).catch(() => { /* 心跳失败不影响页面 */ });
    } catch { /* 忽略 */ }
  };
  post('heartbeat');
  // 标签被隐藏/切回时立刻打一次（隐藏标签最容易被 Chrome 内存回收或被"加速"结束，留个时间点好对账）
  const onVis = () => post('heartbeat');
  document.addEventListener('visibilitychange', onVis);
  const timer = window.setInterval(() => post('heartbeat'), BEAT_MS);
  const onLeave = () => post('leave');
  window.addEventListener('pagehide', onLeave);
  window.addEventListener('beforeunload', onLeave);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('pagehide', onLeave);
    window.removeEventListener('beforeunload', onLeave);
  };
}
