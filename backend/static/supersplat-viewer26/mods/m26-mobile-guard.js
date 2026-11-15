/**
 * m26-mobile-guard.js —— **H5 链专用**的手机端观赏守卫（2026-10-05）
 *
 * ── 为什么要有这个模块（不是重复造轮子）─────────────────────────────────────
 *   画质自适应（`__wbPerfQ`）此前**只存在于 Capacitor 壳** `www/viewer.html`，
 *   而「手机浏览器直接访问 /showcase」这条 H5 链走的是 `index.html`，壳不同、
 *   治理也就整块缺席。实测后果：
 *     · H5 手机端 canvas 恒为 **540×1036**（半档，`performanceMode` 默认取
 *       `platform.mobile = true`，经 apply() 的 0.5 系数砍半）；
 *     · 全档 1080×2072 其实是**可达**的（引擎原生 performanceMode 开关有效，
 *       取证脚本 D5 已验证 540→1080），但开关在引擎原生 UI 里，而 H5 的 iframe
 *       带 `noui=true` ⇒ UI 隐藏 ⇒ **真实用户永远点不到**，画质被锁死在半档。
 *   ⇒ 本模块把「终态后自动升档 + 掉帧回落 + 上下文丢失恢复」搬进 H5 链。
 *
 * ── 职责边界（刻意做窄，避免与壳重复）───────────────────────────────────────
 *   · 只在**移动端**（触屏 / 小屏）生效；桌面直接不装；
 *   · 只在**H5 链**生效：Capacitor 壳（`viewer.html`）自带治理 ⇒ 检测后**让位**，
 *     两份治理并存会互相拉扯（一个升一个降，画面反复抖）；
 *   · 不改任何渲染逻辑，只按既有开关（引擎原生 performanceMode）做决策。
 *
 * ── 纪律 ────────────────────────────────────────────────────────────────────
 *   · 升档必须等**终态**（`__wbPhase.phase==='L4'` 或 reveal 到底）再静置 1.2s：
 *     加载期升档会把本就吃紧的带宽/算力抢走，反而更慢（与 m18 自动压缩同源）。
 *   · FPS 采样在 `document.hidden` 时**必须中止**：后台 rAF 被节流到近 0 FPS，
 *     拿它判"设备跑不动"会把切后台误判成降档理由 ⇒ 永久降画质（既有红线）。
 *   · 上下文丢失必须 `preventDefault()`，否则浏览器不会发 restored ⇒ 永久黑屏；
 *     restored 后 reload 并计数，≥3 次停止重载防死循环。
 */
(function () {
    'use strict';

    var TAG = '[wb:mobile-guard]';
    if (window.__wbMobileGuard) return;
    window.__wbMobileGuard = { installed: false, reason: '', upgrades: 0, downgrades: 0 };

    // ── ① 让位判定：Capacitor 壳自己有一整套治理，重复装会互相拉扯 ────────────
    //   `__wbPerfQ` 是 viewer.html 治理的运行时标记；再加一道 pathname 兜底
    //   （万一模块执行早于壳脚本，`__wbPerfQ` 还没建立，仅靠它会误装）。
    try {
        if (window.__wbPerfQ || /viewer\.html/i.test(location.pathname || '')) {
            window.__wbMobileGuard.reason = 'capacitor-shell';
            console.log(TAG + ' ⓘ Capacitor 壳已有治理，本模块让位');
            return;
        }
    } catch (e) { /* 隐私模式下 location 不可读 ⇒ 继续按 H5 处理 */ }

    // ── ② 移动端判定（与 m24 面板形态同源口径）────────────────────────────────
    var isMobile = false;
    try {
        isMobile = (window.matchMedia && (matchMedia('(pointer:coarse)').matches || matchMedia('(hover:none)').matches))
            || Math.min(window.innerWidth, window.innerHeight) <= 640;
    } catch (e) { isMobile = window.innerWidth <= 640; }
    if (!isMobile) {
        window.__wbMobileGuard.reason = 'desktop';
        return;
    }

    // 低于此值视为跑不动（与 Capacitor 侧同口径）。
    // ★ 可被 `window.__WB_MOBILE_GUARD_MIN_FPS` 覆盖：取证脚本跑在 swiftshader 软渲染下
    //   只有 ~10FPS，会（正确地）触发回落，导致「升档」永远观察不到 ⇒ 取证时把它调低
    //   （等价于替身真机 GPU）。产品默认仍是 24。
    var MIN_FPS = (typeof window.__WB_MOBILE_GUARD_MIN_FPS === 'number' && window.__WB_MOBILE_GUARD_MIN_FPS > 0)
        ? window.__WB_MOBILE_GUARD_MIN_FPS : 24;
    var IDLE_MS = 1200;        // 终态后静置多久才升档（避开刚到底还在出帧的抖动）

    var upgraded = false;
    var downgraded = false;
    var lowHits = 0;
    var termSince = 0;
    var sampling = false;
    // ★ 2026-10-21 手机端「中间黑屏」加固：
    //   skipUpgrade   = 半档基线 FPS 不足，判定无余量 ⇒ 永不升档
    //   flipsDisabled = 已发生过上下文丢失 ⇒ 升档是压垮 GPU 的触发器，禁用
    var skipUpgrade = false;
    var flipsDisabled = false;
    // 升档所需的「半档基线余量」：低于此值说明半档都吃力，升档必压爆（真机实测标定）
    var UPGRADE_MIN_FPS = (typeof window.__WB_MOBILE_GUARD_UP_FPS === 'number' && window.__WB_MOBILE_GUARD_UP_FPS > 0)
        ? window.__WB_MOBILE_GUARD_UP_FPS : 40;

    function canvasEl() {
        return document.getElementById('application-canvas') || document.querySelector('canvas');
    }

    /** 终态：四层走完（L4）或显形到底。升档前必须到此，否则抢加载期资源。 */
    function terminal() {
        try {
            var p = window.__wbPhase;
            if (p && p.phase === 'L4') return true;
            var r = window.__wbReveal && window.__wbReveal.state ? window.__wbReveal.state() : null;
            if (r && r.done === true && r.count > 0 && r.revealK >= r.count) return true;
        } catch (e) { /* ignore */ }
        return false;
    }

    /**
     * 拨动引擎原生 performanceMode 开关。
     * ★ noui=true 时 UI 是隐藏的，但元素仍在 DOM 里且 JS click 依然生效
     *   （引擎监听的是元素事件，与可见性无关）——这正是本模块的立足点。
     */
    function flip() {
        var el = document.getElementById('performanceModeCheck') || document.getElementById('performanceModeRow');
        if (!el) return false;
        try { el.click(); return true; } catch (e) { return false; }
    }

    /** FPS 采样（1s 窗口；后台/采样中直接跳过） */
    function sampleFps(cb) {
        if (sampling || document.hidden) return;
        sampling = true;
        var n = 0;
        var t0 = (performance && performance.now) ? performance.now() : Date.now();
        function step() {
            // 采样途中切后台 ⇒ 立即作废，绝不拿节流后的数字当"设备跑不动"
            if (document.hidden) { sampling = false; return; }
            n++;
            var t1 = (performance && performance.now) ? performance.now() : Date.now();
            if (t1 - t0 < 1000) requestAnimationFrame(step);
            else { sampling = false; cb(n / ((t1 - t0) / 1000)); }
        }
        requestAnimationFrame(step);
    }

    // ── ③ 主循环：升档 / 回落 ────────────────────────────────────────────────
    setInterval(function () {
        if (downgraded) return;
        if (!upgraded) {
            if (skipUpgrade || flipsDisabled) return;
            if (terminal()) {
                if (!termSince) termSince = Date.now();
                if (Date.now() - termSince >= IDLE_MS) {
                    // ★ 升档 = 分辨率翻倍（540→1080 宽、1169→2338 高，像素量 ×4）。真机 GPU
                    //   扛不住就直接上下文丢失 ⇒ 本模块 reload ⇒ 用户看到「中间黑屏」
                    //   （反复丢失还会停掉重载 ⇒ 永久黑）。⇒ 升档前先测**当前半档基线 FPS**：
                    //   半档都跑不满 UPGRADE_MIN_FPS 说明没有余量，宁可保持半档可用，绝不升。
                    sampleFps(function (fps) {
                        if (skipUpgrade || flipsDisabled || upgraded) return;
                        if (fps < UPGRADE_MIN_FPS) {
                            skipUpgrade = true;
                            console.log(TAG + ' ⓘ 半档基线仅 ' + fps.toFixed(1) + ' FPS（< ' + UPGRADE_MIN_FPS + '）⇒ 无余量，保持半档不升（避免升档压爆 GPU 黑屏）');
                            return;
                        }
                        if (flip()) {
                            upgraded = true;
                            window.__wbMobileGuard.upgrades++;
                            console.log(TAG + ' ↑ 半档基线 ' + fps.toFixed(1) + ' FPS 有余量 ⇒ 升到全画质档');
                        }
                    });
                }
            } else {
                termSince = 0;
            }
            return;
        }
        // 已升档 ⇒ 观察是否扛得住
        sampleFps(function (fps) {
            if (fps < MIN_FPS) {
                lowHits++;
                if (lowHits >= 2) {
                    downgraded = true;
                    window.__wbMobileGuard.downgrades++;
                    flip();
                    console.log(TAG + ' ↓ 连续掉帧（' + fps.toFixed(1) + ' FPS），回落半档并不再升');
                }
            } else {
                lowHits = 0;
            }
        });
    }, 2000);

    // ── ④ WebGL 上下文丢失：移动端高频，原零处理 = 永久黑屏 ──────────────────
    var LOST_KEY = 'wb:ctxlost';
    function lostCount() {
        try { return parseInt(sessionStorage.getItem(LOST_KEY) || '0', 10) || 0; } catch (e) { return 0; }
    }
    function bumpLost() {
        try { sessionStorage.setItem(LOST_KEY, String(lostCount() + 1)); } catch (e) { /* ignore */ }
    }
    /**
     * ★ 防黑屏背板（2026-10-21）：上下文丢失/重载期间 canvas 是全黑的，用户看到「中间黑屏」。
     *   ⇒ 丢失瞬间铺一层与引擎底色一致的深色背板（不遮挡后续恢复，restored 后移除），
     *     让「黑屏」变成「短暂深色过渡」，观感上不再是死黑。
     */
    var backdropEl = null;
    function showBackdrop() {
        try {
            if (backdropEl) return;
            var host = document.getElementById('loadingWrap') || document.querySelector('.pcui-overlay') || document.body;
            backdropEl = document.createElement('div');
            backdropEl.setAttribute('data-wb-backdrop', '1');
            backdropEl.style.cssText = 'position:fixed;inset:0;z-index:9998;background:radial-gradient(circle at 50% 35%, #1a1f3a 0%, #0b0d17 100%);'
                + 'display:flex;align-items:center;justify-content:center;color:#9aa3b2;font:13px/1.6 system-ui,-apple-system,sans-serif;';
            backdropEl.textContent = '渲染上下文恢复中…';
            host.appendChild(backdropEl);
        } catch (e) { /* ignore */ }
    }
    function hideBackdrop() {
        try { if (backdropEl && backdropEl.parentNode) backdropEl.parentNode.removeChild(backdropEl); } catch (e) { /* ignore */ }
        backdropEl = null;
    }

    function attachContextGuard() {
        var c = canvasEl();
        if (!c) return false;
        c.addEventListener('webglcontextlost', function (e) {
            // ★ 必须 preventDefault：否则浏览器不会派发 restored ⇒ 一次性黑屏
            e.preventDefault();
            bumpLost();
            // ★ 2026-10-21：丢过上下文 = 证明该机 GPU 扛不住当前负载 ⇒ 禁用后续升档
            //   （升档正是压垮它的触发器），并保持海报背板不黑屏（见下方 showBackdrop）。
            flipsDisabled = true;
            showBackdrop();
            console.log(TAG + ' ⚠ 上下文丢失（第 ' + lostCount() + ' 次）⇒ 已禁用升档 + 显示背板防黑屏');
        }, false);
        c.addEventListener('webglcontextrestored', function () {
            // 补丁是初始化期一次性钩挂 ⇒ 恢复后只能重载重建；次数过多则放弃（防死循环）
            if (lostCount() >= 3) {
                console.log(TAG + ' ⚠ 上下文反复丢失，停止自动重载');
                return;
            }
            hideBackdrop();
            console.log(TAG + ' ↻ 上下文恢复，重载重建');
            try { location.reload(); } catch (e) { /* ignore */ }
        }, false);
        return true;
    }

    // canvas 由引擎异步创建 ⇒ 轮询挂载（最多约 10s）
    var tries = 0;
    var t = setInterval(function () {
        if (attachContextGuard()) { clearInterval(t); return; }
        if (++tries > 20) clearInterval(t);
    }, 500);

    // ★ 运行时调阈接口（取证/调优用）：把阈值抬到不可能达到的值即可观察「回落」是否真工作
    window.__wbMobileGuard.setMinFps = function (n) {
        if (typeof n === 'number' && n > 0) { MIN_FPS = n; lowHits = 0; }
        return MIN_FPS;
    };
    window.__wbMobileGuard.minFps = function () { return MIN_FPS; };

    window.__wbMobileGuard.installed = true;
    window.__wbMobileGuard.reason = 'h5-mobile';
    console.log(TAG + ' ✅ H5 手机端守卫已装（终态升档 / 掉帧回落 / 上下文恢复）');
})();
