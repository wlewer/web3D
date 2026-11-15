/**
 * m25-fit.js —— 引擎页直开大场景 · 密集盒兜底取景（2026-10-04）
 *
 * ── 问题（用户实机 + 探针坐实）─────────────────────────────────────────────
 *   引擎页直开大场景（如西红柿首富 596 万点）时，无任何机位参数 ⇒ 引擎 auto-fit
 *   按**全量包围盒**取景，而 3DGS 场景普遍带远处飞点 ⇒ 包围盒被撑爆 ⇒ 相机极远，
 *   主体只占画面几个百分点（探针实测：block@35% 水位点亮占比仅 0.3%）。
 *
 * ── 解法 ─────────────────────────────────────────────────────────────────
 *   首帧数据就绪后，用 `resource.centers` 算**密集盒**（逐轴 2%/98% 分位，与
 *   m23 denseBox 同一套数学，天然剔除飞点），以密集盒中心为目标、半径定距，
 *   走 **m12 既有 restore-camera 协议**（camera.look + snap）自举取景。
 *
 * ── 何时干预（守门条件，全部满足才动）────────────────────────────────────
 *   ① URL 无 `&camera=`（显式机位最高优先）；
 *   ② 非 noui（showcase 等 iframe 宿主有自己的相机代理/库机位，绝不插手）；
 *   ③ 无 `&wbfit=0` 逃生口；
 *   ④ count>0 且已渲染若干帧（数据真就绪）；
 *   ⑤ 只做一次（fitDone 守卫）。
 *
 * ── 零新耦合 ─────────────────────────────────────────────────────────────
 *   取景指令通过 `window.postMessage({type:'restore-camera',...})` 发给 m12 的
 *   既有监听（同源自消息也会触发 message 事件），复用验证过的 camera.look+snap
 *   路径，不在本模块直接触碰相机内部。
 */
(function () {
    'use strict';

    var TAG = '[wb:fit]';
    if (!window.__wbFitProbe) window.__wbFitProbe = true;

    var q = function (k) {
        var m = new RegExp('[?&]' + k + '=([^&]*)').exec(location.search);
        return m ? decodeURIComponent(m[1]) : '';
    };

    // ── 守门：直开引擎页才兜底 ───────────────────────────────────────────
    var hasExplicitCamera = /[?&]camera=/.test(location.search);
    var isNoui = /[?&]noui=(?:1|true)\b/.test(location.search);
    var disabled = /[?&]wbfit=0\b/.test(location.search);
    if (hasExplicitCamera || isNoui || disabled) {
        window.__wbFit = { installed: false, reason: hasExplicitCamera ? 'explicit-camera' : (isNoui ? 'noui-host' : 'disabled') };
        console.log(TAG + ' ⏸ 不启用（' + window.__wbFit.reason + '）');
        return;
    }

    /** logit 逆变换（桌面栈 centers 是 logit 空间）。
     *  ★★ 2026-10-04 实测纠正：**引擎侧 gsplat resource.centers 是真实坐标**（西红柿首富
     *    中位 y=-15.8 / z=31 = 校园尺度；飞点 z≈±28 万撑爆全量包围盒=取景偏远根因）。
     *    引擎侧**不做 deLogit**，直接用 raw 值 + 2%/98% 密集盒剔除飞点。 */
    function fitCoord(v) {
        return isFinite(v) ? Math.max(-1e9, Math.min(1e9, v)) : 0;
    }

    /**
     * 密集盒：逐轴 [2%, 98%] 分位（子采样上限 120 万点，O(n) 足够准）。
     * 返回 {cx,cy,cz, radius} —— radius = 密集盒对角线半长。
     */
    function denseBox(raw, count) {
        var stride = Math.max(1, Math.floor(count / 1_200_000));
        var n = Math.floor((count - 1) / stride) + 1;
        var xs = new Float32Array(n), ys = new Float32Array(n), zs = new Float32Array(n);
        var i, j = 0;
        for (i = 0; i < count; i += stride) {
            xs[j] = fitCoord(raw[i * 3]);
            ys[j] = fitCoord(raw[i * 3 + 1]);
            zs[j] = fitCoord(raw[i * 3 + 2]);
            j += 1;
        }
        function pct(arr, p) {
            var s = Array.prototype.slice.call(arr).sort(function (a, b) { return a - b; });
            var idx = Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)));
            return s[idx];
        }
        var lo = [pct(xs, 0.02), pct(ys, 0.02), pct(zs, 0.02)];
        var hi = [pct(xs, 0.98), pct(ys, 0.98), pct(zs, 0.98)];
        var cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2, cz = (lo[2] + hi[2]) / 2;
        var radius = 0.5 * Math.sqrt(
            (hi[0] - lo[0]) * (hi[0] - lo[0]) +
            (hi[1] - lo[1]) * (hi[1] - lo[1]) +
            (hi[2] - lo[2]) * (hi[2] - lo[2]));
        if (!(radius > 0)) radius = 1;
        return { cx: cx, cy: cy, cz: cz, radius: radius };
    }

    var fitDone = false;

    function tryFit() {
        if (fitDone) return true;
        try {
            var gaf = (typeof getApplication === 'function') ? getApplication
                : (typeof window.getApplication === 'function' ? window.getApplication : null);
            if (!gaf) return false;
            var app = gaf();
            if (!app || !app.root) return false;
            var comps = app.root.findComponents('gsplat') || [];
            var comp = comps && comps[0];
            if (!comp) return false;
            var c = comp.gsplat || comp;
            var res = c.resource || c.gsplatData || null;
            var raw = res && res.centers;
            var count = window.__wbReveal && window.__wbReveal.state ? window.__wbReveal.state().count : 0;
            if (!raw || !(count > 0) || raw.length < count * 3) return false;

            var box = denseBox(raw, count);
            // 相机方向：保持当前视线方向（只改距离与目标点，不旋转视角）；
            //   首帧方向不可用时用固定的斜上 45° 视角。
            var cam = app.root.findComponents('camera')[0];
            var dir = [0.62, 0.48, 0.62];
            if (cam && cam.entity) {
                var p = cam.entity.getPosition();
                var dx = p.x - box.cx, dy = p.y - box.cy, dz = p.z - box.cz;
                var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
                if (len > 1e-6 && isFinite(len)) { dir = [dx / len, dy / len, dz / len]; }
            }
            // 距离：半径 / sin(半垂直视场) × 1.15 余量（默认 fov≈60°）
            var dist = box.radius / Math.sin(Math.PI / 6) * 1.15;
            var target = [box.cx, box.cy, box.cz];
            var position = [
                box.cx + dir[0] * dist,
                box.cy + dir[1] * dist,
                box.cz + dir[2] * dist,
            ];
            var ok = position.every(isFinite) && target.every(isFinite);
            if (!ok) return false;

            // ★ 复用 m12 既有 restore-camera 协议（同源自消息 ⇒ message 监听触发 look+snap）
            window.postMessage({ type: 'restore-camera', content: { position: position, target: target } }, '*');
            fitDone = true;
            window.__wbFit = {
                installed: true, done: true,
                center: target, radius: box.radius, dist: Math.round(dist),
            };
            console.log(TAG + ' ✅ 密集盒兜底取景：中心=(' + target.map(function (v) { return v.toFixed(1); }).join(',')
                + ') 半径=' + box.radius.toFixed(1) + ' 距离=' + dist.toFixed(1));
            return true;
        } catch (e) {
            console.warn(TAG + ' ⚠️ 取景失败（保持原相机）: ' + (e && e.message));
            return false;
        }
    }

    window.__wbFit = { installed: true, done: false, tryFit: tryFit };

    // 轮询：count 就绪 + 已渲染 ≥20 帧（骨架上屏、相机初始态稳定）后执行；120s 上限。
    var t0 = Date.now();
    var timer = setInterval(function () {
        if (fitDone) { clearInterval(timer); return; }
        if (Date.now() - t0 > 120000) { clearInterval(timer); console.log(TAG + ' ⏸ 120s 超时未取景'); return; }
        try {
            var rv = window.__wbReveal && window.__wbReveal.state();
            if (rv && rv.count > 0 && rv.frames >= 20) tryFit();
        } catch (e) { /* 下一轮重试 */ }
    }, 500);
})();
