/* poster-guard：加载未完成前不撤海报（彻底避免"黑洞"露出）
 * ---------------------------------------------------------------------------
 * 背景：官方 viewer 在 `loaded:changed`（首批内容就绪）就隐藏海报，
 *       但对移动端大资产来说，此时仍有大量分块未到位 → 屏幕露出矩形空洞（黑）。
 * 做法：接管 #poster 的隐藏时机 —— 只有当 `#loadingWrap` 变隐藏（即全量加载完成）
 *       或超过 maxMs 兜底时间，才真正隐藏；期间海报随进度逐渐清晰。
 *
 * 仅在 URL 带 `posterguard=1` 且存在 `poster` 时生效（便于 A/B）。
 */
(function () {
  'use strict';
  try {
    var q = new URLSearchParams(location.search);
    if (q.get('posterguard') !== '1') return;
    if (!q.get('poster')) return;
  } catch (e) { return; }

  var MAX_MS = 20000;      // 兜底：最多挡 20s，避免一直不回真实画面
  var FADE_MS = 700;       // 撤海报时的淡出时长
  var t0 = performance.now();
  var released = false;

  function wrapHidden() {
    var w = document.getElementById('loadingWrap');
    if (!w) return true;
    try {
      var cs = getComputedStyle(w);
      return cs.display === 'none' || cs.opacity === '0' || cs.visibility === 'hidden' || w.hidden;
    } catch (e) { return true; }
  }

  function release(poster) {
    if (released) return;
    released = true;
    try {
      poster.style.transition = 'opacity ' + FADE_MS + 'ms ease-out';
      poster.style.opacity = '0';
      setTimeout(function () { poster.style.display = 'none'; }, FADE_MS + 60);
    } catch (e) { poster.style.display = 'none'; }
  }

  function tick() {
    var poster = document.getElementById('poster');
    if (!poster) { setTimeout(tick, 120); return; }
    // 抢回显示权：viewer 会把 display 设成 none
    if (!released && poster.style.display === 'none') {
      poster.style.display = 'block';
      poster.style.opacity = '1';
      poster.style.pointerEvents = 'none'; // 海报只做占位，不能拦截鼠标（否则引擎内轨道控制失效）
    }
    if (!released && (wrapHidden() || performance.now() - t0 > MAX_MS)) {
      release(poster);
    }
    if (!released) setTimeout(tick, 120);
  }
  setTimeout(tick, 200);
})();
