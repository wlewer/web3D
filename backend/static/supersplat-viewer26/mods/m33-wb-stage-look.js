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
 * 【调色依据】L1-L3 保留揭幕期的艺术化显形（灰膜/暖填充/彩层）。
 *   ★ 2026-11-22：L4 = 最终写实帧，必须 1:1 还原源文件色调，**不再套任何 filter**
 *   （旧档 contrast1.18/brightness0.97 会让成片整体压暗、绿植过饱和，与官方源文件对照偏色）。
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
        L4: ''   // ★ 最终帧不改色：clear inline filter，回落到 index.css 的 none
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
        // ★★ 2026-11-24 源画质擦拭模式：不做任何相位调色（用户实诉「开始黑白/昏暗」）
        var ph = phaseFromBody();
        // ★ 源画质旁路按档位生效：只有当前档在「不源画质」名单里时才应用旧调色
        var _srcOff33 = (typeof window !== 'undefined' && window.__wbSourceOffTiers) ? window.__wbSourceOffTiers : null;
        if (window.__wbWipeSource && !(_srcOff33 && _srcOff33[ph])) {
            if (curGrade !== '') { canvas.style.filter = ''; curGrade = ''; }
            return;
        }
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
        version: '20261122v',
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
