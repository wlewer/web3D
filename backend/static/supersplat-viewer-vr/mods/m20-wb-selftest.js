/**
 * m20-wb-selftest.js — 四层渐进「真实环境自检器」（2026-10-01）
 * ---------------------------------------------------------------------------------------------
 * 【为什么要有它】
 *   本机（开发机）的浏览器自动化通道全部被安全策略拦截（Playwright 临时目录清理规则 SIGTERM、
 *   agent-browser 守护进程挂起无输出）⇒ 运行时观感验证只能靠人肉截图，反馈慢且不可量化。
 *   而真正的验证恰恰必须发生在**用户真机的真实 GPU**上（SwiftShader/无头环境测不出观感）。
 *   ⇒ 把验证器装进引擎页面：URL 带 `&wbselftest=1`，引擎在渲染循环内自采样、自量化、
 *     自判定，把 L1→L4 全闭环的量化报告直接打在页面 + console 上。截图发回即可验收。
 *
 * 【测什么】（dust-metrics 同口径，阈值与桌面/引擎历史标定一致）
 *   每个采样点：meanLum（亮区均亮）/ grain（颗粒度，MAD 口径）/ sat（彩度%）/
 *   cov（亮区占全画布）/ innerCov（亮区占亮区包围盒）/ phase / revealK / skelScale。
 *   判定：
 *     L1 尘埃 plateau —— grain ≥ 0.32 且 meanLum ∈ [50,130] 且 innerCov ≥ 25（demo 真值 115/31.6/37.6）
 *     L4 终态        —— meanLum ≥ 15（非黑屏）且 skelScale=1（尘埃尺寸已交还）且 done=true
 *     失步哨兵       —— revealK 已满但 skelScale < 0.5（= m18 快进三维度失步 ⇒ 满屏噪点态）
 *
 * 【怎么采样】（★ 铁律：读 WebGL canvas 必须与渲染同任务，否则 preserveDrawingBuffer=false 读到空）
 *   钩 `frameend`（引擎每渲染一帧必发，vendor:50195）→ 在同一任务里 drawImage 缩到 256 宽
 *   → getImageData 量化。每 ~400ms 采一次，done 后再采 1s 收尾，全程 ≤ 75s。
 *
 * 【怎么报告】
 *   console 逐采样一行 + 结论块；window.__wbSelfTest.report() 随时可取；
 *   页面左上角叠一块半透明面板（只在本模式挂载）显示实时相位/指标与最终 PASS/FAIL —— 截图即验收。
 *   ★ fail-soft：任何异常只终止自检，绝不影响渲染本身。
 */
(function () {
    'use strict';

    var TAG = '[wb:selftest]';
    if (!/[?&]wbselftest=1\b/.test(location.search)) return;      // 只在显式开启时运行

    var SAMPLING_MS = 400;
    var MAX_RUN_MS = 75000;
    var TAIL_MS = 1000;

    var samples = [];
    var started = false;
    var finished = false;
    var t0 = 0;
    var lastSampleAt = 0;
    var doneAt = 0;
    var app = null;
    var canvas2d = null;
    var frameHooked = false;
    var tailTimer = null;

    // ---------- 量化 ----------
    function sample() {
        try {
            var src = app && app.graphicsDevice && app.graphicsDevice.canvas;
            if (!src || !src.width) return;
            var w = 256;
            var h = Math.max(1, Math.round(src.height / src.width * w));
            if (!canvas2d) {
                canvas2d = document.createElement('canvas');
                canvas2d.width = w; canvas2d.height = h;
            }
            var ctx = canvas2d.getContext('2d', { willReadFrequently: true });
            if (!ctx) return;
            ctx.drawImage(src, 0, 0, w, h);
            var img = ctx.getImageData(0, 0, w, h).data;

            var hist = new Array(256).fill(0);
            var lums = new Float32Array(w * h);
            var sats = new Float32Array(w * h);
            var n = w * h;
            for (var i = 0; i < n; i++) {
                var r = img[i * 4], g = img[i * 4 + 1], b = img[i * 4 + 2];
                var lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                lums[i] = lum;
                hist[lum & 255]++;
                var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
                sats[i] = mx > 0 ? (mx - mn) / mx * 100 : 0;
            }
            // bg = 直方图众数；TH = max(32, min(160, bg+28))（dust-metrics 同式）
            var bg = 0, bgN = -1;
            for (var v = 0; v < 256; v++) if (hist[v] > bgN) { bgN = hist[v]; bg = v; }
            var TH = Math.max(32, Math.min(160, bg + 28));
            var lit = 0, sumLum = 0, sumSat = 0;
            var minX = w, minY = h, maxX = -1, maxY = -1;
            for (var y = 0; y < h; y++) {
                for (var x = 0; x < w; x++) {
                    var idx = y * w + x;
                    if (lums[idx] > TH) {
                        lit++; sumLum += lums[idx]; sumSat += sats[idx];
                        if (x < minX) minX = x; if (x > maxX) maxX = x;
                        if (y < minY) minY = y; if (y > maxY) maxY = y;
                    }
                }
            }
            var meanLum = lit ? sumLum / lit : 0;
            var meanSat = lit ? sumSat / lit : 0;
            // grain = 2·MAD / (2·MAD + max(1, meanLum))，MAD 取亮区亮度中位绝对偏差
            var grain = 0;
            if (lit > 8) {
                var arr = [];
                for (var y2 = 0; y2 < h; y2++) for (var x2 = 0; x2 < w; x2++) {
                    var i2 = y2 * w + x2;
                    if (lums[i2] > TH) arr.push(lums[i2]);
                }
                arr.sort(function (a, b) { return a - b; });
                var med = arr[arr.length >> 1];
                var devs = [];
                for (var k = 0; k < arr.length; k++) devs.push(Math.abs(arr[k] - med));
                devs.sort(function (a, b) { return a - b; });
                var mad = devs[devs.length >> 1];
                grain = 2 * mad / (2 * mad + Math.max(1, meanLum));
            }
            var innerCov = (maxX < 0) ? 0 : lit / Math.max(1, (maxX - minX + 1) * (maxY - minY + 1)) * 100;

            var st = readState();
            samples.push({
                t: Math.round(performance.now() - t0),
                phase: st.phase, revealK: st.revealK, skelScale: st.skelScale,
                lum: Math.round(meanLum), grain: +grain.toFixed(3),
                sat: Math.round(meanSat), cov: +(lit / n * 100).toFixed(1),
                innerCov: +innerCov.toFixed(1)
            });
            renderPanel();
        } catch (e) { console.warn(TAG + ' 采样异常（终止自检，不影响渲染）:', e); finished = true; }
    }

    function readState() {
        var sk = window.__wbSkeleton, rv = window.__wbReveal, ph = window.__wbPhase || {};
        var sks = sk && sk.state ? sk.state() : {};
        var rvs = rv && rv.state ? rv.state() : {};
        var c = rvs.count || sks.count || 0;
        return {
            phase: sks.phase || ph.phase || 'off',
            revealK: c ? (rvs.revealK || 0) / c : 0,
            skelScale: (ph.skelScale != null) ? ph.skelScale : 1,
            done: !!rvs.done
        };
    }

    // ---------- 判定 ----------
    function assess() {
        var l1 = samples.filter(function (s) { return s.phase === 'L1' && s.revealK > 0.5; });
        var l1p = l1.length ? l1[l1.length - 1] : null;      // L1 plateau（末段）
        var l4 = samples.filter(function (s) { return s.phase === 'L4' || s.done; });
        var l4p = l4.length ? l4[l4.length - 1] : null;
        // 失步哨兵：任一采样 revealK≥0.95 而 skelScale<0.5
        var desync = samples.filter(function (s) { return s.revealK >= 0.95 && s.skelScale < 0.5; });
        var lines = [];
        var pass = true;
        function chk(name, ok, detail) { lines.push((ok ? '✅ ' : '❌ ') + name + (detail ? ' — ' + detail : '')); if (!ok) pass = false; }

        lines.push('── L1 尘埃 plateau ' + (l1p ? ('(t=' + l1p.t + 'ms)') : '（未捕获）') + ' ──');
        if (l1p) {
            chk('grain ≥ 0.32（颗粒感）', l1p.grain >= 0.32, '实测 ' + l1p.grain + '，demo 0.545');
            chk('均亮 ∈ [50,130]', l1p.lum >= 50 && l1p.lum <= 130, '实测 ' + l1p.lum + '，demo 115');
            chk('innerCov ≥ 25', l1p.innerCov >= 25, '实测 ' + l1p.innerCov + '，demo 37.6');
        } else { chk('L1 plateau 已捕获', false, '样本不足（加载太慢或时间轴被快进）'); pass = false; }

        lines.push('── L4 终态 ' + (l4p ? ('(t=' + l4p.t + 'ms)') : '（未捕获）') + ' ──');
        if (l4p) {
            chk('非黑屏（均亮 ≥ 15）', l4p.lum >= 15, '实测 ' + l4p.lum);
            chk('尘埃尺寸已交还（skelScale=1）', l4p.skelScale >= 0.99, '实测 ' + l4p.skelScale);
        } else { chk('L4 终态已捕获', false, '样本不足'); pass = false; }

        lines.push('── 失步哨兵 ──');
        chk('无「全揭示+全尘埃」失步', desync.length === 0,
            desync.length ? '发现 ' + desync.length + ' 帧（m18 快进三维度失步 ⇒ 满屏噪点态）' : '通过');

        return { pass: pass, lines: lines, l1: l1p, l4: l4p, desyncN: desync.length };
    }

    // ---------- 面板 ----------
    var panel = null;
    function ensurePanel() {
        if (panel) return;
        panel = document.createElement('div');
        panel.style.cssText = 'position:fixed;top:8px;left:8px;z-index:99999;'
            + 'background:rgba(10,12,18,.86);color:#dfe6f5;font:12px/1.5 Consolas,monospace;'
            + 'padding:10px 12px;border:1px solid #3a4a5c;border-radius:6px;max-width:460px;'
            + 'pointer-events:none;white-space:pre-wrap;';
        document.body && document.body.appendChild(panel);
    }
    function renderPanel() {
        ensurePanel();
        var s = samples[samples.length - 1];
        if (!s || !panel) return;
        panel.textContent = '[wbselftest] ' + s.phase
            + ' reveal=' + (s.revealK * 100).toFixed(0) + '%'
            + ' dust=' + s.skelScale.toFixed(2)
            + ' | lum=' + s.lum + ' grain=' + s.grain + ' sat=' + s.sat
            + ' innerCov=' + s.innerCov
            + '\n样本 ' + samples.length + ' 个（完成后出 PASS/FAIL 报告）';
    }
    function renderReport(r) {
        ensurePanel();
        if (panel) {
            panel.textContent = (r.pass ? '🟢 四层闭环 PASS' : '🔴 四层闭环 FAIL') + '\n' + r.lines.join('\n')
                + '\n（详情见 console [wb:selftest]）';
        }
    }

    // ---------- 生命周期 ----------
    function hookApp(cb) {
        if (typeof App === 'undefined' || !App || !App.prototype || typeof App.prototype.start !== 'function') return false;
        if (App.prototype.__wbSelfTestHooked) return true;
        App.prototype.__wbSelfTestHooked = true;
        var orig = App.prototype.start;
        App.prototype.start = function () {
            var r = orig.apply(this, arguments);
            try { cb(this); } catch (e) { console.warn(TAG + ' 回调异常:', e); }
            return r;
        };
        return true;
    }

    function onApp(a) {
        app = a;
        // frameend 只在真实渲染后发 ⇒ 此时读 canvas 必有内容（与渲染同任务）
        if (!frameHooked) {
            try {
                app.on('frameend', function () {
                    if (!started || finished) return;
                    var now = performance.now();
                    if (now - t0 > MAX_RUN_MS) { finish(); return; }
                    var st = readState();
                    if (st.done && !doneAt) doneAt = now;
                    if (doneAt && now - doneAt > TAIL_MS) { sample(); finish(); return; }
                    if (now - lastSampleAt < SAMPLING_MS) return;
                    lastSampleAt = now;
                    sample();
                });
                frameHooked = true;
            } catch (e) { console.warn(TAG + ' frameend 钩子失败:', e); finished = true; return; }
        }
        started = true;
        t0 = performance.now();
        console.log(TAG + ' ▶ 自检开始（每 ' + SAMPLING_MS + 'ms 采样，done 后 ' + TAIL_MS + 'ms 收尾出报告）');
    }

    function finish() {
        if (finished) return;
        finished = true;
        var r = assess();
        console.log(TAG + ' ── 逐采样 ──');
        for (var i = 0; i < samples.length; i++) {
            var s = samples[i];
            console.log(TAG + ' #' + i + ' t=' + s.t + ' ' + s.phase
                + ' reveal=' + (s.revealK * 100).toFixed(0) + '% dust=' + s.skelScale.toFixed(2)
                + ' | lum=' + s.lum + ' grain=' + s.grain + ' sat=' + s.sat
                + ' cov=' + s.cov + '% innerCov=' + s.innerCov);
        }
        console.log(TAG + ' ── 结论 ' + (r.pass ? '🟢 PASS' : '🔴 FAIL') + ' ──');
        for (var j = 0; j < r.lines.length; j++) console.log(TAG + ' ' + r.lines[j]);
        window.__wbSelfTest = {
            report: function () { return { pass: r.pass, lines: r.lines, samples: samples, l1: r.l1, l4: r.l4 }; }
        };
        renderReport(r);
    }

    // 轮询等 App 定义（m12 异步引导；与 m17/m19 同手法，标志位独立不冲突）
    var tries = 0;
    var timer = setInterval(function () {
        if (hookApp(onApp)) { clearInterval(timer); return; }
        if (++tries > 240) { clearInterval(timer); console.warn(TAG + ' 未捕获 App，自检放弃'); }
    }, 50);
})();
