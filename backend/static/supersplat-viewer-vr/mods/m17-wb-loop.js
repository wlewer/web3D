/**
 * m17-wb-loop.js — 四层渐进 · 渲染循环接管（解决「L4 不自动填充、点击才写实」）
 * ---------------------------------------------------------------------------------------------
 * 【根因】（2026-09-30 运行时取证：frames=11 / el=1659ms @ 12s）
 *   m10-renderer.js:373 在首帧就绪后 `app.autoRender = false` 转按需渲染——只有
 *   「流式新数据(frame:request)」或「相机变化」才出帧。而四层时间线（m14 tick → m15 driver）
 *   挂在 renderer.frameUpdate 上 ⇒ 不动鼠标就不渲染 ⇒ 时间线冻结 ⇒ 点一下跳一截（半自动）。
 *
 * 【本 mod】（fail-soft，不改 m10/m13/m14/m15）
 *   wb 会话期间，每 rAF 检查四层是否完成（__wbReveal.state().done）；未完成 ⇒
 *   `app.renderNextFrame = true` 强制持续出帧 ⇒ 时间线获得真实时间 ⇒ L1 微尘 → L2 薄膜 →
 *   L3/L4 写实全自动推进。done 后停止强制，归还引擎按需渲染（零常驻开销）。
 *   模型切换（reveal 复位 done=false）自动恢复接管。
 *
 * 【为什么用 rAF 自查而不是 hook autoRender】
 *   app 实例由 m12 顶层 `const global` 持有（全局词法绑定，非 window 属性）；直接改
 *   autoRender 会破坏 m10 的按需渲染语义与 work-buffer 纹理生命周期约束（见 m10:360-362
 *   注释）⇒ 只在需要时拉 renderNextFrame，语义与 m10 的 frame:request 同构。
 */
(function () {
    'use strict';

    var TAG = '[wb:loop]';
    var core = window.__wbCore;
    if (!core || core.enabled !== true) {
        console.log(TAG + ' ⏸ wb 未启用，不接管渲染循环');
        return;
    }

    var lastApp = null;

    // ★ app 捕获：m12 的 `global`/`viewer` 都在异步引导闭包里，外部脚本拿不到；
    //   但引擎 `App` 类跨脚本可见，且 m12 的 `app.start()` 一定晚于本脚本执行
    //   （bootstrap 是 fetch settings 之后的异步续体）⇒ 包一层 start 即可捕获实例。
    //   同时保留 global.app 兜底（未来 m12 若把 global 提为全局绑定仍可用）。
    function hookApp() {
        try {
            if (typeof App !== 'undefined' && App && App.prototype && typeof App.prototype.start === 'function'
                && !App.prototype.__wbLoopHooked) {
                var origStart = App.prototype.start;
                App.prototype.start = function () {
                    try { lastApp = this; } catch (e) { /* 捕获失败不影响启动 */ }
                    return origStart.apply(this, arguments);
                };
                App.prototype.__wbLoopHooked = true;
                return true;
            }
        } catch (e) { /* 引擎结构变化 ⇒ 走 global 兜底 */ }
        return false;
    }
    hookApp();

    function getApp() {
        if (lastApp) return lastApp;
        try { if (typeof global !== 'undefined' && global && global.app) { lastApp = global.app; return lastApp; } } catch (e) { /* m12 闭包内不可见 */ }
        try { if (window.global && window.global.app) { lastApp = window.global.app; return lastApp; } } catch (e) { /* 同上 */ }
        return null;
    }

    var doneStreak = 0;
    function fourLayerDone() {
        var revealDone = false;
        try {
            var r = window.__wbReveal;
            if (r && typeof r.state === 'function') {
                var s = r.state();
                if (s && (s.done === true || (s.count > 0 && s.revealK >= s.count))) {
                    revealDone = true;
                }
            }
        } catch (e) { doneStreak = 0; return false; /* 读取失败按未完成 ⇒ 持续渲染（安全侧） */ }
        if (!revealDone) { doneStreak = 0; return false; }
        // ★ P0-2（2026-09-30 审查）：reveal 完成 ≠ 可停帧。m15 的 skelScale/tone 只在
        //   driver()（渲染帧）里推进；若 reveal 被 m18 快进锁定而相位还在 L1/L2，此时停帧
        //   会把「点径 0.18 细沙 / tone<1 暗色」**永久冻结**（按需渲染下不自愈）。
        //   ⇒ 必须等骨架相位也收口到 L4 才归还按需渲染。
        try {
            var sk = window.__wbSkeleton;
            if (sk && typeof sk.state === 'function') {
                var k = sk.state();
                // ★★ 2026-10-19 #199 残余缺口：切图案 hold 钉期间绝不停帧。
                //   【为什么】四层演完（done+L4）后本 mod 停止强制出帧归还按需渲染；
                //   而 m24 切图案新序是 holdAt（钉尘态）→ 等上屏 → 阻塞重建 → replay。
                //   若此时停帧，hold 钉的尘态**永远不会被渲染** ⇒ 阻塞重建期间屏幕定格
                //   在停帧前的最后一帧 = 100% 写实满模 = 用户实锤的
                //   「写实大半的模型闪烁一秒，再按图案逐渐点云重来」。
                //   ⇒ hold 期间视为「未完成」持续 renderNextFrame，钉定尘态才能上屏。
                if (k && k.hold === true) { doneStreak = 0; return false; }
                if (k && k.phase && k.phase !== 'L4') { doneStreak = 0; return false; }
            }
        } catch (e) { /* 读取失败按未完成（继续渲染，安全侧） */ }
        doneStreak += 1;
        return doneStreak >= 20;   // ★ P1-6 去抖：连续 20 帧判定为真才停，避免单帧竞态
    }

    var forced = 0;   // 累计强制帧数（排障）
    function loop() {
        try {
            // ★ 2026-10-13 octree(LOD) 路线：无四层时间轴（m13~m15 已守卫直通），done 永远
            //   不会为真 ⇒ 不强制出帧，归还引擎按需渲染（瓦片加载/相机变化自带 frame:request）。
            //   注意只跳过强制、不跳过 rAF 重排（return 会杀死循环，同页切模型后无法恢复）。
            if (window.__wbOctreeRouteActive !== true) {
                var app = getApp();
                if (app && !fourLayerDone()) {
                    app.renderNextFrame = true;
                    forced++;
                }
            }
        } catch (e) { /* 任何异常都不中断循环、不冒泡 */ }
        requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);

    window.__wbLoop = {
        forced: function () { return forced; },
        appFound: function () { return !!lastApp; }
    };
    console.log(TAG + ' ✅ 已激活（四层未完成期间强制持续出帧；done 后自动归还按需渲染）');
})();
