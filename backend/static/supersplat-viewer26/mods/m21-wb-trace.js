/**
 * m21-wb-trace.js — 四层渐进「毫秒级分环节日志」（2026-10-01）
 * ---------------------------------------------------------------------------------------------
 * 【为什么】用户要求引擎原生也要像 demo 一样「每个环节输出毫秒级日志」——
 *   demo（桌面）的日志形如：
 *     [0.24s] ⏳ 轮廓骨架 … 3.2s 条纹均匀渐显
 *     [3.45s] 🎬 写实充实：彩色微尘在骨架上全模型同步均匀加密…
 *     [3.46s] ⏳ 写实充实 25%（6.4/20.6 万点）…   … 50/75/90/100%
 *     [8.71s] 🎨 纹理浮现：颗粒收细、结构线浮出（1.2s）
 *     [9.92s] 🌊 L4 路径【numSplats 水位渐现】20623 → 206232（5.2s 逐层浮现）
 *     [9.92s] ✅ 泼溅接管（全程 9.92s，骨架无缝衔接）
 *   引擎此前只有零散 console（标定/快进），没有「同一时间基准、逐环节对齐」的日志
 *   ⇒ 无法与 demo 逐条对比，验收只能靠肉眼看图。本模块补齐这一层。
 *
 * 【怎么做的】只读探针（不改任何渲染行为）：
 *   100ms 轮询 __wbSkeleton.state() / __wbReveal.state()，检测到
 *   相位变化或进度跨过里程碑（25/50/75/90/100%）时，用与 demo 同款措辞打印一行，
 *   时间前缀 = 从「本模块首次观测到相位非 off」起算的秒数（≈ 四层时间轴基准）。
 *
 * 【日志纪律】只在**状态变化**时打印（不每帧刷），且 done 后打一条收尾即止；
 *   静默失败：拿不到探针就整体不输出，绝不影响渲染。
 *
 * 开启方式：URL 带 ?wbtrace=1（或 localStorage['wb:trace']='1'）；默认关闭以免常态刷噪音。
 */
(function () {
    'use strict';

    var TAG = '[wb:trace]';
    var on = /[?&]wbtrace=1\b/.test(location.search);
    if (!on) { try { on = localStorage.getItem('wb:trace') === '1'; } catch (e) { /* ignore */ } }
    if (!on) return;

    var t0 = 0;
    var lastPhase = null;
    var lastMilestone = 0;
    var reported = {};
    var stopped = false;

    function sec(ms) { return (ms / 1000).toFixed(2) + 's'; }
    function pct(n) { return (n * 100).toFixed(0); }
    function line(t, msg) { console.log(TAG + ' [' + t + '] ' + msg); }
    function once(key) { if (reported[key]) return false; reported[key] = true; return true; }

    function tick() {
        if (stopped) return;
        try {
            var sk = window.__wbSkeleton, rv = window.__wbReveal;
            var s = sk && sk.state ? sk.state() : null;
            var r = rv && rv.state ? rv.state() : null;
            if (!s || !r || !r.count) { setTimeout(tick, 100); return; }
            if (!t0) {
                t0 = performance.now();
                line('0.00s', '🎬 四层渐进开始（count=' + r.count + '，骨架比 ' + ((s.skelRatio || 0) * 100).toFixed(0) + '%）');
            }
            var el = sec(performance.now() - t0);
            var phase = s.phase;
            var prog = r.revealK / r.count || 0;

            if (phase !== lastPhase) {
                if (phase === 'L1' && once('L1')) {
                    line(el, '⏳ L1 骨架/微尘：全模型剪影先呈现（dust=' + (s.skelScale != null ? s.skelScale : 0.05).toFixed(2) + '）');
                } else if (phase === 'L2' && once('L2')) {
                    line(el, '🎬 L2 写实充实：彩色微尘在骨架上全模型同步均匀加密…');
                } else if (phase === 'L4' && once('L4')) {
                    line(el, '🌊 L4 路径【水位渐现】：0 → ' + r.count + ' 点，dust→1.0 交还真实高斯');
                    line(el, '✅ 泼溅接管（全程 ' + el + '，骨架无缝衔接）');
                }
                lastPhase = phase;
            }
            if (phase === 'L2') {
                var m = Math.floor(prog * 20) * 5;                  // 每 5% 一档，取 25/50/75/90/100
                var marks = [25, 50, 75, 90, 100];
                for (var i = 0; i < marks.length; i++) {
                    var mk = marks[i];
                    if (prog * 100 >= mk && lastMilestone < mk) {
                        lastMilestone = mk;
                        line(el, '⏳ 写实充实 ' + mk + '%（' + Math.round(prog * r.count) + '/' + r.count + ' 点）…');
                    }
                }
            }
            if (phase === 'L4' && !reported.textureDone) {
                // L4 里的「纹理/色调」段：tone 走满即视为纹理浮现完成
                if (s.tone >= 0.999 || s.done) {
                    reported.textureDone = true;
                    line(el, '🎨 纹理浮现：颗粒收细、结构线浮出 → 真高斯泼溅接续');
                }
            }
            if (s.done && !stopped) {
                stopped = true;
                line(el, '✅ 色彩高斯填充完成（四层闭环 ' + el + '）');
                return;
            }
            setTimeout(tick, 100);
        } catch (e) {
            stopped = true;   // 任何异常即停（只读探针，绝不影响渲染）
        }
    }
    setTimeout(tick, 200);
})();
