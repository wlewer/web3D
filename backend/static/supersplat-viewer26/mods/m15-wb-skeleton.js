/**
 * m15-wb-skeleton.js —— 四层渐进「L1 骨架 → L2/L3 填充·色调 → L4 接管」★ 分段编排层
 *
 * ════════════════════════════════════════════════════════════════════════════
 * ★ 与桌面的同构关系（移植口径，2026-09-28）
 *   桌面真源：`src/web-frontend/src/components/3d/utils/pointCloudSkeleton.ts`
 *     · `PointCloudSkeleton.applyDensityThin()` :1424-1457 → L3 色调通道
 *     · `PointCloudSkeleton.finishTone()`       :1404-1422 → 色调锁 + 兜底过渡
 *     · 常量   :517 `FILL_TONE_MIN=0.4` / :529 `FILL_TONE_MS=5000`
 *     · 常量   :2176 `OUTLINE_RATIO=0.35` / :2177 `OUTLINE_MAX_POINTS=1e6`
 *   桌面是「骨架 = 独立 THREE.Points 点云（抽样子集）」；
 *   手机端只有**一个** GSplat 数据集、一条渲染路径 ⇒ **骨架就是显形序的前缀**。
 *   这不是妥协，而是同构：m14-wb-order 已把数据字节按
 *   「Morton 空间序 ∘ 中位尺寸桶轮转」重排 ⇒ 它的**任意前缀在空间上均匀铺满全场**
 *   （该性质正是桌面 `buildBitReversePerm` 文档里写的「对 Morton 空间序数据，该序的
 *   任意前缀在空间上均匀铺满全场」）⇒ 前缀 35% = 空间均匀的骨架，与桌面抽样子集等效。
 *
 * ════════════════════════════════════════════════════════════════════════════
 * ★ 四层在本模块里的落地
 *
 *   L1 骨架期   [0, l1Ms]            显形 0 → skelK        tone = 1.0（骨架原色，稀疏可见）
 *   L2 填充期   (l1Ms, l1Ms+spanMs]  显形 skelK → count    tone 0.4 → 1.0（★ 色调通道）
 *   L3 色调窗   = 填充期的后半段        由 `p = (ef/span)^1.5` 驱动（桌面 :1441-1448 同式）
 *   L4 接管期   done                  显形 = count          tone = 1.0（骨架段与填充段无从区分）
 *
 *   ★ 「骨架退场」在手机端不需要额外动作：桌面 L4 是 `skeleton.disposeNow()` 删掉骨架对象；
 *     这里骨架不是独立对象，终态 `tone=1.0` 后骨架段即回归为普通高斯 ⇒ 语义等价。
 *
 * ★ 安全设计（与 m14 同款：宁可没有渐进，也不能让画面消失）
 *   任一环节失败 ⇒ 不注册 driver、不推 uniform ⇒ `uWbSkelK` 恒为 GLSL 默认 0
 *   ⇒ `splat.index < 0` 恒假 ⇒ 色调分支永不执行 ⇒ 画面 100% 等同于未装本模块。
 * ════════════════════════════════════════════════════════════════════════════
 *
 * 依赖：m14-wb-core（常量）、m14-wb-reveal（时间轴接管点 + shader 注入）。
 * 加载顺序：必须排在 m14-wb-reveal.js 之后（index.html）。
 */
(function () {
    'use strict';

    var TAG = '[wb:skeleton]';
    if (!window.__wbSkeletonProbe) window.__wbSkeletonProbe = true;   // re-apply 探针

    var core = window.__wbCore;
    var reveal = window.__wbReveal;

    /**
     * ★★ 总开关未开 / 依赖缺失：完全不介入。
     *   本页面 desktop 与 mobile 共用（桌面走 `backend/static/.../index.html`，
     *   手机走 `capacitor-app/www/viewer.html`），桌面默认关闭 ⇒ 桌面模型预览零影响。
     */
    if (!core || !reveal || core.enabled !== true || reveal.installed !== true) {
        window.__wbSkeleton = {
            installed: false,
            reason: (!core) ? 'missing-core' : (!reveal ? 'missing-reveal'
                : (core.enabled !== true ? 'disabled' : 'reveal-disabled')),
            phase: function () { return 'off'; },
            state: function () {
                return { installed: false, phase: 'off', tone: 1, skelK: 0, done: false };
            },
            reset: function () { return false; },
            setSkelRatio: function () { return false; },
            disable: function () { }
        };
        console.log(TAG + ' ⏸ 未启用（core/reveal 开关未开，桌面端不受影响）');
        return;
    }

    // ==================================================================
    // 1. Pacing 常量（★ 全部与桌面同口径，勿随手改数值 —— 跨端 PSS 对比的前提）
    // ==================================================================
    /** 骨架占全量的比例（桌面 :2176 `OUTLINE_RATIO`）。★ 语义变更必须同步 `silhouetteCache` 的 SIL_CACHE_VER */
    var SKEL_RATIO = 0.35;
    /** 骨架点数硬顶（桌面 :2177 `OUTLINE_MAX_POINTS`） */
    var SKEL_MAX = 1e6;
    /** 填充展示期色调起点的暗度（桌面 :517 `FILL_TONE_MIN`） */
    var TONE_MIN = core.FILL_TONE_MIN;
    /** 色调窗时长基数（桌面 :529 `FILL_TONE_MS`） */
    var TONE_BASE_MS = core.FILL_TONE_MS;
    /** 色调窗自适应 clamp（桌面 :1439 `Math.max(9000, Math.min(34000, FILL_TONE_MS + count/18))`） */
    var SPAN_MIN_MS = 9000;
    var SPAN_MAX_MS = 34000;
    /** 色调曲线 γ（桌面 :1446 `p = pow(el/span, 1.5)`，后段发力） */
    var TONE_GAMMA = 1.5;
    /** L1 骨架期时长 clamp（手机端独立参数：桌面骨架是「解码窗口」阶段的副产品，无独立时长） */
    var L1_MIN_MS = 1200;
    var L1_MAX_MS = 3000;
    /** 微尘剪影期高斯的收细系数（越小越细；引擎原生用「高斯收细」近似 demo 的独立点云尘埃观感，可调） */
    var SKEL_DUST_SCALE = 0.08;   // ★ 2026-09-30 观感校准：0.18 的收缩高斯=高频散斑糊（用户截图实证），
                                  //   0.08 颗粒更细更稀，接近 demo Points 点云观感（引擎无 Points 载体，靠缩小逼近）
    var _speed = 1;               // ★ 节奏压缩因子（>1 = 快进）。附加 API：不改 demo 曲线，只缩放时间轴

    var clamp01 = function (v) { return v < 0 ? 0 : (v > 1 ? 1 : v); };

    function spanMsFor(count) {
        return Math.max(SPAN_MIN_MS, Math.min(SPAN_MAX_MS, TONE_BASE_MS + count / 18));
    }
    function l1MsFor(count) {
        return Math.max(L1_MIN_MS, Math.min(L1_MAX_MS, core.rampMsFor(count) * SKEL_RATIO));
    }

    // ==================================================================
    // 2. 状态
    // ==================================================================
    var st = {
        count: 0, skelK: 0, skelRatio: SKEL_RATIO,
        phase: 'idle', tone: 1, toneP: 0, el: 0,
        l1Ms: 0, spanMs: 0, t0: 0, ready: false, done: false,
        frames: 0, phases: { L1: 0, L2: 0 }, skelScale: 1
    };
    // ★ 共享相位真源：m15 每帧把 skelScale/tone 等写入，供 m14-wb-reveal 的 pushUniform 读取；
    //   安全默认 skelScale=1.0（不收细），即便 m15 未就绪也无副作用。
    window.__wbPhase = window.__wbPhase || { revealK: 1, tone: 1, skelScale: 1, phase: 'off' };

    /**
     * ★★ tone 覆盖（验收用，默认 null ⇒ 完全走时间轴）。
     *   与 m14-wb-reveal 的 `manual` 水位锁对称。
     *   ★ 为什么必须有它：「色调通道」是 L3 的核心机制，但**它生效与否无法在正常流程里判定**——
     *     tone 抬高与「填充不断把新点加进画面」两个效应同步发生，实测整体亮度与 tone 呈
     *     **强负相关 r=-0.975**（填充稀释压过色调提升），任何基于全流程数据的相关性判据
     *     都会得出「通道失效」的错误结论。只有把 tone 当成**自变量**单独钉住（配合 m14 的
     *     水位锁冻结填充），才能得到确定性对照：同水位下 tone=0.4 与 tone=1.0 的画面亮度比。
     *   ★ 默认 null ⇒ 既有行为零改变。
     */
    var toneOverride = null;

    /** 验收/调试：把色调钉在固定值（null = 交还时间轴） */
    function setToneOverride(v) {
        toneOverride = (v === null || v === undefined) ? null : Math.max(0, Math.min(1, Number(v)));
        if (toneOverride !== null) st.tone = toneOverride;
        return toneOverride;
    }

    /** 骨架槽位边界：`min(count*ratio, SKEL_MAX)`。与桌面「抽样点数取 min」同口径 */
    function recalcSkelK() {
        if (!st.count) { st.skelK = 0; return; }
        st.skelK = Math.max(1, Math.min(SKEL_MAX, Math.round(st.count * st.skelRatio)));
    }

    /**
     * ★★ 时间轴 driver（注册进 m14-wb-reveal，每帧被调用一次）。
     *  @returns {number} 显形进度 0~1（reveal 会乘以 count）
     *
     *  ★★ 为什么自己算 elapsed 而不用 reveal 传进来的：
     *     第一版直接吃 reveal 的 `now - timeline.t0`，结果**永远停在 L1**——
     *     reveal 的 tick 里 `timeline.t0` 的初始化写在 `if (driver)` 分支**之后**
     *     ⇒ 一旦注册了外部 driver，那个分支永不执行 ⇒ t0 恒为 0 ⇒ elapsed 恒为
     *     `now - now = 0` ⇒ el 恒 0 ⇒ 四层卡死在 L1（本脚本 304 个样本全是 L1 就是这么来的）。
     *     与其改 reveal 的分支顺序（会让两个模块的时间基准互相纠缠），不如让 m15 用
     *     自己的 `st.t0`：单一时间源、互不干扰，也避免了「reveal 重入/复位把 m15 一起带走」。
     */
    // ★★ 引擎四层阶段回传父页面（→ chips）：phase 变化时才广播，避免每帧刷消息。
    var _lastWbStage = null;
    function postStage() {
        if (st.phase !== _lastWbStage) {
            _lastWbStage = st.phase;
            try {
                if (window.parent && window.parent !== window) {
                    window.parent.postMessage({ type: 'wb:stage', phase: st.phase, done: st.done, tone: +st.tone.toFixed(3) }, '*');
                }
            } catch (e) { /* 跨域/父窗口不可达：忽略 */ }
        }
    }
    function driver() {
        if (!st.count) return 0;
        if (!st.t0) st.t0 = performance.now();
        var el = (performance.now() - st.t0) * _speed;   // ★ _speed：整体节奏压缩因子（m18 按实际
                                                         //   加载时长设定，防「载完还陪 36s 时间线」）
        st.el = el;

        if (el < st.l1Ms) {
            // ── L1 骨架期：显形推进到骨架边界为止；骨架保持原色（tone=1.0）
            //    ★ 微尘剪影：该期高斯收细成尘埃（skelScale=尘埃系数），复用 demo 微尘点云观感
            st.phase = 'L1';
            st.phases.L1 += 1;
            st.toneP = 0;
            st.tone = toneOverride === null ? 1 : toneOverride;
            st.skelScale = SKEL_DUST_SCALE;
            postStage();
            var r1 = core.revealEase(el / st.l1Ms) * st.skelRatio;
            window.__wbPhase = { revealK: r1, tone: st.tone, skelScale: st.skelScale, phase: st.phase };
            return r1;
        }
        // ── L2 填充期 + L3 色调窗：填充段继续显形，骨架段色调由暗转亮
        st.phase = 'L2';
        st.phases.L2 += 1;
        var ef = el - st.l1Ms;
        var p = clamp01(ef / st.spanMs);
        // ★ 曲线 pow(p, 1.5)：后段发力。线性会把变化均匀摊开 ⇒ 后段每窗口增量不足，
        //   实测被 PSS 阈值卡死（桌面同式，见 pointCloudSkeleton.ts:1443-1447 注释）
        if (toneOverride === null) {
            st.toneP = Math.pow(p, TONE_GAMMA);
            st.tone = TONE_MIN + (1 - TONE_MIN) * st.toneP;
        } else {
            st.toneP = clamp01((toneOverride - TONE_MIN) / (1 - TONE_MIN));
            st.tone = toneOverride;
        }
        // ★ 微尘→写实：尘埃尺寸随填充进度回升（L2 起始=尘埃，L2 末=满尺寸）
        st.skelScale = SKEL_DUST_SCALE + (1 - SKEL_DUST_SCALE) * core.revealEase(p);
        if (p < 1) {
            postStage();
            var r2 = st.skelRatio + (1 - st.skelRatio) * core.revealEase(p);
            window.__wbPhase = { revealK: r2, tone: st.tone, skelScale: st.skelScale, phase: st.phase };
            return r2;
        }
        // ── L4 接管期：显形已满，色调补满（等价于桌面 finishTone() 的收口）
        st.phase = 'L4';
        st.tone = 1;
        st.skelScale = 1;
        st.done = true;
        postStage();
        window.__wbPhase = { revealK: 1, tone: st.tone, skelScale: st.skelScale, phase: st.phase };
        return 1;
    }

    // ==================================================================
    // 3. 引擎绑定：每帧推 uniform + 数据就绪时标定时间轴
    // ==================================================================
    function pushUniform(mat) {
        if (!mat) return;
        try {
            mat.setParameter('uWbSkelK', st.skelK);
            mat.setParameter('uWbTone', st.tone);
        } catch (e) { /* shader 未注入时 setParameter 被忽略 ⇒ 静默 */ }
    }

    function hookRenderer() {
        if (typeof GSplatQuadRenderer === 'undefined') return 'GSplatQuadRenderer 不可见';
        if (GSplatQuadRenderer.prototype.__wbSkeletonHooked) return null;
        var origFrame = GSplatQuadRenderer.prototype.frameUpdate;
        GSplatQuadRenderer.prototype.frameUpdate = function (params) {
            st.frames += 1;
            // ① 数据就绪 ⇒ 标定本模块的时间轴（l1Ms / spanMs 依赖 count）
            var c = this.__wbCount || 0;
            if (c > 0 && !st.ready) {
                st.count = c;
                st.l1Ms = l1MsFor(c);
                st.spanMs = spanMsFor(c);
                recalcSkelK();
                st.ready = true;
                st.done = false;
                st.t0 = 0;
                console.log(TAG + ' 📐 时间轴标定 count=' + c
                    + ' skelK=' + st.skelK + '(' + (st.skelRatio * 100).toFixed(0) + '%)'
                    + ' l1=' + Math.round(st.l1Ms) + 'ms span=' + Math.round(st.spanMs) + 'ms');
            }
            // ② t0 在 count 就绪那一帧尽早落定（driver 内部若还发现 t0 为 0 会自行补设，
            //    两者是同一时间基准，不存在两套时刻）
            if (st.ready && !st.t0) st.t0 = performance.now();
            // ③ ★ 推 uniform 必须在 origFrame **之前**：原先写在渲染调用之后，等于推的是
            //    **上一帧**的 tone。桌面/正常流程下这一帧误差看不出来，但在软件渲染下
            //    一帧 ≈ 1 秒，实测会让色调推进与画面亮度系统性错开（亮度曲线与 tone 的
            //    关系因此变成"滞后对称"的假象）。放在前面才是「当帧生效」。
            if (st.ready) pushUniform(this._material);
            origFrame.call(this, params);
        };
        GSplatQuadRenderer.prototype.__wbSkeletonHooked = true;
        return null;
    }

    var herr = hookRenderer();
    if (herr) {
        console.warn(TAG + ' ⚠️ 渲染器钩子失败（四层降级为原引擎）: ' + herr);
        window.__wbSkeleton = {
            installed: false, reason: herr,
            state: function () { return { installed: false, reason: herr }; },
            reset: function () { return false; },
            setSkelRatio: function () { return false; },
            disable: function () { }
        };
        return;
    }

    // 注册进 m14 的时间轴（★ 必须注册，否则 reveal 用默认单段时间轴，L1 骨架期不会出现）
    reveal.setDriver(driver);

    // ==================================================================
    // 4. 探针（★ 与桌面 `__wbTone` 同名字段，既有 PSS 脚本可跨端直读）
    // ==================================================================
    window.__wbSkeleton = {
        installed: true,

        state: function () {
            return {
                installed: true, ready: st.ready, done: st.done,
                phase: st.phase, count: st.count, skelK: st.skelK,
                skelRatio: st.skelRatio, tone: st.tone, toneP: st.toneP,
                el: Math.round(st.el), l1Ms: Math.round(st.l1Ms), spanMs: Math.round(st.spanMs),
                frames: st.frames, phases: { L1: st.phases.L1, L2: st.phases.L2 }
            };
        },

        /** ★ 与桌面 `__wbTone` 完全同口径（p / tone / el / span / locked / layer） */
        toneProbe: function () {
            return {
                p: +st.toneP.toFixed(3), tone: +st.tone.toFixed(3),
                el: Math.round(st.el), span: Math.round(st.spanMs),
                locked: st.done ? 1 : 0, layer: st.done ? 4 : (st.phase === 'L1' ? 1 : 3)
            };
        },

        /** 复位时间轴（验收脚本多次采样用；等价「重新加载一次加载流程」） */
        reset: function () {
            st.ready = false; st.done = false; st.t0 = 0;
            st.phase = 'idle'; st.tone = 1; st.toneP = 0;
            st.count = 0; st.skelK = 0; st.skelScale = 1;
            window.__wbPhase = { revealK: 1, tone: 1, skelScale: 1, phase: 'off' };
            return true;
        },

        /** 验收/调试：把色调钉在固定值（null = 交还时间轴）。详见 toneOverride 的注释 */
        setToneOverride: function (v) { return setToneOverride(v); },
        setSpeed: function (s) { _speed = Math.max(0.1, Math.min(50, Number(s) || 1)); return _speed; },   // ★ m18 节奏压缩
        toneOverride: function () { return toneOverride; },

        /** 运行时调骨架比例（0.05~0.9）；只影响后续标定，当前 count 已标定则立即重算 */
        setSkelRatio: function (r) {
            var v = Number(r);
            if (!Number.isFinite(v) || v <= 0 || v > 0.9) return false;
            st.skelRatio = v;
            if (st.count) recalcSkelK();
            return true;
        },

        disable: function () { reveal.clearDriver(); st.ready = false; st.done = true; st.tone = 1; }
    };

    console.log(TAG + ' ✅ 已激活（L1 骨架 ' + (SKEL_RATIO * 100).toFixed(0)
        + '% → L2 填充 + L3 色调「' + TONE_MIN + '→1.0」→ L4 接管）');
})();
