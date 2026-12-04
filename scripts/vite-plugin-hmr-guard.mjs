/**
 * Vite dev 插件：HMR 自愈 + 渲染进程内存护栏（只在 dev 生效）
 * ---------------------------------------------------------------------------
 * 为什么需要（2026-11-12 实测崩溃链路）：
 *   Windows 事件日志里出现 `RADAR_PRE_LEAK_64`（chrome-headless-shell）+ 无资源耗尽事件，
 *   同时本机内存 73%；崩溃多发生在"另一个代理正在改代码"的时段——
 *   同一时刻大量文件被保存，Vite 推的是**半成品模块**（语法/类型还没就绪），
 *   前端拿着半截模块图继续跑（React Fast Refresh 反复重试），渲染进程内存持续上涨，
 *   最终被 Chrome 按内存压力回收 →「喔唷，崩溃啦（RESULT_CODE_KILLED）」。
 *
 * 这里做两件"稳"的事，都不碰业务逻辑：
 *   ① HMR 失败自愈：出现 Vite 错误浮层（vite-error-overlay）时，**整页重载一次**
 *      （10s 内不重复、1 分钟最多 3 次），把半成品模块图整个丢掉，避免脏状态累积；
 *   ② 内存护栏：每 10s 读 performance.memory；**不在页面上显示任何提示**
 *      （2026-11-22 用户裁决：前端界面不允许提示，告警归后台仪表盘/巡检）。
 *      只在连续 60s 超 1.3GB 时静默自愈重载一次，避免 Chrome 直接回收渲染进程。
 *
 * 只在 `apply: 'serve'`（dev）注入；生产构建完全不受影响。
 */

const CLIENT = String.raw`
(() => {
  const KEY = 'web3d-hmr-guard';
  const guard = (window.__hmrGuard = { reloads: [], lastReason: '' });
  // ★ 2026-11-14：探针/E2E 会话不做内存自动重载（否则跑一半被页面自己 reload，测试直接断）
  const IS_PROBE = (() => {
    try {
      if (navigator.webdriver === true) return true;
      if (/HeadlessChrome|Playwright|Headless/i.test(navigator.userAgent || '')) return true;
      if (new URLSearchParams(location.search).has('probe')) return true;
      if (localStorage.getItem('web3d:probe') === '1') return true;
    } catch (e) {}
    return false;
  })();
  guard.probe = IS_PROBE;
  const now = () => Date.now();
  const recent = (windowMs) => guard.reloads.filter((t) => now() - t < windowMs).length;

  function reloadOnce(reason) {
    // 10s 内不重复；1 分钟最多 3 次（防止"改一处 → 重载 → 又报错"打转）
    if (recent(10000) > 0) return false;
    if (recent(60000) >= 3) {
      console.warn('[hmr-guard] 1 分钟内已重载 3 次，暂停自愈，请先修掉编译错误', reason);
      return false;
    }
    guard.reloads.push(now());
    guard.lastReason = reason;
    try { sessionStorage.setItem(KEY + ':last', reason); sessionStorage.setItem(KEY + ':at', String(now())); } catch (e) {}
    console.warn('[hmr-guard] ' + reason + ' → 整页重载（丢弃半成品模块）');
    setTimeout(() => location.reload(), 300);
    return true;
  }

  // ── ① HMR 错误浮层 → 自愈 ─────────────────────────────────────────────
  // Vite 在 transform/HMR 失败时插入 <vite-error-overlay>；用 MutationObserver 监听，
  // 不依赖 Vite 内部事件名（跨版本更稳）。
  const onOverlay = () => {
    if (!document.querySelector('vite-error-overlay')) return;
    setTimeout(() => reloadOnce('检测到 HMR 编译错误（半成品模块）'), 3000);
  };
  new MutationObserver(onOverlay).observe(document.documentElement, { childList: true, subtree: true });

  // 兜底：上一次会话是"被自愈重载"的，记一笔，便于排查是谁把页面搞崩
  try {
    const at = Number(sessionStorage.getItem(KEY + ':at') || 0);
    if (at && now() - at < 60000) {
      console.info('[hmr-guard] 上一轮自愈重载原因：' + sessionStorage.getItem(KEY + ':last'));
    }
  } catch (e) {}

  // ── ② 渲染进程内存护栏（无任何页面提示）──────────────────────────────
  //   用户裁决（2026-11-22）：前端界面不允许出现提示条/按钮；内存告警统一由后台仪表盘负责。
  //   这里只保留硬阈值持续 60s 的静默自愈重载，避免 dev 下渲染进程被 Chrome 回收。
  const LIMIT_HARD = 1300 * 1024 * 1024;
  if (IS_PROBE) { return; }                // 探针：整段跳过（不自愈）
  let overSince = 0;
  setInterval(() => {
    const mem = performance.memory;
    if (!mem) return;
    const used = mem.usedJSHeapSize || 0;
    if (used >= LIMIT_HARD) {
      if (!overSince) overSince = now();
      if (now() - overSince > 60000) {
        overSince = 0;
        reloadOnce('JS 堆连续 60s 超过 1.3GB（内存护栏）');
      }
    } else {
      overSince = 0;
    }
  }, 10000);
})();
`;

export function hmrGuardPlugin() {
  return {
    name: 'web3d-hmr-guard',
    apply: 'serve',
    transformIndexHtml: {
      order: 'post',
      handler() {
        return [{ tag: 'script', children: CLIENT, injectTo: 'body' }];
      },
    },
  };
}
