/**
 * m36-wb-view-hint.js — 「海报与当前机位不同源」提示 + 手动重新取景（2026-11-21）
 *
 * 【为什么需要】showcase 海报 = 保存镜头截图；模型按 DB `camera=` 还原。DB 机位陈旧/崩坏时
 *   （实锤：园博园拉丁美洲花园 position 在树丛里 d=5.47、海报却是远景），进来看到的不是海报
 *   那个画面。自动改机位曾被否决（LOD 远景只给粗层，2R 取景反而更糊），但用户需要知情与选择。
 *
 * 【判据】海报 vs 首帧（captureFrame 方形口径）亮度 NCC（含垂直翻转取最大）：
 *   雅鹿 0.92（同源）/ 园博园 0.43 / 深圳北站 0.11。NCC < 0.55 ⇒ 显示提示胶囊：
 *   「机位与海报不一致 · 重新取景」。点击后按内容包围球做全幅取景（d = R / tan(vfov/2) × 1.15）。
 *
 * 【安全】只在数据就绪且不在演出中检测一次；提示只是 UI，不点不动相机。
 *   ★ 2026-11-22 用户裁决：默认**不显示任何 UI**（仅控制台留痕），`?wbviewhint=1` 才显示重新取景按钮；`=0` 彻底关闭检测。
 *   观测：window.__wbViewHint.state() → {ncc, hinted, reframed, fit}
 */
(function () {
    'use strict';

    var TAG = '[wb:viewhint]';
    if (window.__wbViewHint && window.__wbViewHint.__installed) return;

    var API = { __installed: true, version: '20261122r', ncc: null, hinted: false, reframed: false, fit: null, err: '', reason: '' };
    API.state = function () { return { ncc: API.ncc, hinted: API.hinted, reframed: API.reframed, fit: API.fit, err: API.err, reason: API.reason }; };
    window.__wbViewHint = API;

    function disabledByUrl() {
        try { if (/[?&]wbviewhint=0\b/.test(location.search)) return true; } catch (e) { /* ignore */ }
        try { if (window.parent !== window && /[?&]wbviewhint=0\b/.test(window.parent.location.search)) return true; } catch (e) { /* 跨域忽略 */ }
        return false;
    }
    if (disabledByUrl()) { API.reason = 'disabled'; return; }

    /**
     * ★★ 2026-11-22 用户裁决：前端用户界面不再出现任何提示胶囊。
     *   检测/NCC 仍在跑（仅供控制台排障与后台后续接入），但**默认不创建 DOM**；
     *   只有显式 `?wbviewhint=1`（iframe 或父页）才显示「重新取景」按钮。
     */
    function uiEnabled() {
        try { if (/[?&]wbviewhint=1\b/.test(location.search)) return true; } catch (e) { /* ignore */ }
        try { if (window.parent !== window && /[?&]wbviewhint=1\b/.test(window.parent.location.search)) return true; } catch (e) { /* 跨域忽略 */ }
        return false;
    }

    var ZH = false;
    try { ZH = /^zh/i.test(navigator.language || ''); } catch (e) { /* ignore */ }

    function posterImg() {
        try {
            var c = window.sse && window.sse.config;
            var p = c && c.poster;
            if (p && p.tagName === 'IMG' && p.naturalWidth > 0) return p;
            if (typeof p === 'string' && p) { var im = new Image(); im.crossOrigin = 'anonymous'; im.src = p; return im; }
        } catch (e) { /* ignore */ }
        return null;
    }
    function lumaGrid(rgba, w, h, N) {
        var a = new Float32Array(N * N);
        for (var y = 0; y < N; y++) for (var x = 0; x < N; x++) {
            var sx = Math.min(w - 1, Math.floor(x * w / N));
            var sy = Math.min(h - 1, Math.floor(y * h / N));
            var i = (w * sy + sx) << 2;
            a[y * N + x] = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
        }
        return a;
    }
    function nccOf(a, b) {
        var ma = 0, mb = 0, n = a.length, i;
        for (i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
        ma /= n; mb /= n;
        var num = 0, da = 0, db = 0;
        for (i = 0; i < n; i++) { var u = a[i] - ma, v = b[i] - mb; num += u * v; da += u * u; db += v * v; }
        return (da > 0 && db > 0) ? num / Math.sqrt(da * db) : 0;
    }
    function gather() {
        var oc = (window.__wbOctreeFx && window.__wbOctreeFx.state) ? window.__wbOctreeFx.state() : null;
        var sk = (window.__wbSkeleton && window.__wbSkeleton.state) ? window.__wbSkeleton.state() : null;
        // ★ 2026-11-21 修误报：quad 路线 m27 也在场且 playing=false，旧逻辑只看 oc ⇒ 演出中就去比对，
        //   拿 L1/L2 微尘帧对海报 ⇒ NCC 低 ⇒ 好机位也被提示「不一致」。改为任一路线在演/相位不是 L4 都等。
        // ★ 优先级：LOD 路线以 m27 为准（m15 在 octree 路线不驱动，phase 可能长期停在 L1）；
        //   quad 路线 m27 无 phase ⇒ 回落 m15。与探针的判定同序。
        var ph = (oc && oc.phase) || (sk && sk.phase) || '';
        var playing = !!(oc && oc.playing) || !!(sk && sk.playing) || (!!ph && ph !== 'L4');
        return { oc: oc, ph: ph, count: (oc && oc.count) || (sk && sk.count) || 0, playing: playing };
    }
    function bounds() {
        try {
            var g = gather().oc;
            if (g && g.center && g.radius > 0) {
                var c = g.center;
                var cc = (typeof c[0] === 'number') ? [c[0], c[1], c[2]] : [c.x, c.y, c.z];
                if (cc.every(function (v) { return isFinite(v); }) && isFinite(g.radius)) return { C: cc, R: g.radius };
            }
        } catch (e) { /* ignore */ }
        try {
            var sb = window.__wbSceneBound;
            if (sb && sb.center) {
                var C = [sb.center.x, sb.center.y, sb.center.z];
                var h = sb.halfExtents || { x: 0, y: 0, z: 0 };
                var R = Math.sqrt(h.x * h.x + h.y * h.y + h.z * h.z);
                if (C.every(function (v) { return isFinite(v); }) && R > 0) return { C: C, R: R };
            }
        } catch (e) { /* ignore */ }
        return null;
    }
    function reframe() {
        var bd = bounds();
        if (!bd) { API.reason = 'no-bounds'; return; }
        var app = (typeof getApplication === 'function') ? getApplication() : null;
        var comp = app && app.root.findComponents('camera')[0];
        if (!comp || !comp.entity) { API.reason = 'no-camera'; return; }
        var cam = comp.camera;
        var vfov = cam ? (cam.horizontalFov ? 2 * Math.atan(Math.tan(cam.fov * Math.PI / 360) / Math.max(1e-6, cam.aspectRatio)) : cam.fov * Math.PI / 180) : 0.62;
        var tanHalf = Math.tan(Math.max(0.05, vfov * 0.5));
        var pos = comp.entity.getPosition();
        var dx = pos.x - bd.C[0], dy = pos.y - bd.C[1], dz = pos.z - bd.C[2];
        var L = Math.sqrt(dx * dx + dy * dy + dz * dz);
        var dir = (L > 1e-6) ? [dx / L, dy / L, dz / L] : [0.62, 0.35, 0.62];
        if (dir[1] < 0.15) { dir[1] = 0.28; var dl = Math.sqrt(dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]); dir = [dir[0] / dl, dir[1] / dl, dir[2] / dl]; }
        var d = Math.max(5, bd.R / tanHalf * 1.15);
        var P = [bd.C[0] + dir[0] * d, bd.C[1] + dir[1] * d, bd.C[2] + dir[2] * d];
        window.postMessage({ type: 'restore-camera', content: { position: P, target: bd.C } }, '*');
        API.reframed = true;
        API.fit = { d: +d.toFixed(1), C: bd.C.map(function (v) { return +v.toFixed(2); }), P: P.map(function (v) { return +v.toFixed(2); }) };
        console.log(TAG + ' 📷 重新取景 d=' + d.toFixed(1));
    }

    var el = null;
    function showHint() {
        if (API.hinted) return;
        API.hinted = true;
        API.reason = 'mismatch';
        if (!uiEnabled()) {
            // 用户界面不提示：只留控制台证据（NCC 数值可回溯），由后台/巡检决定是否修复机位
            console.warn(TAG + ' 机位与海报不一致（NCC=' + API.ncc + '）；UI 默认关闭，?wbviewhint=1 可显示重新取景');
            return;
        }
        try {
            el = document.createElement('div');
            el.id = 'wb-view-hint';
            el.setAttribute('role', 'button');
            el.title = 'Poster camera differs from current view';
            el.style.cssText = [
                'position:fixed', 'top:64px', 'right:14px', 'z-index:2147483000',
                'display:flex', 'align-items:center', 'gap:6px',
                'padding:7px 12px', 'border-radius:999px', 'cursor:pointer',
                'background:rgba(24,24,28,.82)', 'color:#fff',
                'font:12px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif',
                'border:1px solid rgba(255,255,255,.22)',
                'box-shadow:0 6px 18px rgba(0,0,0,.35)', 'user-select:none'
            ].join(';');
            var ic = document.createElement('span'); ic.style.fontSize = '13px'; ic.textContent = '🖼';
            var tx = document.createElement('span'); tx.textContent = ZH ? '机位与海报不一致 · 重新取景' : 'Camera differs from poster · Reframe';
            el.appendChild(ic); el.appendChild(tx);
            el.addEventListener('click', function (ev) {
                ev.preventDefault(); ev.stopPropagation();
                try { reframe(); } catch (e) { API.err = String(e); }
                el.style.display = 'none';
            }, true);
            (document.body || document.documentElement).appendChild(el);
            console.log(TAG + ' 💡 已提示：海报与当前机位不同源（NCC=' + API.ncc + '）');
        } catch (e) { API.err = String(e); }
    }

    /** 计算一次海报↔画布 NCC（不改 UI），resolve 数值或 null（不可测） */
    function computeNcc() {
        return new Promise(function (resolve) {
            var img = posterImg();
            if (!img) { API.reason = 'no-poster'; resolve(null); return; }
            if (!img.complete || !img.naturalWidth) { API.reason = 'poster-not-ready'; resolve(null); return; }
            if (typeof window.captureFrame !== 'function') { API.reason = 'no-capture'; resolve(null); return; }
            API.reason = 'checking';
            window.captureFrame({ width: 64, height: 64, supersample: 1 }).then(function (cap) {
                try {
                    if (!cap || !cap.data) { API.reason = 'empty-capture'; resolve(null); return; }
                    var bin = atob(cap.data);
                    var buf = new Uint8Array(bin.length);
                    for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
                    var N = 64;
                    var fa = lumaGrid(buf, cap.width, cap.height, N);
                    var cv = document.createElement('canvas'); cv.width = N; cv.height = N;
                    var cx = cv.getContext('2d', { willReadFrequently: true });
                    cx.drawImage(img, 0, 0, N, N);
                    var pd = cx.getImageData(0, 0, N, N).data;
                    var pa = new Float32Array(N * N);
                    for (var k = 0; k < N * N; k++) pa[k] = 0.2126 * pd[k * 4] + 0.7152 * pd[k * 4 + 1] + 0.0722 * pd[k * 4 + 2];
                    var pf = new Float32Array(N * N);
                    for (var y = 0; y < N; y++) for (var x = 0; x < N; x++) pf[y * N + x] = pa[(N - 1 - y) * N + x];
                    API.ncc = +Math.max(nccOf(fa, pa), nccOf(fa, pf)).toFixed(3);
                    resolve(API.ncc);
                } catch (e) { API.err = String(e); API.reason = 'analyze-err'; resolve(null); }
            }).catch(function (e) { API.err = String(e); API.reason = 'capture-reject'; resolve(null); });
        });
    }

    function hideHint() {
        if (el) el.style.display = 'none';
        API.hinted = false;
        if (API.reason === 'mismatch') API.reason = 'resolved';
    }

    // ★★ 2026-11-21 误报收口（用户实锤：金环胡蜂流式细化期提示「机位不一致」）：
    //   ① 连续两次（间隔 2.5s）都 <0.55 才提示 —— 单帧低 NCC（粗层/细化中）不弹；
    //   ② 提示后继续观察 4×4s，若与海报恢复同源（细化完成）则自动收回。
    //   vfov 修复前 75° vs 库 38.7° 会让 NCC 系统性偏低，这正是旧误报的主因。
    var _attempts = 0;
    function checkAndMaybeHint() {
        var g = gather();
        if (!(g.count > 0) || g.playing || posterStillUp()) { setTimeout(checkAndMaybeHint, 1500); return; }
        computeNcc().then(function (v) {
            if (v == null) { setTimeout(checkAndMaybeHint, 2000); return; }
            if (v >= 0.55) { API.reason = 'same-source'; hideHint(); return; }
            _attempts += 1;
            if (_attempts < 2) { setTimeout(checkAndMaybeHint, 2500); return; }
            showHint();
            var n = 0;
            var w = setInterval(function () {
                if (++n > 4) { clearInterval(w); return; }
                var g2 = gather();
                if (!(g2.count > 0) || g2.playing || posterStillUp()) return;
                computeNcc().then(function (v2) { if (v2 != null && v2 >= 0.55) { hideHint(); clearInterval(w); } });
            }, 4000);
        });
    }

    /** 海报是否仍在上层（父页 .sg-modal-poster）：在海报撤下前 captureFrame 拿到的是粗层/半成品，
     *  与海报比对会误报 ⇒ 必须先等撤幕。 */
    function posterStillUp() {
        try {
            var el = window.parent && window.parent.document && window.parent.document.querySelector('.sg-modal-poster');
            if (!el) return false;
            var cs = window.parent.getComputedStyle(el);
            return cs.display !== 'none' && cs.visibility !== 'hidden' && +Number(cs.opacity) > 0.02;
        } catch (e) { return false; }
    }

    var started = Date.now();
    var t = setInterval(function () {
        try {
            if (API.err || API.hinted) { clearInterval(t); return; }
            var g = gather();
            if (!(g.count > 0) || g.playing) return;
            if (posterStillUp()) return;   // 海报未撤 ⇒ 画布非最终画面，勿比对
            if (Date.now() - started < 10000) return;
            clearInterval(t);
            checkAndMaybeHint();
        } catch (e) { API.err = String(e); clearInterval(t); }
    }, 1000);
})();
