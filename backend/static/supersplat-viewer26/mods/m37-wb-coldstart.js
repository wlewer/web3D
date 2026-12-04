/**
 * m37-wb-coldstart.js —— 冷启动里程碑（只读观察者，零渲染副作用）
 *
 * ★ 为什么必须有它（2026-11-21）：
 *   「8s 档」验的是 **L1→L4 的演出时长**；点击→可看 还包含下载/解码/上传。
 *   实测雅鹿展台（raw .sog 101MB / 7M 点 / has_lod=false）点击→L4 = 22.8s，
 *   其中 iframe 0.7s 就绪、0~9.7s 一直 count=0，27.6s 才一次性到 699 万点。
 *   两段时间必须分开量，否则「8s 档」会被误读成「8 秒可看」。
 *
 * 记录项（均为相对 iframe 脚本执行时刻的 ms）：
 *   firstCount  —— 引擎已知总点数（>0）
 *   firstFrame  —— 首帧内容（m15 contentFrame / m27 liveSplats>0）
 *   firstPhase  —— 首次进入 L1~L4 任一相位
 *   firstL4     —— 首次到达 L4
 *   posterLift  —— 父页 postMessage('wb:poster-lifted')（海报让位给点云）
 *   maxGapMs    —— 相邻采样最大墙钟间隔（≈ 主线程阻塞/整包解码停顿，>2s 即解码瓶颈证据）
 *
 * 用法：window.__wbColdStart.state()；URL `?wbcold=0` 关闭。
 */
(function () {
    'use strict';

    var TAG = '[wb:cold]';
    var on = true;
    try {
        var q = /[?&]wbcold=([01])/.exec(location.search);
        if (q && q[1] === '0') on = false;
    } catch (e) { /* ignore */ }
    if (!on) return;

    var TICK_MS = 150;
    var T = {
        t0: performance.now(),
        firstCount: 0, firstFrame: 0, firstPhase: 0, firstL4: 0, posterLift: 0,
        lastTick: 0, maxGapMs: 0, maxGapAt: 0
    };
    var count0 = 0, route = '', logged = false, errLogged = false, timer = null, stopAt = 0;

    function now() { return performance.now(); }
    function rel(t) { return t > 0 ? Math.round(t - T.t0) : null; }

    try {
        window.addEventListener('message', function (ev) {
            try {
                if (ev && ev.data === 'wb:poster-lifted' && !T.posterLift) T.posterLift = now();
            } catch (e) { /* ignore */ }
        });
    } catch (e) { /* ignore */ }

    function readStates() {
        var oc = null, sk = null;
        try { oc = (window.__wbOctreeFx && window.__wbOctreeFx.state) ? window.__wbOctreeFx.state() : null; } catch (e) { oc = null; }
        try { sk = (window.__wbSkeleton && window.__wbSkeleton.state) ? window.__wbSkeleton.state() : null; } catch (e) { sk = null; }
        return { oc: oc, sk: sk };
    }

    function state() {
        return {
            route: route || 'pending',
            count: count0,
            firstCountMs: rel(T.firstCount),
            firstFrameMs: rel(T.firstFrame),
            firstPhaseMs: rel(T.firstPhase),
            firstL4Ms: rel(T.firstL4),
            posterLiftMs: rel(T.posterLift),
            maxGapMs: Math.round(T.maxGapMs),
            maxGapAtMs: T.maxGapAt ? Math.round(T.maxGapAt) : null,
            nowMs: Math.round(now() - T.t0)
        };
    }

    function logOnce() {
        if (logged) return;
        logged = true;
        try {
            console.log(TAG + ' 冷启动里程碑 ' + JSON.stringify(state())
                + '（8s 档只约束 L1→L4 演出，不含本段下载/解码）');
        } catch (e) { /* ignore */ }
    }

    function tick() {
        var t = now();
        if (T.lastTick) {
            var gap = t - T.lastTick;
            // ★ 采样间隔本身就是主线程可用性的证据：同步解码/排序期间本定时器排不上队。
            if (gap > T.maxGapMs) { T.maxGapMs = gap; T.maxGapAt = rel(t); }
        }
        T.lastTick = t;
        try {
            var r = readStates();
            // ★ 2026-11-21 路线判定修正：不能在第一个采样点只看 oc.phase（LOD 模型早期 phase
            //   还是空、count 也是 0，会把自己误标成 quad，实测深圳北站 lod-meta 就中招）。
            //   只要 m27 已报出点数或相位 ⇒ LOD；否则 m15 有状态 ⇒ quad。
            var ocLod = !!(r.oc && (((r.oc.count | 0) > 0) || r.oc.phase));
            var st = ocLod ? r.oc : r.sk;
            if (!st) return;
            if (ocLod) route = 'lod';
            else if (!route) route = 'quad';
            var c = st.count | 0;
            if (!count0 && c > 0) { count0 = c; T.firstCount = t; }
            var frame = (st.contentFrame === true) || (ocLod && (st.liveSplats | 0) > 0);
            if (!T.firstFrame && frame) T.firstFrame = t;
            var ph = st.phase;
            if (!T.firstPhase && (ph === 'L1' || ph === 'L2' || ph === 'L3' || ph === 'L4')) T.firstPhase = t;
            if (!T.firstL4 && ph === 'L4') {
                T.firstL4 = t;
                logOnce();
            }
        } catch (e) {
            // 观察者绝不打断主流程，但**不能静默**：采样抛错 = 里程碑全丢（2026-11-21 实测
            // 重构残留 ocOn 引用导致 firstFrame/firstPhase 永远为空，排障时一度误判成“没数据”）。
            if (!errLogged) { errLogged = true; console.warn(TAG + ' ⚠️ 采样异常（里程碑可能缺失）: ' + (e && e.message)); }
        }
        // ★ 2026-11-21 停止条件修正：不能「L4 后 3s 就停」——海报撤下可能晚于 L4 数秒
        //   （实测 quick: L4 8.2s / 海报 12.2s）⇒ 一停就把 posterLift 丢掉，而它正是
        //   「点击→真正可看」的关键指标。改为 L4 与 posterLift 都到齐后再留 2s；
        //   无海报（direct 模式）则最多再观察 20s。
        if (T.firstL4) {
            if (T.posterLift) { if (!stopAt) stopAt = t + 2000; }
            else if (t - T.firstL4 > 20000) stopAt = t;
        }
        if (stopAt && t > stopAt) { try { clearInterval(timer); } catch (e) { /* ignore */ } }
    }

    window.__wbColdStart = { state: state };
    timer = setInterval(tick, TICK_MS);
    tick();
    console.log(TAG + ' ✅ 已激活（冷启动里程碑只读观察；?wbcold=0 关闭）');
})();
