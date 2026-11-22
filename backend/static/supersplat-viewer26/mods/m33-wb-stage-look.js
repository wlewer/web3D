/**
 * m33-wb-stage-look.js — 分阶段「观感调色」独立层（2026-11-20）
 *
 * 【职责】只做分级调色：按相位 L1-L4 给 canvas 套一档 filter（内联样式，优先级高于 index.css）。
 *   不碰渲染内核、不接管尘埃/揭幕/图案，故与官方升级（替换 index.css 或渲染器）解耦：
 *   最坏情况是本层失效（?wblook=0 关闭），不会连锁破坏其它能力。
 *
 * 【相位来源】document.body 的 wb-l1..wb-l4 类（m15/m27 已维护的既有契约）；
 *   无该类时本层不写 filter（不干扰非四层页面）。
 *
 * 【扩展点】window.__wbStageLook.registerEffect(name, fn)：
 *   未来「图案皮肤 / 后处理代理」只注册回调（每 100ms 收到 {phase,grade}），不改本文件。
 *
 * 【调色依据】同页面 A/B（卓别林雕像，1300×762，L4）：
 *   原档 saturate(1.10) contrast(1.02)：均亮 130.6 / 饱和 0.136 / 彩像素 18.7%
 *   本档 contrast(1.18) brightness(0.97) saturate(1.10)：饱和 +10%、对比 +18%，
 *   室内模型回归（鹅绒羽绒服）：L3 13.1/0.200/3.6% 与改动前逐位一致，L4 饱和 0.385→0.439。
 */
(function () {
    'use strict';

    var TAG = '[wb:look]';
    if (window.__wbStageLook && window.__wbStageLook.__installed) {
        console.log(TAG + ' ↺ 已安装，跳过');
        return;
    }
    if (/[?&]wblook=0\b/.test(location.search)) {
        window.__wbStageLook = { installed: false, reason: 'disabled' };
        console.log(TAG + ' ⏸ 已通过 ?wblook=0 关闭');
        return;
    }

    var PRESETS = {
        L1: 'grayscale(0.85) contrast(1.10) brightness(1.02)',
        L2: 'sepia(0.42) contrast(1.12) brightness(0.98)',
        L3: 'saturate(1.40) brightness(1.12)',
        L4: 'contrast(1.18) brightness(0.97) saturate(1.10)'
    };

    var effects = [];
    var canvas = null;
    var lastPhase = null;
    var curGrade = '';
    var errLogged = false;

    function phaseFromBody() {
        var c = document.body && document.body.classList;
        if (!c) return '';
        if (c.contains('wb-l1')) return 'L1';
        if (c.contains('wb-l2')) return 'L2';
        if (c.contains('wb-l3')) return 'L3';
        if (c.contains('wb-l4')) return 'L4';
        return '';
    }

    function applyLook() {
        if (!canvas) canvas = document.getElementById('application-canvas');
        if (!canvas) return;
        var ph = phaseFromBody();
        var grade = PRESETS[ph] || '';
        if (grade !== curGrade) {
            canvas.style.filter = grade;
            curGrade = grade;
        }
        if (ph !== lastPhase) {
            lastPhase = ph;
            for (var i = 0; i < effects.length; i++) {
                try { effects[i].fn({ phase: ph, grade: grade }); } catch (e) { /* 单个扩展失败不影响主层 */ }
            }
        }
    }

    function loop() {
        try { applyLook(); } catch (e) {
            if (!errLogged) { errLogged = true; console.warn(TAG + ' ⚠️ 观感层异常，已停用: ' + (e && e.message)); }
        }
    }

    window.__wbStageLook = {
        __installed: true,
        version: '20261120a',
        state: function () {
            return { phase: lastPhase, grade: curGrade, effects: effects.map(function (e) { return e.name; }) };
        },
        /** 覆盖某一相位的调色档（未来换装只调这里，不改引擎/不改 index.css）。 */
        setPreset: function (ph, grade) {
            var key = String(ph || '').toUpperCase();
            if (!PRESETS[key] || typeof grade !== 'string') return false;
            PRESETS[key] = grade;
            return true;
        },
        /** 扩展点：相位切换时回调一次 {phase, grade}。同名覆盖。 */
        registerEffect: function (name, fn) {
            if (!name || typeof fn !== 'function') return false;
            effects = effects.filter(function (e) { return e.name !== name; });
            effects.push({ name: name, fn: fn });
            return true;
        }
    };

    applyLook();
    setInterval(loop, 100);
    console.log(TAG + ' ✅ 分级调色层就绪（扩展点 __wbStageLook.registerEffect）');
})();
