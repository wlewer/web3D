/**
 * 后台内存护栏（memory-guard）
 * ---------------------------------------------------------------------------
 * 背景：`RESULT_CODE_KILLED` 多为渲染进程内存耗尽被回收。长时间开着后台、
 *       反复切换路由（尤其内嵌 3D 编辑器 / 大表格）会持续累积内存与事件监听器，
 *       到临界点浏览器直接杀掉标签页 —— 表现为"喔唷，崩溃啦"。
 *
 * 作用：每 15s 采样一次（仅 Chrome 支持 performance.memory）：
 *   · 超过告警线 → 顶部一次性提示"建议刷新"
 *   · 超过危险线 → 提供"立即刷新"按钮（由用户决定，绝不自动刷新）
 * 仅提示，不阻塞任何功能，不影响业务逻辑。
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

function removeBanner(): void {
  try { document.getElementById('mem-guard-banner')?.remove(); } catch { /* ignore */ }
}

function banner(kind: 'warn' | 'danger', usedMB: number) {
  try {
    if (document.getElementById('mem-guard-banner')) return;
    const el = document.createElement('div');
    el.id = 'mem-guard-banner';
    el.style.cssText = [
      'position:fixed', 'left:50%', 'transform:translateX(-50%)', 'top:12px', 'z-index:99999',
      'display:flex', 'align-items:center', 'gap:10px',
      'padding:8px 14px', 'border-radius:999px', 'font:13px/1.4 system-ui,sans-serif',
      'box-shadow:0 6px 24px rgba(0,0,0,.18)',
      kind === 'danger'
        ? 'background:#fff1f0;color:#a8071a;border:1px solid #ffa39e'
        : 'background:#fffbe6;color:#874d00;border:1px solid #ffe58f',
    ].join(';');
    el.innerHTML =
      `<span>${kind === 'danger' ? '⚠️ 后台内存偏高' : '💡 后台内存偏高'}：当前约 ${usedMB} MB，继续操作可能崩溃。</span>` +
      `<button id="mem-guard-reload" style="border:0;border-radius:999px;padding:4px 12px;cursor:pointer;background:${kind === 'danger' ? '#cf1322' : '#faad14'};color:#fff;font-weight:600">立即刷新</button>` +
      `<button id="mem-guard-close" style="border:0;background:transparent;cursor:pointer;color:inherit;opacity:.6">✕</button>`;
    document.body.appendChild(el);
    el.querySelector('#mem-guard-reload')?.addEventListener('click', () => location.reload());
    el.querySelector('#mem-guard-close')?.addEventListener('click', () => el.remove());
  } catch { /* 忽略：护栏不能影响主流程 */ }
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
    if (!onlyAdminPath()) { removeBanner(); warned = false; dangerShown = false; return; }
    const m = readMem();
    if (!m) return;
    const usedMB = Math.round(m.usedJSHeapSize / 1048576);
    if (usedMB >= DANGER_MB && !dangerShown) {
      dangerShown = true;
      banner('danger', usedMB);
    } else if (usedMB >= WARN_MB && !warned && !dangerShown) {
      warned = true;
      banner('warn', usedMB);
    }
    // 内存回落后允许再次提示（例如用户刷新后）
    if (usedMB < WARN_MB * 0.7) { warned = false; dangerShown = false; }
  };
  window.setInterval(tick, INTERVAL_MS);
  window.setTimeout(tick, 3000);
}
