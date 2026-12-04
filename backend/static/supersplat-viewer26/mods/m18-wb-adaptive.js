/**
 * m18-wb-adaptive.js — 四层渐进 · 数据到齐快进（少等待）
 * -------------------------------------------------------------------------------------------------
 * 【问题】四层时间线是固定真实时长（L1 2.1s + L2 span ~34s）。流式模型（octree 瓦片）若在
 *   10s 就下完数据，用户还要陪时间线多走 20s+ —— 违背「用观赏性代替干等待，但不额外等」。
 *
 * 【本 mod】（不改 m13~m15 红线；复用 m14 已有 API setProgress(1)/auto()）
 *   · 监测 timeline.count（= 引擎已上载 splat 数）：
 *       - count 曾增长（流式）且 **≥1200ms 无增长** 且 dataReady ⇒ setProgress(1) 快进 L4。
 *         （★ 2026-09-30 审查 P1-4/P2-4：dataReady 前置 + 时间口径而非帧数——弱网 stall /
 *           分块间隔 >1s 不再误判；后台标签页 rAF 节流不影响语义。）
 *       - count 首帧即满且之后恒定（SOG meta.json 一次到位）⇒ everGrew=false **不触发**
 *         （四层完整播放，这是 SOG 的设计观感；SOG 加载等待由 m19-wb-sog-stream 另解）。
 *       - count 归零/回退 ⇒ 判定模型切换 ⇒ 全量复位 + rev.auto() 释放 manual 锁
 *         （★ 审查 P1-5：否则同会话第二个模型被上一场的 manual=1 锁死，四层直接跳满）。
 *   · setProgress 语义（m14 注释）：manual 锁只覆盖水位、不杀 driver ⇒ tone/相位继续走；
 *     m17 已加「骨架相位到 L4 才停帧」⇒ 快进不会冻结细沙/暗色（P0-2 联动修复）。
 */
(function () {
    'use strict';

    var TAG = '[wb:adaptive]';
    if (!window.__wbAdaptiveProbe) window.__wbAdaptiveProbe = true; // re-apply 探针

    var core = window.__wbCore;
    if (!core || core.enabled !== true) { console.log(TAG + ' ⏸ wb 未启用'); return; }

    var rev = window.__wbReveal;
    if (!rev || typeof rev.state !== 'function' || typeof rev.setProgress !== 'function'
        || typeof rev.auto !== 'function') {
        console.log(TAG + ' ⏸ __wbReveal API 不可用');
        return;
    }

    var STABLE_MS = 3000;      // count 无增长判定「数据到齐」的稳定窗（PLY 大模型网络停顿常见，1.2s 会误判）

    // ★ 精确判据（2026-09-30 用户截图实证：PLY 流式被网络停顿误判「到齐」⇒ 部分数据被满权
    //   reveal = 萎缩条纹团）。PLY 头部自带总点数 ⇒ count ≥ total×99% 才是真完成；
    //   total 拿不到（octree 等）才退回稳定性启发。
    var totalCache = null;
    var totalTried = 0;
    function getTotal() {
        if (totalCache !== null || Date.now() - totalTried < 5000) return totalCache;
        totalTried = Date.now();
        try {
            var gaf = (typeof getApplication === 'function') ? getApplication
                    : (typeof window !== 'undefined' && typeof window.getApplication === 'function' ? window.getApplication : null);
            if (!gaf) return null;
            var app = gaf();
            if (!app || !app.root) return null;
            var comps = app.root.findComponents('gsplat');
            for (var i = 0; i < comps.length; i++) {
                var g = comps[i].gsplat || comps[i];
                var n = g && (g.numSplats != null ? g.numSplats : (g.resource && g.resource.numSplats));
                if (n > 0) { totalCache = n; break; }
            }
        } catch (e) { totalCache = null; }
        return totalCache;
    }
    var OBSERVE_MS = 1500;     // 最短观察窗（防首帧毛刺误判）

    // ★★ 观赏时长（2026-10-04，用户需求「四层要有动态观赏价值，别两三秒演完」）：
    //   ① 显式指定：URL `?wbdur=<秒>` > localStorage `wb:fxdur`（面板记忆）。
    //      命中后骨架模块 setDuration(sec)（用户锁，流式/一次性两种模型都生效），
    //      本模块的自动压缩**让位**（durationLocked）。
    //   ② 自动压缩下限从 5s 抬到 12s：原 D=max(5000, min(15000, load*1.3+2s)) 让快载模型
    //      总演出只有 ~5s（L1 2.1s + 压缩后的 span ≈3s）⇒ 用户实测「两三秒就演完了，
    //      没有观赏价值」。12s 下限保住 L1 微尘→L2 填充→L3 上色→L4 接管的完整观感；
    //      上限 15s→45s 同步放宽（慢网模型不再被过度压缩，但也绝不陪跑满 36s 基准）。
    function resolveDurSec() {
        // ★ 2026-11-21 单一真源：URL > 父页 URL > localStorage，统一在 m14-wb-core
        var k = (typeof window !== 'undefined') ? window.__wbCore : null;
        if (k && typeof k.wbResolveDurSec === 'function') return k.wbResolveDurSec();
        // —— 以下仅为 core 未加载时的同值兜底 ——
        var m = /[?&]wbdur=(\d+(?:\.\d+)?)\b/.exec(location.search);
        if (m) return Number(m[1]);
        try {
            var pm = /[?&]wbdur=(\d+(?:\.\d+)?)\b/.exec((window.parent !== window) ? window.parent.location.search : '');
            if (pm) return Number(pm[1]);
        } catch (e0) { /* 跨域忽略 */ }
        try {
            var ls = localStorage.getItem('wb:fxdur');
            if (ls && Number(ls) > 0) return Number(ls);
        } catch (e) { /* ignore */ }
        return 0;
    }
    var DUR_SEC = resolveDurSec();
    var WB_MIN_SHOW_MS = 12000;
    var lastCount = 0;
    var lastGrowAt = 0;
    var everGrew = false;
    var fired = false;
    var firstCountAt = 0;
    var speedSet = false;
    var sweeping = false;
    var sweepT0 = 0;
    var t0 = Date.now();

    function reset(reason) {
        fired = false; everGrew = false; lastCount = 0; lastGrowAt = 0; sweeping = false; sweepT0 = 0; speedSet = false; t0 = Date.now();
        try { rev.auto(); } catch (e) { /* 释放 manual 锁失败不致命（下轮重试） */ }
        console.log(TAG + ' ♻ 复位（' + reason + '）');
    }

    function loop() {
        try {
            var s = rev.state();
            var c = s && s.count;
            if (!c) {
                if (lastCount > 0) reset('count 归零（模型切换）');
            } else if (c < lastCount) {
                reset('count 回退（新模型）');
            } else {
                if (c > lastCount * 1.0001) {
                    everGrew = everGrew || lastCount > 0;   // 首帧后仍增长才算流式
                    lastGrowAt = Date.now();
                }
                lastCount = c;
                if (!firstCountAt) firstCountAt = Date.now();
                // ★ 节奏自适应（只对「一次到位型」=SOG 静态计数）：确认无增长后按实际加载时长
                //   压缩总节奏（5~15s）。流式模型**不压缩**（speed=1，四层随数据流生长），
                //   由下方数据到齐快进收口——避免「15s 演完、剩下几分钟全靠满尺寸补块」。
                try {
                    var sk = window.__wbSkeleton;
                    if (sk && typeof sk.setSpeed === 'function' && typeof sk.state === 'function'
                        && !speedSet && firstCountAt > 0) {
                        var totS = getTotal();
                        // ★★ 用户显式定时长（?wbdur= / 面板记忆）⇒ setDuration 并让位，不做自动压缩。
                        //    一次性 setDuration 也要靠 speedSet 守卫只执行一次（避免每帧重算）。
                        if (DUR_SEC > 0) {
                            if (typeof sk.setDuration === 'function') {
                                sk.setDuration(DUR_SEC);
                                speedSet = true;
                                console.log(TAG + ' ⏱ 观赏时长（显式 ' + DUR_SEC + 's）⇒ 自动压缩让位');
                            }
                        }
                        // ★ 只在「数据确认到齐」时压缩节奏：SOG（count==total 即刻满足）；
                        //   PLY 流式全程 speed=1（四层随数据流生长），杜绝误压缩导致的满尺寸补块。
                        else if (!totS || c < totS * 0.99) { /* 未到齐 ⇒ 不压缩 */ }
                        else if (typeof sk.durationLocked === 'function' && sk.durationLocked()) {
                            speedSet = true;   // 用户已在面板定过时长 ⇒ 不覆盖（只标已处理）
                        }
                        else {
                            var ks = sk.state();
                            var loadMs = firstCountAt - t0;
                            // ★ 2026-10-04：下限 5000→WB_MIN_SHOW_MS(12s)（观赏价值），上限 15000→45000
                            var D = Math.max(WB_MIN_SHOW_MS, Math.min(45000, loadMs * 1.3 + 2000));
                            var total = (ks.l1Ms || 2100) + (ks.spanMs || 34000);
                            sk.setSpeed(total / D);
                            speedSet = true;
                        }
                    }
                } catch (e) { /* 失败则按默认 36s 节奏 */ }
                // ★ 用户诉求（2026-09-30）：「模型能 200ms 级显示 ⇒ 直接均匀显示 L4」。
                //   启动→首帧 <1500ms（缓存/小模型）且 count 一次到位（SOG 型、无增长）⇒
                //   跳过四层动画直接 setProgress(1)。观赏性只在「等得久」时才有价值。
                if (!fired && !everGrew && firstCountAt > 0 && (firstCountAt - t0) < 1500
                    && Date.now() - firstCountAt > STABLE_MS && !s.done && s.revealK < c) {
                    // ★★ 2026-10-01 用户裁决：**默认不跳过四层**。
                    //   该快载分支此前无条件触发 ⇒ 首帧 <1500ms 的模型（缓存命中/小模型/20MB 级流式）
                    //   直接「均匀快显 L4」，四层动画一帧都不演 —— 现场证据：
                    //   `[wb:adaptive] ⚡ 快载（首帧 974ms）⇒ 均匀快显 L4` + 页面角标「渲染: 直接写实 L4」，
                    //   用户据此判定「没达到 L1-L4 效果」。demo 从不等价于「跳过」——
                    //   它每一个环节都完整演出（cat-new.ply 全程 9.92s 逐环节可见）。
                    //   ⇒ 快进改为**显式开启**：URL 带 ?wbfast=1 才走快路径；默认完整演四层。
                    if (/[?&]wbfast=1\b/.test(location.search)) {
                        sweepT0 = Date.now(); sweeping = true; fired = true;
                        try { if (window.__wbSkeleton && typeof window.__wbSkeleton.fastForward === 'function') window.__wbSkeleton.fastForward(); } catch (e) { /* 失败仅剩慢坡 */ }
                        console.log(TAG + ' ⚡ 快载（首帧 ' + (firstCountAt - t0) + 'ms）⇒ 均匀快显 L4（?wbfast=1 显式开启）');
                    }
                }
                // ★ 均匀快显：revealK 沿 revealEase 在 ~900ms 内 0→count 扫满 —— 全模型空间均匀
                //   materialize（用户纠正：不是「瞬间全加载」，是「快速均匀渲染」）。
                if (sweeping) {
                    var k = Math.min(1, (Date.now() - sweepT0) / 900);
                    rev.setProgress(core.revealEase(k));
                    if (k >= 1) {
                        sweeping = false;
                        try { window.__wbSkeleton.setToneOverride(1); } catch (e) { /* 同上 */ }
                    }
                }
                var tot = everGrew ? getTotal() : null;
                var dataComplete = tot ? (c >= tot * 0.99)
                    : (Date.now() - lastGrowAt > STABLE_MS);
                if (!fired && everGrew && s.dataReady && !s.done && s.revealK < c
                    && Date.now() - t0 > OBSERVE_MS && dataComplete
                    && /[?&]wbfast=1\b/.test(location.search)) {   // ★ 同上：默认不跳过四层（?wbfast=1 才快进）
                    rev.setProgress(1);
                    // ★★ 2026-10-01：同上——水位收口时**必须同步推相位到 L4**，
                    //   否则 skelScale 卡在尘埃值 ⇒ 全揭示+全尘埃 = 满屏噪点（用户截图实锤）。
                    try { if (window.__wbSkeleton && typeof window.__wbSkeleton.fastForward === 'function') window.__wbSkeleton.fastForward(); } catch (e) { /* 收口失败仅剩慢坡变亮 */ }
                    try { window.__wbSkeleton.setToneOverride(1); } catch (e) { /* 收口失败仅剩慢坡变亮 */ }
                    fired = true;
                    console.log(TAG + ' ✅ 数据到齐（count=' + c + '）⇒ 快进 L4 + tone 收口（防「reveal 满了还暗 34s」）');
                }
            }
        } catch (e) { /* 任何异常不中断循环 */ }
        requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);

    window.__wbAdaptive = {
        fired: function () { return fired; },
        everGrew: function () { return everGrew; },
        reset: reset
    };
    console.log(TAG + ' ✅ 已激活（流式数据到齐 → 快进 L4；SOG 一次到位模型不触发）');
})();
