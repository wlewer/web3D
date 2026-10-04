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
    /** 微尘剪影期高斯的收细系数（越小越细）。
     *  ★ 2026-09-30 三次校准 0.35→0.05（出帧量化取证定案）：shader 侧尘埃/真实尺度
     *    用 smoothstep(0.05,0.7,wbD) 混合，0.35 落在混合中段 ⇒ L1 实际渲染 ~56% 真实
     *    高斯尺寸 + 48k 点 2.3× 叠层 ⇒ 实测膜帧 grain=0.03 / 均亮 158.8 = 平涂亮面
     *    （对照 demo 膜 grain 0.545 / 均亮 115.4）。0.05 ⇒ blend≈0 ⇒ L1 纯尘埃点
     *    （wbDepth×0.0009 屏幕恒定点径，σ≈0.9px 留暗隙出颗粒感），与 demo「全点都是 1.3~2.5px 尘点」语义一致。
     *    亮度/alpha 校准见 m14 注入注释（alpha 地板 0.50 对齐 demo DUST_OPACITY=0.5）。 */
    var SKEL_DUST_SCALE = 0.05;
    /** L1 微尘暖调掺色比（2026-09-30 三点出帧标定）：demo 微尘带场景暖色（sat 31.6/彩%28.2）。
     *  0=纯灰（实测 sat 2.3 冷灰）、1=纯真实色（配 ×0.45 暗化实测过暗 lum51/sat42.5）；
     *  0.35 插值 ⇒ 预测 sat≈32/均亮≈114 对齐 demo。L2→L4 colorMix 随 toneP 回升 1。 */
    var DUST_COLOR_TINT = 0.35;
    var _speed = 1;               // ★ 节奏压缩因子（>1 = 快进）。附加 API：不改 demo 曲线，只缩放时间轴
    var _durLocked = false;       // ★ 用户显式定过时长（setDuration）⇒ m18 自动压缩让位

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
        frames: 0, phases: { L1: 0, L2: 0 }, skelScale: 1, colorMix: 1
    };
    // ★ 共享相位真源：m15 每帧把 skelScale/tone 等写入，供 m14-wb-reveal 的 pushUniform 读取；
    //   安全默认 skelScale=1.0（不收细），即便 m15 未就绪也无副作用。
    window.__wbPhase = window.__wbPhase || { revealK: 1, tone: 1, skelScale: 1, colorMix: 1, phase: 'off' };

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
    // ★★ 2026-10-01 对齐 demo「hold 语义」（修「中途闪烁、写实重刷」）：
    //   demo（桌面真源）的四层 = A 抽样骨架 → **B 全量解码打包** → C 渐现 ramp ⇒
    //   填充期数据已全部就位，绝无新内容突入。引擎此前 count>0 即开跑时间轴，
    //   流式模型边下边填 ⇒ L2 期间新数据不断突入 ⇒ 用户截图实证「中途闪烁、写实重刷」。
    //   现按 demo 语义补 hold：count 未稳定（<800ms 无增长）⇒ 钳在 L1 plateau
    //   （骨架随流生长，观感自然）；到齐才放行 L2 完整 ramp（释放时把 t0 归到 L2 起点）。
    var _lastCount = 0, _lastCountAt = 0, _released = false;
    /**
     * ★★ hold 上限（2026-10-01）：hold 的目的是「数据未到齐前不放行 L2，避免填充期新数据突入
     *   （用户实证：中途闪烁、写实重刷）」。但**绝不能无限期 hold**——
     *   超大流式模型（如 434MB 的悟空）下载以分钟计，hold 会让画面**长时间停在 L1 灰色微尘态**，
     *   观感是「整体灰白、始终不写实」（用户同一批反馈）。
     *   ⇒ 超时即放行：宁可承受少量后期数据突入，也不能让画面一直灰着。
     *   12s 是折中：够覆盖常规 SOG（40MB 级约数秒）的下载尾巴，又不至于让巨模型干等。
     *   可用 m18/后台节奏参数继续调优（属调参，不属结构）。
     */
    var HOLD_MAX_MS = 12000;
    /**
     * ★★ L1 最短观赏时长（2026-10-04，用户令「避免一层一晃而过」）：
     *   一次性计数模型（spz/sog 解码一次到位）数据瞬间到齐 ⇒ hold 只剩 ~0.8s
     *   ⇒ L1 灰尘骨架平台期一闪而过（实测 0.0s，探针坐实）。现在保证 L1 平台期
     *   **至少 3s**：骨架膜成形可感，之后才放行 L2 填充。流式模型不受影响
     *   （它们的 hold 本来就长，由 HOLD_MAX_MS 兜底）。
     */
    var L1_MIN_WATCH_MS = 3000;
    function dataSettled(c) {
        var now = performance.now();
        if (c !== _lastCount) { _lastCount = c; _lastCountAt = now; }
        return (now - _lastCountAt) >= 800;
    }

    function driver() {
        if (!st.count) return 0;
        if (!st.t0) st.t0 = performance.now();
        // ★ hold：数据未到齐（或 L1 平台期未满最短观赏时长）⇒ 钳在 L1 plateau，不放行 L2
        var heldMs = performance.now() - (st.t0 || performance.now());
        if (!_released && (heldMs < L1_MIN_WATCH_MS
            || (!dataSettled(st.count) && heldMs < HOLD_MAX_MS))) {
            st.phase = 'L1';
            st.phases.L1 += 1;
            st.toneP = 0;
            st.tone = toneOverride === null ? 1 : toneOverride;
            st.skelScale = SKEL_DUST_SCALE;
            st.colorMix = DUST_COLOR_TINT;
            postStage();
            var rh = core.revealEase(1) * st.skelRatio;   // 骨架边界（plateau）
            window.__wbPhase = { revealK: rh, tone: st.tone, skelScale: st.skelScale, colorMix: st.colorMix, phase: st.phase };
            return rh;
        }
        // ★ 释放瞬间：t0 归到「L2 起点」，保证 L2 完整走完（demo：数据齐 → ramp 才开始）
        if (!_released) { _released = true; st.t0 = performance.now() - st.l1Ms / (_speed > 0 ? _speed : 1); }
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
            st.colorMix = DUST_COLOR_TINT;   // ★ 暖调掺色（纯灰 sat2.3 与 demo 31.6 差距大，见常量注释）
            postStage();
            var r1 = core.revealEase(el / st.l1Ms) * st.skelRatio;
            window.__wbPhase = { revealK: r1, tone: st.tone, skelScale: st.skelScale, colorMix: st.colorMix, phase: st.phase };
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
        // ★ 微尘暖调→真实色：colorMix 从 TINT(0.35) 随 toneP 回升 1（L1 已带 35% 真实色相，
        //   对应 demo 填充期把薄膜基色逐点改写成真实色 liftColor(c)）
        st.colorMix = DUST_COLOR_TINT + (1 - DUST_COLOR_TINT) * st.toneP;
        if (p < 1) {
            postStage();
            var r2 = st.skelRatio + (1 - st.skelRatio) * core.revealEase(p);
            window.__wbPhase = { revealK: r2, tone: st.tone, skelScale: st.skelScale, colorMix: st.colorMix, phase: st.phase };
            return r2;
        }
        // ── L4 接管期：显形已满，色调补满（等价于桌面 finishTone() 的收口）
        st.phase = 'L4';
        st.tone = 1;
        st.skelScale = 1;
        st.colorMix = 1;
        st.done = true;
        postStage();
        window.__wbPhase = { revealK: 1, tone: st.tone, skelScale: st.skelScale, colorMix: st.colorMix, phase: st.phase };
        return 1;
    }

    // ==================================================================
    // 3. 引擎绑定：每帧推 uniform + 数据就绪时标定时间轴
    // ==================================================================
    function pushUniform(mat) {
        if (!mat) return;
        try {
            mat.setParameter('uWbSkelK', st.skelK);
            // ★ 色调空间转换（2026-09-30 量化取证）：时间轴的 tone 语义 = demo 的**线性空间**
            //   乘数（three.js 材质 color.setScalar(tone) 在线性工作空间相乘），而引擎注入点
            //   的 gaussianColor 已是 gamma/sRGB 输出空间 ⇒ 直接乘 0.4 会比 demo 暗 1.7×
            //   （demo fill 起点 ≈ encode(0.29×0.4)≈96，直乘只有 74×0.4≈30）。
            //   换算：gamma 空间乘数 = tone^(1/2.2) ≈ pow(tone, 0.4545)——验证 tone=0.4：
            //   0.585×0.66≈0.386→98 ≈ demo 96 ✓。tone=1 恒等 ✓；toneProbe 仍报线性原值，
            //   探针语义与桌面 PSS 脚本完全兼容。
            mat.setParameter('uWbTone', Math.pow(st.tone, 0.4545));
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
                // ★★ 2026-10-02 节奏可调（用户诉求「又快又慢调整」；方案 P4 的最小落地）。
                //   起因：悟空（434MB）终态正确（彩色），但 L1/L2 尘埃期**长达数十秒**
                //   （spanMs=34000）⇒ 观感是「一直灰着、迟迟不上色」。
                //   demo 同规模（179 万点）全程 45s 是**含解码+骨架+填充+纹理+真高斯渐现**，
                //   并非把 34s 全花在灰度上——所以「灰多久」应当可调，而不是写死。
                //   开关（不改码）：URL ?wbspan=<秒> 直接指定 L2 时长；?wbspeed=<倍率> 整体加速。
                //   两者都不影响终态（L4 恒为全量原画质红线）。
                try {
                    var sp = parseFloat(new URLSearchParams(location.search).get('wbspan') || '');
                    if (Number.isFinite(sp) && sp > 0) st.spanMs = sp * 1000;
                    var sd = parseFloat(new URLSearchParams(location.search).get('wbspeed') || '');
                    if (Number.isFinite(sd) && sd > 0) _speed = Math.max(0.1, Math.min(50, sd));
                } catch (e) { /* 非浏览器/解析失败 ⇒ 用默认节奏 */ }
                recalcSkelK();
                st.ready = true;
                st.done = false;
                st.t0 = 0;
                _released = false;                            // ★ 新模型 ⇒ hold 重新武装（等数据到齐再放行 L2）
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
            st.phase = 'idle'; st.tone = 1; st.toneP = 0; st.colorMix = 1;
            st.count = 0; st.skelK = 0; st.skelScale = 1;
            window.__wbPhase = { revealK: 1, tone: 1, skelScale: 1, phase: 'off' };
            return true;
        },

        /** 验收/调试：把色调钉在固定值（null = 交还时间轴）。详见 toneOverride 的注释 */
        setToneOverride: function (v) { return setToneOverride(v); },
        setSpeed: function (s) { _speed = Math.max(0.1, Math.min(50, Number(s) || 1)); return _speed; },   // ★ m18 节奏压缩
        /**
         * ★★ 2026-10-04 新增：观赏时长（用户需求「四层要有动态观赏价值，别两三秒演完」）。
         *   把「L1+L2 的总演出时长」**直接定为** sec 秒——实现上换算成 _speed 压缩因子
         *   （_speed = 基准总时长 / 目标总时长），与 m18 的 setSpeed 走同一通道：
         *   · m18 的节奏压缩是一次性的（speedSet 守卫），面板/URL 在其后调用 ⇒ 后者赢，无竞争；
         *   · 只缩放时间轴，不动任何画质参数 ⇒ 终态全量原画质红线安全（与 setSpeed 同款纪律）；
         *   · 流式模型（speed 恒 1 随数据生长）同样适用：hold 释放后按此时长收口。
         * @param {number} sec 目标总时长（秒），可用域 3~120
         * @returns {number} 生效后的 _speed（便于验收断言）
         */
        setDuration: function (sec) {
            var v = Number(sec);
            if (!Number.isFinite(v)) return _speed;
            v = Math.max(3, Math.min(120, v));
            _durLocked = true;            // ★ 用户显式定时长 ⇒ m18 自动压缩让位（见 durationLocked）
            // 基准总时长 = 当前标定的 l1Ms + spanMs（未标定时用常量近似，count 就绪后会重设）
            var base = ((st.l1Ms || 2100) + (st.spanMs || 34000));
            _speed = Math.max(0.1, Math.min(50, base / (v * 1000)));
            console.log(TAG + ' ⏱ 观赏时长 → ' + v + 's（_speed=' + _speed.toFixed(3) + '）');
            return _speed;
        },
        /** m18 据此让位：用户已手动定时长 ⇒ 不再做加载时长自动压缩 */
        durationLocked: function () { return _durLocked; },

        /**
         * ★★ 2026-10-04 新增：四层**从头重播**（时长/策略切换后面板调用）。
         *   【为什么必须有它】此前 m24 切策略只 `setProgress(0)+auto()`（m14 侧），那只能
         *   重置「水位」——m15 的时间轴若已走到 done，driver 下一帧仍返回 1 ⇒ 画面立刻
         *   跳回满模，「重播」名存实亡（只对未放完的模型碰巧有效）。
         *   做法：只退标定位（ready/done/t0/_released），**不清 count** ⇒ 帧钩子下一帧
         *   重新标定 l1Ms/spanMs 并从 0 重启时间轴（hold 重新武装，等价重新加载的观感）。
         */
        replay: function () {
            if (!st.count) return false;
            st.ready = false; st.done = false; st.t0 = 0;
            st.phase = 'L1'; st.tone = 1; st.toneP = 0;
            st.skelScale = SKEL_DUST_SCALE; st.colorMix = DUST_COLOR_TINT;
            _released = false;
            try { reveal.setProgress(0); } catch (e) { /* m14 未就绪 ⇒ 忽略 */ }
            try { reveal.auto(); } catch (e) { /* 同上 */ }
            console.log(TAG + ' ▶ 四层重播（count=' + st.count + '）');
            return true;
        },
        /**
         * ★★ 2026-10-01 新增：把相位时间轴**直接推到 L4**（供 m18 快进时同步调用）。
         * 【为什么必须存在——「满屏噪点」失步态的根因】
         *   m18 数据到齐快进 = setProgress(1)（锁满水位）+ setToneOverride(1)（提亮），
         *   只收口了「水位 + tone」两个维度；而**尘埃尺寸 skelScale 由本模块时间轴驱动**。
         *   流式模型数据到得比时间轴快时：uRevealP=1（全揭示）+ tone=1（全亮）
         *   + skelScale 仍停在尘埃值 ⇒ **所有泼溅以尘埃尺寸渲染 = 满屏噪点、结构隐约可见**
         *   （用户截图：茶馆 showcase 全画面颗粒噪点，正是这个失步态）。
         * 【做法】把 st.t0 回拨到「时间轴终点之后」⇒ driver 下一帧 el ≥ l1Ms+spanMs
         *   ⇒ 自然落入 L4 分支（skelScale=1 / tone=1 / colorMix=1 / done=true / postStage 广播）。
         *   不绕过 driver、不另设旁路状态 ⇒ 相位仍由单一时间源产出，无第二真源。
         */
        fastForward: function () {
            var endMs = (st.l1Ms || 0) + (st.spanMs || 0) + 500;
            var sp = _speed > 0 ? _speed : 1;
            st.t0 = performance.now() - endMs / sp;      // ⇒ 下一帧 el = endMs ⇒ L4
            st.done = true;
            _released = true;                             // ★ 快进绕过 hold（否则释放逻辑会把 t0 拉回 L2 起点）
            return true;
        },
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
