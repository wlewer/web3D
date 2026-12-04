/**
 * 后台内存护栏（memory-guard）
 * ---------------------------------------------------------------------------
 * 背景：`RESULT_CODE_KILLED` 多为渲染进程内存耗尽被回收。长时间开着后台、
 *       反复切换路由（尤其内嵌 3D 编辑器 / 大表格）会持续累积内存与事件监听器，
 *       到临界点浏览器直接杀掉标签页 —— 表现为"喔唷，崩溃啦"。
 *
 * ★ 2026-11-22 用户裁决：前端界面不再出现任何内存提示条/按钮。
 *   本模块只保留采样与控制台留痕（仅 /admin，供开发排障）；告警统一由后台仪表盘/巡检消费
 *   （pageHeartbeat 已每 15s 上报 heap_mb）。不做任何 DOM 注入，不阻塞业务。
 */

type MemInfo = { usedJSHeapSize: number; jsHeapSizeLimit: number };

const WARN_MB = 1400;  // 告警线（3D 场景天然占用高，800MB 太敏感）
const DANGER_MB = 2000; // 危险线
const INTERVAL_MS = 15000;

let warned = false;
let dangerShown = false;

function readMem(): MemInfo | null {
  const perf = performance as Performance & { memory?: MemInfo };
  return perf.memory ?? null;
}

/** 只在后台路由下提示：展示页/画廊页（含 3D iframe）不弹，避免误扰与误判 */
function onlyAdminPath(): boolean {
  try { return location.pathname.startsWith('/admin'); } catch { return false; }
}

/** 仅在控制台留痕（非用户界面）；真正的告警走后台仪表盘/巡检 */
function warnToConsole(kind: 'warn' | 'danger', usedMB: number) {
  try {
    console.warn(`[mem-guard] ${kind === 'danger' ? '危险' : '偏高'}：JS 堆约 ${usedMB}MB`
      + '（仅日志；用户界面不提示，告警见后台仪表盘）');
  } catch { /* ignore */ }
}

export function startMemoryGuard() {
  if (typeof window === 'undefined') return;
  // ★ 2026-11-14：探针/E2E 会话不启用页内提示（顶部横幅会遮挡并拦截点击，且无意义）
  try {
    if ((navigator as any).webdriver === true) return;
    if (/HeadlessChrome|Playwright|Headless/i.test(navigator.userAgent || '')) return;
    if (new URLSearchParams(window.location.search).has('probe')) return;
  } catch { /* ignore */ }
  if (!readMem()) return; // 非 Chrome / 不支持 performance.memory 时静默退出
  const tick = () => {
    if (!onlyAdminPath()) { warned = false; dangerShown = false; return; }
    const m = readMem();
    if (!m) return;
    const usedMB = Math.round(m.usedJSHeapSize / 1048576);
    if (usedMB >= DANGER_MB && !dangerShown) {
      dangerShown = true;
      warnToConsole('danger', usedMB);
    } else if (usedMB >= WARN_MB && !warned && !dangerShown) {
      warned = true;
      warnToConsole('warn', usedMB);
    }
    // 内存回落后允许再次提示（例如用户刷新后）
    if (usedMB < WARN_MB * 0.7) { warned = false; dangerShown = false; }
  };
  window.setInterval(tick, INTERVAL_MS);
  window.setTimeout(tick, 3000);
}
