/**
 * m34-wb-postfx.js — L4 官方后处理档位独立层（2026-11-20）
 *
 * 【为什么不是新写后处理】viewer 已内置官方 CameraFrame（m10 configureCamera 创建，
 *   读 settings.json：ACES + Bloom0.2 + 锐化0.3 + 暗角0.15）。本层只**调参**，不新建链路。
 *
 * 【为什么只做 L4】L1-L3 的稀疏/颗粒显形已按基线验收（L3 13.1/0.200/3.6%），
 *   全局加 Bloom/锐化会改变颗粒观感；L4 是最终写实帧，收益最大、风险最小。
 *
 * 【档位实测（卓别林雕像/鹅绒羽绒服，1300×762；基线=settings.json）】
 *   最终档（Bloom0.35 + 锐化1.0 + 暗角0.2 + colorEnhance dehaze0.35/vibrance0.35/高光-0.1）：
 *     雕像 均亮127.3/饱和0.172/Laplacian379/溢出1.0% → 121.8/0.245/683/2.0%
 *     室内 132.8/0.439/80/1.6% → 127.5/0.526/133/3.9%（白墙纹理保留，无爆白）
 *   帧耗时：雕像 23.37→23.86ms、室内 24.21→22.68ms（无退化；DOF/强调色档已否决）。
 *   注：去 ACES（LINEAR/NONE）最锐最艳，但室内爆白 12.5%，不能全局用。
 *
 * 【解耦】只读相位类 wb-l4 + 运行时发现 CameraFrame（camera 组件的 framePasses[0].cameraFrame）；
 *   找到后先抓基线值，离开 L4 原样恢复。官方升级改 CameraFrame 字段 ⇒ fail-soft 自动停用。
 *
 * 【★ 2026-11-22 L4 覆盖默认关闭】L4 必须与官方源文件同色调：Bloom/锐化/暗角/colorEnhance
 *   都会改变成片观感，故 **L4 覆盖** 默认不启用，只用 settings.json 基线；
 *   排障/调档需显式 ?wbpostfx=1；?wbpostfx=0 强制关闭全部。
 * 【★ 2026-11-24 L2 轮廓光晕默认开】参考帧 L2 有沿剪影的外沿光：仅在 L2 相位把 Bloom
 *   抬到 1.5/5，离开 L2 立即恢复基线（L4 不受影响）。?wbglow=0 可关。
 */
(function () {
    'use strict';

    var TAG = '[wb:postfx]';
    if (window.__wbPostFx && window.__wbPostFx.__installed) {
        console.log(TAG + ' ↺ 已安装，跳过');
        return;
    }
    if (/[?&]wbpostfx=0\b/.test(location.search)) {
        window.__wbPostFx = { installed: false, reason: 'disabled' };
        console.log(TAG + ' ⏸ 已通过 ?wbpostfx=0 关闭');
        return;
    }
    // ★ 2026-11-24：L2「轮廓光晕」默认开启（参考帧 L2 的外沿光）：只在 L2 相位抬 Bloom，
    //   离开 L2 立即恢复（L4 与 settings.json 基线不受影响）。?wbglow=0 关闭。
    //   实测（车八岭）：L2 lit 0.072→0.13、luma 4.9→8.9（沿剪影出一圈光）；FPS 48.5 vs 47.3 无代价。
    var WB_POSTFX_L4 = /[?&]wbpostfx=1\b/.test(location.search);
    var WB_GLOW_L2 = !/[?&]wbglow=0\b/.test(location.search);
    if (!WB_GLOW_L2 && !WB_POSTFX_L4) {
        window.__wbPostFx = { installed: false, reason: 'default-off' };
        console.log(TAG + ' ⏸ 已关闭（wbglow=0 且非 wbpostfx=1）');
        return;
    }
    var L2GLOW = { bloom: 1.5, blurLevel: 5 };

    var L4 = {
        bloom: 0.35, blurLevel: 2, sharpness: 1.0, vig: 0.2, vigInner: 0.45, vigOuter: 0.95,
        // 官方 colorEnhance：去灰（dehaze）+ 自然增艳，高光微降压保住白墙
        enhance: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 }
    };
    var cf = null;
    var base = null;          // 首次找到 CameraFrame 时的原值
    var inL4 = false;
    var inL2 = false;         // ?wbglow=l2：只在 L2 抬 Bloom，离开即还原
    var errLogged = false;

    function findCameraFrame() {
        try {
            var gaf = (typeof window.getApplication === 'function') ? window.getApplication : null;
            var app = gaf && gaf();
            if (!app || !app.root) return null;
            var comp = (app.root.findComponents('camera') || [])[0];
            var pass = comp && comp.framePasses && comp.framePasses[0];
            return (pass && pass.cameraFrame) || null;
        } catch (e) { return null; }
    }

    function capture() {
        base = {
            bloom: cf.bloom.intensity, blurLevel: cf.bloom.blurLevel,
            sharpness: cf.rendering.sharpness,
            vig: cf.vignette.intensity, vigInner: cf.vignette.inner, vigOuter: cf.vignette.outer,
            enh: cf.colorEnhance ? {
                enabled: cf.colorEnhance.enabled, shadows: cf.colorEnhance.shadows,
                highlights: cf.colorEnhance.highlights, vibrance: cf.colorEnhance.vibrance,
                midtones: cf.colorEnhance.midtones, dehaze: cf.colorEnhance.dehaze
            } : null
        };
    }

    function applyEnhance(e) {
        var ce = cf.colorEnhance;
        if (!ce || !e) return false;      // 官方升级移除该对象 ⇒ 只跳过色彩增强，不影响 bloom/锐化
        ce.enabled = true;
        ce.shadows = e.shadows;
        ce.highlights = e.highlights;
        ce.vibrance = e.vibrance;
        ce.midtones = e.midtones;
        ce.dehaze = e.dehaze;
        return true;
    }

    function applyL4() {
        cf.bloom.intensity = L4.bloom;
        cf.bloom.blurLevel = L4.blurLevel;
        cf.rendering.sharpness = L4.sharpness;
        cf.vignette.intensity = L4.vig;
        cf.vignette.inner = L4.vigInner;
        cf.vignette.outer = L4.vigOuter;
        applyEnhance(L4.enhance);
        cf.update();
    }

    function restore() {
        if (!base) return;
        cf.bloom.intensity = base.bloom;
        cf.bloom.blurLevel = base.blurLevel;
        cf.rendering.sharpness = base.sharpness;
        cf.vignette.intensity = base.vig;
        cf.vignette.inner = base.vigInner;
        cf.vignette.outer = base.vigOuter;
        if (cf.colorEnhance && base.enh) {
            cf.colorEnhance.enabled = base.enh.enabled;
            cf.colorEnhance.shadows = base.enh.shadows;
            cf.colorEnhance.highlights = base.enh.highlights;
            cf.colorEnhance.vibrance = base.enh.vibrance;
            cf.colorEnhance.midtones = base.enh.midtones;
            cf.colorEnhance.dehaze = base.enh.dehaze;
        }
        cf.update();
    }

    function applyL2Glow() {
        cf.bloom.intensity = L2GLOW.bloom;
        cf.bloom.blurLevel = L2GLOW.blurLevel;
        cf.update();
    }

    function restoreBloom() {
        if (!base) return;
        cf.bloom.intensity = base.bloom;
        cf.bloom.blurLevel = base.blurLevel;
        cf.update();
    }

    function tick() {
        try {
            var live = findCameraFrame();
            if (!live) return;
            if (live !== cf) { cf = live; base = null; inL4 = false; inL2 = false; }   // 相机重建（XR/切模型）⇒ 重绑并重抓基线
            if (!base) capture();
            if (WB_GLOW_L2) {
                // ★ 2026-11-24：L2 轮廓光晕（只动 bloom，不碰 L4/其余字段）
                var want2 = !window.__wbWipeSource && !!(document.body && document.body.classList && document.body.classList.contains('wb-l2'));
                if (want2 !== inL2) {
                    inL2 = want2;
                    if (inL2) { applyL2Glow(); console.log(TAG + ' ▶ L2 轮廓光晕：' + JSON.stringify(L2GLOW)); }
                    else { restoreBloom(); console.log(TAG + ' ↺ 离开 L2，恢复 Bloom 原值'); }
                }
            }
            if (!WB_POSTFX_L4) return;
            var ph = document.body && document.body.classList && document.body.classList.contains('wb-l4');
            var want = !!ph;
            if (want === inL4) return;
            inL4 = want;
            // ★ 现场纪律：切换即留痕，排障能看出档位生效/恢复
            if (inL4) { applyL4(); console.log(TAG + ' ▶ L4 后处理档：' + JSON.stringify(L4)); }
            else { restore(); console.log(TAG + ' ↺ 离开 L4，恢复 settings.json 原值'); }
        } catch (e) {
            if (!errLogged) { errLogged = true; console.warn(TAG + ' ⚠️ 后处理层异常，已停用: ' + (e && e.message)); }
        }
    }

    window.__wbPostFx = {
        __installed: true,
        version: '20261122v',
        /** ★ 2026-11-22 档案覆盖 L4 后处理（默认=内置档，行为不变） */
        setL4: function (p) {
            if (!p || typeof p !== 'object') return false;
            var n = function (v, lo, hi) {
                return (typeof v === 'number' && isFinite(v)) ? Math.max(lo, Math.min(hi, v)) : null;
            };
            var b = n(p.bloom, 0, 2); if (b !== null) L4.bloom = b;
            var bl = n(p.blurLevel, 0, 5); if (bl !== null) L4.blurLevel = Math.round(bl);
            var sp = n(p.sharpness, 0, 4); if (sp !== null) L4.sharpness = sp;
            var vg = n(p.vig, 0, 1); if (vg === null) vg = n(p.vignette, 0, 1); if (vg !== null) L4.vig = vg;
            var vi = n(p.vigInner, 0, 1); if (vi !== null) L4.vigInner = vi;
            var vo = n(p.vigOuter, 0, 1); if (vo !== null) L4.vigOuter = vo;
            if (p.enhance && typeof p.enhance === 'object') {
                Object.keys(L4.enhance).forEach(function (k) {
                    var x = n(p.enhance[k], -1, 2); if (x !== null) L4.enhance[k] = x;
                });
            }
            if (inL4) { try { applyL4(); } catch (e) { /* ignore */ } }
            console.log(TAG + ' 🎛 L4 后处理档覆盖 ' + JSON.stringify(L4));
            return true;
        },
        state: function () {
            return {
                found: !!cf, active: inL4 || inL2, glowL2: inL2,
                preset: inL4 ? L4 : (inL2 ? L2GLOW : null),
                enhance: cf && cf.colorEnhance ? {
                    enabled: cf.colorEnhance.enabled, dehaze: cf.colorEnhance.dehaze, vibrance: cf.colorEnhance.vibrance
                } : null,
                base: base,
                now: cf ? { bloom: cf.bloom.intensity, sharpness: cf.rendering.sharpness, vig: cf.vignette.intensity } : null
            };
        }
    };

    setInterval(tick, 100);
    console.log(TAG + ' ✅ L4 后处理层就绪（只调官方 CameraFrame，不动链路）');
})();
