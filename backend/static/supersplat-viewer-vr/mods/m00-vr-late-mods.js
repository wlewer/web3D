/* VR_FORK_LATE_MODS — 实验性：首帧后再加载部分 mod（**默认关闭**）
 * 现状：2026-11 实测，把 m11-xr/m24-fx-panel 等移出同步列表会导致白屏
 *      （隐藏依赖：内联脚本直接调用 initXr() 等，splash 隐藏也依赖部分 mod）。
 *       因此本方案**默认不启用**，仅在 ?late=1 时实验。
 * 保留原因：后续若逐个梳理依赖（先给被同步调用的函数加空实现兜底），可再启用。
 */
(function () {
  'use strict';
  var LATE = [];  // ← 默认空：不延后任何 mod（保持与 showcase 一致的行为）
  var EXPERIMENTAL = ['m20-wb-selftest.js', 'm21-wb-trace.js', 'm31-wb-points.js', 'm15-wb-skeleton.js'];

  var u = new URL(location.href);
  var enabled = u.searchParams.get('late') === '1';
  window.__vrForkLate = { enabled: enabled, started: false, files: enabled ? EXPERIMENTAL : [] };
  if (!enabled) return;

  var t0 = performance.now();
  function inject() {
    if (window.__vrForkLate.started) return;
    window.__vrForkLate.started = true;
    window.__vrForkLate.startAt = Math.round(performance.now() - t0);
    var list = EXPERIMENTAL, i = 0;
    (function next() {
      if (i >= list.length) { window.__vrForkLate.loadedAt = Math.round(performance.now() - t0); return; }
      var s = document.createElement('script');
      s.src = './mods/' + list[i] + '?_late=1';
      s.async = false;
      s.onload = s.onerror = function () { i += 1; next(); };
      document.head.appendChild(s);
    })();
  }
  setTimeout(inject, 1500);
})();
