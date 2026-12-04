/**
 * m27-wb-octree-fx.js — LOD/octree 路线显形特效（图案切换）· WGSL hybrid 材质注入
 * =============================================================================================
 * 【为什么需要这个 mod】（2026-10-11 实测定性）
 *   右侧显形特效面板（m24）的完整链路 = m23 策略算 rank → m22 重建 uWbOrder 纹理 →
 *   m14 GLSL 显形闸门 —— 全部挂在单一 GSplat 资源 + GSplatQuadRenderer（GLSL 材质）上。
 *   LOD 路线（lod-meta.json → GSplatOctreeResource 分块流式 + GSplatHybridRenderer WGSL 材质）
 *   没有任何 quad renderer ⇒ m22 守卫 `not-ready` ⇒ m24 早退 ⇒ 图案切换点了没反应（用户实测）。
 *   本 mod = 方案文档规划 m17 的落地实现（m17 文件名已被 m17-wb-loop.js 占用 ⇒ 编号 m27）。
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════
 * ★★ v2（2026-10-13）：把「非 LOD(quad/GLSL) 的四层观感」对等移植到 LOD 路线
 *   v1 只有「图案 key + 线性水位 0→1」⇒ LOD 下观感是"整体淡入"，**看不出层次**。
 *   v2 补齐三个缺失的观感维度（★ 常量与公式全部与 m15-wb-skeleton / m14-wb-reveal 同口径）：
 *
 *   ① 【四层时间轴】与 m15 driver 同式：
 *        L1 微尘平台：revealK = revealEase(1) * SKEL_RATIO = 0.35（钳住），
 *              直到 heldMs ≥ L1_MIN_WATCH_MS(3000) 且数据沉降（count 连续 800ms 不涨），
 *              或 heldMs ≥ HOLD_MAX_MS(12000) 强制放行（防巨模型永久灰屏）。
 *        L2 填充：p = clamp01(ef / spanMs)，revealK = 0.35 + 0.65 * revealEase(p)
 *              spanMs = clamp(9000, 34000, FILL_TONE_MS + count/18)
 *        L4 接管：revealK = 1（满量）
 *
 *   ② 【尺寸通道 · 新 uniform wbSkelScale】对标 m14 的 gsplatCornerVS 尘埃坡道：
 *        quad 侧 = mix(vec3(wbDepth*0.0009), scale, smoothstep(0.60,0.95,wbD))
 *      ⇒ 屏幕恒定 σ≈0.676px（引擎内部像素单位下角半径 ≈ 5.4）。
 *      WGSL 侧同义实现：把 cornerClipped 缩到「角半径 ≤ wbDustPx」，且**不小于原尺寸**
 *      （小高斯不动，只收细大的 ⇒ 绝不会因放大而糊）。wbSkelScale=1（L4）时系数恒为 1。
 *
 *   ③ 【色调通道 · 新 uniform wbTone / wbColorMix】与 m14 注入式逐字对齐：
 *        rgb = mix(vec3(0.45,0.455,0.46), rgb, colorMix) ; rgb *= tone ;
 *        a  *= mix(0.60, 1.0, smoothstep(0.60, 0.95, skelScale))
 *      JS 侧沿用 m15：L1 tone=1/colorMix=0.35；L2 toneP=p^1.5、tone=0.4+0.6·toneP、
 *      colorMix=0.35+0.65·toneP；L4 全 1。tone 下发前按 m14 口径做 gamma 换算 ^0.4545。
 *
 *   ④ 【注入可靠性 · 验收 C】三重校验 + 自动回滚：
 *        · 写入注册表后**回读**（patch-not-persisted ⇒ 不生效，如实报 false）
 *        · 包 GPUDevice.createShaderModule + getCompilationInfo() ⇒ 统计
 *          compiledWithFx（编译产物里真的有 wbFxOn）/ compiledWithoutFx / compileErrors
 *        · 一旦捕获到**源自本 mod 注入**的 WGSL 编译错误 ⇒ revertPatch()：
 *          还原注册表原始源串 + 对所有已注册材质下发 wbFxOn=0 ⇒ 引擎原生全量显形，绝不黑屏
 * ════════════════════════════════════════════════════════════════════════════════════════════
 *
 * 【怎么做到（零 vendor 结构改动 · 零 bind group 布局改动）】
 *   1. WGSL 源串补丁：改 ShaderChunks(WGSL) 注册表里的 `gsplatHybridVS` 源串，
 *      注入 12 个 material uniform + 显形闸门 + 尘埃收细 + 色调调制。时机 = director
 *      的 'material:created'（必然早于该材质的首次编译）。
 *      ★ 依据：hybrid 自身就用 material.setParameter("clipToViewZ") 驱动源串里声明的
 *        uniform ⇒ 反射机制对新增 uniform 同样成立，不需要碰手写 BindGroupFormat 表。
 *   2. 每帧推送：包装 GSplatHybridRenderer.prototype.setHybridSortedRendering +
 *      GSplatOctreeInstance.prototype.updateLod ⇒ 向材质推 uniforms（后者才保证逐帧实时）。
 *   3. 策略 v1（shader 内计算 key，免 CPU 逐点 rank / 免新增纹理）：
 *        random     hash(cacheIdx+seed)
 *        sequential cacheIdx / 总点数
 *        radial     |world-center|/radius（world = wbInvVP × clip）
 *        block      world 网格 hash
 *   4. 向通用图案切换门面(__wbPattern)注册 octree(WGSL) handler：面板(m24)只调
 *      window.__wbPattern.setStrategy(key)，门面按 active 路线分发 —— octree 模式走本 mod，
 *      quad/GLSL 模式由 m22 注册的 handler 接管（两条路线互不影响）。
 *   5. 水位自驱动：rAF 时间轴，按需渲染下重播期间强制 app.renderNextFrame=true。
 *
 * 【红线（继承 m16/m22/m23 纪律）】
 *   · fail-soft：任一步失败写 STATE.reason 并回落引擎原生行为，绝不抛错断渲染。
 *   · 未注入 / 已回滚 ⇒ wbFxOn 恒为 0 ⇒ 闸门、收细、色调三处全部不生效（原生画质）。
 *   · 终态全量原画质：progress=1 时 key<=1 恒真、wbSkelScale=1、wbTone=1 ⇒ 全部点可见。
 *   · PICK/SHADOW/PREPASS pass 不做闸门/收细/色调（拾取必须全量）——WGSL 用 pass 宏守卫。
 *   · 不改 vendor-engine.js / m13~m15 / m22 / m24 一行代码。
 *   · 不广播 'wb:stage'：LOD 揭幕归 m27 的 coarseReady 通道（父页已按 isLodContent 关闸）。
 */
(function () {
    'use strict';

    var TAG = '[wb:octree-fx]';
    if (window.__wbOctreeFxProbe) return;
    window.__wbOctreeFxProbe = true;

    // ★ 海报→LOD 无缝衔接判定（2026-10-12）：m10 在首个 frame:ready 的 frameend 就
    //   fire('firstFrame') ⇒ m03 initPoster 立即撤海报；但 octree 流式首帧常常还没有
    //   任何瓦片上屏 ⇒ 撤海报=黑屏。octree 路线由 m27 接管海报时序（见 posterTakeover）。
    var _hasPoster = false, _isLodContent = false;
    try {
        var _sseCfg = window.sse && window.sse.config;
        _hasPoster = !!(_sseCfg && _sseCfg.poster);
        _isLodContent = !!(_sseCfg && /lod-meta\.json/i.test(String(_sseCfg.contentUrl || '')));
    } catch (e) { /* 取不到 config ⇒ 视为无海报，维持原时序 */ }
    /** 是否有海报（config 兜底 + 父页 DOM 兜底）——决定「首揭满态直出」与「等待撤海报」。 */
    function posterPresent() {
        if (_hasPoster) return true;
        try { return window.parent !== window && !!window.parent.document.querySelector('.sg-modal-poster'); } catch (e) { return false; }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 0. 四层节奏常量（★ 与 m15-wb-skeleton 完全同口径，勿随手改数值）
    // ════════════════════════════════════════════════════════════════════════
    // ★ v3：octree.assetLoader 引用（模块级，**不放 STATE**——STATE 会被 state()
    //   JSON.stringify 全量序列化，loader 引用含 Entity 循环链 ⇒ 直接抛
    //   「Converting circular structure to JSON」打崩 m24 面板/探针读取）。
    var _loaderRef = null;
    // ★ v3.1 排障导出：最近一帧**真写进材质**的 GLSL 回落值（证明通道不是死代码）
    var _lastGlsl = { p: null, dust: null, cmix: null, tone: null, running: false, mats: 0 };
    var _lastRenderer = null;   // 最近一次 updateLod 的 renderer（tick 补推时用）
    var _lastPush = null;       // ★ v5.3 最近一帧推到 GPU 材质的 uniform 回读（排障「图案不对应」）
    window.__wbOctreeFxGlsl = function () { return JSON.parse(JSON.stringify(_lastGlsl)); };
    window.__wbOctreeFxLastPush = function () { return _lastPush ? JSON.parse(JSON.stringify(_lastPush)) : null; };
    window.__wbOctreeFxLastRenderer = function () { return _lastRenderer || null; };   // ★ v5.3 排障：渲染器对象直查
    window.__wbOctreeFxMaterials = function () { return _fxMats.slice(); };             // ★ v5.3 排障：已注册材质列表
    /** 骨架/微尘段占全量的比例（m15 `SKEL_RATIO` ← 桌面 OUTLINE_RATIO） */
    var SKEL_RATIO = 0.35;
    /** L1 微尘收细系数（m15 `SKEL_DUST_SCALE`，三次出帧标定） */
    var SKEL_DUST_SCALE = 0.05;
    /** L1 微尘灰基掺真实色的比例（m15 `DUST_COLOR_TINT`） */
    var DUST_COLOR_TINT = 0.35;
    /** ★★ 尘埃→写实「交接时刻」（2026-10-19 #颗粒膜；完整病灶量化与 demo 依据见 m15
     *  同名常量注释——两处常量必须同值同改，否则 quad/LOD 两条路线观感分叉）：
     *  旧曲线 sk 匀速穿过交接窗 ⇒ 填充后 1/3 是「半大不小团块」（实测 L2 中段 grain=0.076
     *  < L4 终态 0.091）；现改为填充前段钉纯尘埃、后段快速交接（对齐 demo
     *  startTexturePhase 的「薄膜全程均匀尘埃、末期快速转写实」）。L4 终态全 1 红线不变。
     *  ★★ 2026-10-21 用户定稿：**0.85 → 0.60**（填充后段 40% 交接，凝结波 ≈5s，更有
     *  「逐渐凝结」的观赏余韵）。★ 本常量必须与 m15-wb-skeleton.js 的 SKEL_HANDOVER_P
     *  **同值同改**，否则 quad 与 LOD 两条路线观感分叉（详见规范 §6.5.6）。 */
    // ★ 2026-11-19 四段定稿（覆盖上面 2026-10-21 的 0.60 口径）：
    //   L2/L3 全程保持颗粒（点径 0.05），只在 L4 前 15% 凝结成写实 ⇒「形→量→色→实」。
    //   此前曾误写 0.30 与 m15 分叉；现在两处均为 0.85（guard 有断言）。
    var SKEL_HANDOVER_P = 0.85;
    /** ★ 2026-11-19 四段语义：L3「上色」起点（L2 相对进度），与 m15 同值同改。 */
    var L3_START_P = 0.60;
    /** L3 起点处的掺色比例（L2 末的低饱和底色，不是纯灰）。 */
    var L3_COLOR_TINT = 1.0;
    /** L3「上色」最短停留（墙钟毫秒；与 m15 同值）。防止时长压缩把 L3 压成一闪而过。 */
    var L3_MIN_MS = 1500;
    /** ★ 2026-11-21 诊断旋钮 `?wbdbgskel=<0~1>`：把 skelScale（尘埃量）钉在指定值，
     *   用于隔离「微尘通道」与「闸门/流式」谁是黑屏主因；iframe 与父页 URL 均可。
     *   负数或不填 = 关闭（生产默认）。 */
    var DBG_SKEL = (function () {
        try {
            var q = '';
            try { q = location.search || ''; } catch (e0) { /* ignore */ }
            var m = /[?&]wbdbgskel=([0-9.]+)/.exec(q);
            if (!m) { try { m = /[?&]wbdbgskel=([0-9.]+)/.exec(window.parent.location.search || ''); } catch (e1) { /* 跨域忽略 */ } }
            if (!m) return null;
            var v = parseFloat(m[1]);
            return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : null;
        } catch (e) { return null; }
    })();
    /** L2 填充期色调起点（m14 `uWbTone` ← 桌面 FILL_TONE_MIN） */
    var TONE_MIN = 0.55;
    /** 色调窗时长基数（桌面 FILL_TONE_MS） */
    var TONE_BASE_MS = 5000;
    /** 色调曲线 γ（m15 `TONE_GAMMA` ← 桌面 p^1.5，后段发力） */
    var TONE_GAMMA = 1.5;
    /** L2 填充展示期自适应 clamp（m15 SPAN_MIN/MAX_MS）
     *  ★ 2026-10-14 实证收紧 MAX：旧 34000 对 500 万点模型算出 34s 填充（count/18=277s 被 clamp
     *    到上限）⇒ 海报撤后要 ~20-34s 才满模，「十来秒还糊」的元凶。实测 wbspan=8（12s 满模）
     *    画面明显更早可看（tests/probe-span-tune.mjs 对比曲线）。瓦片未到齐时点会随后到齐补显，
     *    无黑屏风险；仍可用 ?wbspan=N/?wbspeed=N 逐模型覆写。 */
    var SPAN_MIN_MS = 9000;
    var SPAN_MAX_MS = 12000;
    /** L1 时长 clamp（m15 L1_MIN/MAX_MS） */
    var L1_MIN_MS = 1200;
    var L1_MAX_MS = 3000;
    /** L1 平台期最短观赏时长（m15 `L1_MIN_WATCH_MS`，用户令「避免一晃而过」） */
    var L1_MIN_WATCH_MS = 3000;
    /** 数据未到齐时的 hold 上限（m15 `HOLD_MAX_MS`） */
    var HOLD_MAX_MS = 12000;
    /** count 沉降窗口（m15 `dataSettled`） */
    var SETTLE_MS = 800;
    /** 单帧间隔 > 此值 ⇒ 认定主线程被独占（m15 `STALL_GAP_MS`） */
    var STALL_GAP_MS = 3000;
    /** 阻塞帧保留的时长（m15 `STALL_KEEP_MS`） */
    var STALL_KEEP_MS = 1000;
    /**
     * L1 尘埃点**角半径**（引擎内部像素单位：1 单位 ≈ 0.5 真实屏幕像素）。
     * 对标 quad 侧 `wbDepth * 0.0009` ⇒ σ≈0.676px ⇒ 角半径 = 4σ / 0.5 ≈ 5.4。
     * ★ 只收细、不放大：newLen = min(原长, DUST_PX)。真机调参：?wbdustpx=<0.5~12>
     */
    var DUST_PX = 5.4;

    /** URL 数值覆盖（真机调参不改码；解析失败 ⇒ 用默认）
     *  ★ 2026-11-21：iframe 自身或**父页** URL 均可（showcase 的 iframe 不会透传未知参数，
     *    探针/排障要能在父页 URL 上直接调旋钮）。 */
    function numParam(name, def) {
        try {
            var v = parseFloat(new URLSearchParams(location.search).get(name) || '');
            if (Number.isFinite(v)) return v;
            var pv = parseFloat(new URLSearchParams(window.parent.location.search).get(name) || '');
            return Number.isFinite(pv) ? pv : def;
        } catch (e) { return def; }
    }
    DUST_PX = Math.max(0.5, Math.min(12, numParam('wbdustpx', DUST_PX)));
    // ★ 2026-10-21 路径 A：尘埃期硬颗粒圆盘阈值。gaussianUV 为片段局部坐标，A=gaussianUV²=1 即高斯
    //   自然边；>阈值即 discard ⇒ 把软高斯裁成硬圆（m31 同款 1.3px 硬点质感）。零坐标依赖、复用同一 splat。
    var WB_DUST_DISC2 = 0.78;
    WB_DUST_DISC2 = Math.max(0.4, Math.min(0.98, numParam('wbdustdisc', WB_DUST_DISC2)));
    var _speed = Math.max(0.1, Math.min(50, numParam('wbspeed', 1)));   // 观赏节奏压缩（m18 同通道）
    var WB_TINT = numParam('wbtint', 0) >= 0.5 ? 1 : 0;   // ★ 排障反相闸（默认 0=关，零回归）
    var _spanOverrideSec = numParam('wbspan', 0);                        // >0 ⇒ 直接指定 L2 时长(秒)

    // ★★ v5.2 总观赏时长联动（2026-10-14 抽帧+面板代码实锤）：
    //   m24 的「时长圆钮」（8s/15s/30s/auto）写 localStorage['wb:fxdur']、URL `?wbdur=` 同源，
    //   但此前**只对 quad 路线生效**（sk=__wbSkeleton.setDuration），octree 路线的 m27 完全无视
    //   ⇒ 面板显示 8s、实际 L1(3~12s 等数据沉降) + L2(上限 12s) 能演到 20s+，UI 与实际对不上。
    //   这里让 m27 认同一份真源：在总时长内分完 L1 与 L2（L1≤30% 且≤3s，其余给填充）。
    function resolveDurMs() {
        // ★ 2026-11-21 单一真源：URL > 父页 URL > localStorage（m14-wb-core）
        var k = coreApi();
        if (k && typeof k.wbResolveDurSec === 'function') {
            var sec = k.wbResolveDurSec();
            return (sec > 0) ? sec * 1000 : 0;
        }
        // —— 以下仅为 core 未加载时的同值兜底 ——
        var s = 0;
        var m = /[?&]wbdur=(\d+(?:\.\d+)?)\b/.exec(location.search);
        if (m) s = Number(m[1]);
        try {
            var pm = /[?&]wbdur=(\d+(?:\.\d+)?)\b/.exec((window.parent !== window) ? window.parent.location.search : '');
            if (pm) s = Number(pm[1]);
        } catch (e0) { /* 跨域忽略 */ }
        if (!(s > 0)) {
            try { var ls = localStorage.getItem('wb:fxdur'); if (ls && Number(ls) > 0) s = Number(ls); } catch (e) { /* ignore */ }
        }
        return (s > 0) ? s * 1000 : 0;
    }
    var DUR_TOTAL_MS = resolveDurMs();
    function l1WatchMs() {
        // ★ 2026-11-21 与 m15 同一公式（core.wbL1CapMs）：定档 25%、≤3s、≥800ms
        var k = coreApi();
        if (k && typeof k.wbL1CapMs === 'function') return k.wbL1CapMs(DUR_TOTAL_MS);
        if (DUR_TOTAL_MS > 0) return Math.max(800, Math.min(L1_MIN_WATCH_MS, DUR_TOTAL_MS * 0.25));
        return L1_MIN_WATCH_MS;
    }
    function l1HoldMaxMs() {
        // 等数据沉降的 hold 上限：定时长时不再拖到 12s（否则总时长必然爆表）
        if (DUR_TOTAL_MS > 0) return l1WatchMs();
        return HOLD_MAX_MS;
    }

    function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
    function wbSmooth(x, a, b) { var t = (x - a) / (b - a); t = t < 0 ? 0 : (t > 1 ? 1 : t); return t * t * (3 - 2 * t); }

    /** 与 m14-wb-core 同口径；core 不可达时用同值兜底（★ 数值不可漂移） */
    function coreApi() { return (typeof window !== 'undefined' && window.__wbCore) ? window.__wbCore : null; }
    function rampMsFor(c) {
        var k = coreApi();
        if (k && typeof k.rampMsFor === 'function') return k.rampMsFor(c);
        if (c >= 4e6) return 9000;
        if (c >= 1.5e6) return 6000;
        return 3800;
    }
    function revealEase(k) {
        var c = coreApi();
        if (c && typeof c.revealEase === 'function') return c.revealEase(k);
        return Math.pow(clamp01(k), 0.9);
    }
    function toneMinVal() { var c = coreApi(); return (c && typeof c.FILL_TONE_MIN === 'number') ? c.FILL_TONE_MIN : TONE_MIN; }

    /**
     * ★★ 2026-11-22 档案驱动：分层观感锚点（m38 下发；字段/默认与 m15 同口径）。
     *   L1.tone / L1.colorMix / L2.tone / L2.colorMix / L3.colorMix / L4.tone / L4.colorMix / L4.skelScale
     *   ★ LOD 路线的 skelScale 在 L1~L3 恒为 1.0（2026-11-21「全量模型 + 分级调色」，不缩点），
     *     故这里只有 L4.skelScale 生效；不给值时数值与改前完全一致。
     */
    var tierStyle = { L1: {}, L2: {}, L3: {}, L4: {} };
    function _clampNum(v) {
        var n = Number(v);
        return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : null;
    }
    function _sty(key, field, dflt) {
        var v = tierStyle[key] && tierStyle[key][field];
        return (typeof v === 'number') ? v : dflt;
    }
    function tierStyleSnap() {
        return {
            L1: Object.assign({}, tierStyle.L1), L2: Object.assign({}, tierStyle.L2),
            L3: Object.assign({}, tierStyle.L3), L4: Object.assign({}, tierStyle.L4)
        };
    }
    function setTierStyle(styles) {
        if (styles === null) {
            tierStyle = { L1: {}, L2: {}, L3: {}, L4: {} };
        } else if (styles && typeof styles === 'object') {
            ['L1', 'L2', 'L3', 'L4'].forEach(function (k) {
                var src = styles[k];
                if (!src || typeof src !== 'object') return;
                ['tone', 'colorMix', 'skelScale'].forEach(function (f) {
                    if (!(f in src)) return;
                    var n = _clampNum(src[f]);
                    if (n === null) return;
                    tierStyle[k][f] = n;
                });
            });
        }
        var snap = tierStyleSnap();
        console.log(TAG + ' 🎛 分层观感锚点(LOD): ' + JSON.stringify(snap));
        return snap;
    }
    function toneBaseMs() { var c = coreApi(); return (c && typeof c.FILL_TONE_MS === 'number') ? c.FILL_TONE_MS : TONE_BASE_MS; }

    function l1MsFor(c) { return Math.max(L1_MIN_MS, Math.min(L1_MAX_MS, rampMsFor(c) * SKEL_RATIO)); }
    function spanMsFor(c) {
        if (_spanOverrideSec > 0) return _spanOverrideSec * 1000;                  // 手动 wbspan 优先
        if (DUR_TOTAL_MS > 0) return Math.max(1500, DUR_TOTAL_MS - l1WatchMs());    // ★ v5.2 总时长联动
        return Math.max(SPAN_MIN_MS, Math.min(SPAN_MAX_MS, toneBaseMs() + c / 18));
    }

    // ════════════════════════════════════════════════════════════════════════
    // 1. 状态
    // ════════════════════════════════════════════════════════════════════════
    var STATE = {
        installed: false,        // setHybridSortedRendering 钩子是否挂上
        patched: false,          // WGSL 源串是否已注入且回读校验通过
        reason: '',              // 未生效原因（排障）
        renderers: 0,            // 已捕获的 hybrid 材质数
        active: false,           // 是否处于 octree 特效接管模式
        // ★★ 出厂默认显形序 = **镜头焦点中心优先**（radial，模式 2），不是全模型均匀哈希。
        //   依据（2026-11-02 用户截图 + 本轮曲线实测）：默认 random 时水位到 0.85 之前整屏只覆盖
        //   6~11%，且这 6~11% 是**全模型均匀撒**的 ⇒ 镜头正对的中心区也大部分被挡，用户看到的是
        //   "整片黑、亮的在画面边缘"。改成以 wbCenter（相机视线上的模型焦点）为球心按半径推进后，
        //   中心区最先长实、外围随后补齐：中心框(画面 30~70%)覆盖实测
        //     k=0.30  1.94% → 5.79%（×3.0）｜k=0.55 3.59% → 5.91%｜k=0.85 5.66% → 6.48%｜k=1 100% 不变
        //   这不是新机制：radial 是已验收过的模式，也是 WebGL2 回落通道仅存的两种真效果之一。
        //   用户在面板里主动选图案会覆盖本默认（见 API.apply / setStrategy 与 #41 的认领通道）。
        mode: 2,                 // 0=random 1=sequential 2=radial 3=block …
        modeKey: 'radial',
        lastKey: 'radial',
        progress: 1,             // 水位 0~1（= wbRevealK）
        playing: false,
        autoPlayed: false,       // 首载自动揭幕只播一次
        duration: 2400,          // ★ 仅兼容旧字段；v2 实际节奏由 L1/L2 常量决定
        seed: 0,
        center: null,            // Float32Array(3)
        domainDense: false,      // 归一化域是否为密集盒（#54）
        centerMode: '',          // 图案中心口径：'dense'(对齐 m23) | 'viewfocus'(旧)
        centerLogged: false,     // 中心口径定版日志只报一次（#56）
        coarseReady: false,      // 粗层数据就绪（updateLod 三重闸）
        _sawQueue: false,        // 曾见到引擎入队（防第一帧竞态闩锁）
        _streamStartAt: 0,       // 流式真正开始时刻（兜底时钟锚点）
        _drainedSince: 0,        // 队列排空起始时刻（renderers=0 时需持续 3s）
        directorHooked: false,   // director 'material:created' 钩子是否挂上
        _t0: Date.now(),         // 模块加载时刻（闩锁耗时日志用）
        radius: 1,
        count: 0,                // 模型总点数（sequential 归一化用）
        error: '',
        // ── v2 新增：四层相位 + 注入可靠性取证 ──
        phase: 'idle',           // idle / L1 / L2 / L4
        tone: 1, toneP: 0, skelScale: 1, colorMix: 1,
        released: false,         // hold 是否已放行（L1 平台期结束）
        elapsed: 0, l1Ms: 0, spanMs: 0,
        dustPx: DUST_PX,
        liveSplats: 0,         // ★ 本帧引擎实际驻留的 splat 数（尘埃点径自适应分母）
        dustCap: 0,            // ★ 本帧推给 shader 的尘埃封顶尺寸（NDC；0=出厂字面量）
        knobs: null,           // ★ #42 面板传来的旋钮参数（null ⇒ shader 用 m23 出厂默认）
        boxMin: null, boxMax: null,   // ★ #42 世界系包围盒（栅格族切块）
        shapeGap: [],          // ★ #42 CPU 真源有、本路线无映射的键（能力缺口，可观测）
        dustDisc: WB_DUST_DISC2,   // ★ 路径 A：硬颗粒圆盘阈值（?wbdustdisc 覆盖）
        compiledWithFx: 0,       // 编译产物里含 wbFxOn 的 hybrid 模块数（注入真的编进去了）
        compiledWithoutFx: 0,    // hybrid 模块却不含 wbFxOn（注入丢失）
        compileErrors: 0,        // 捕获到的 WGSL 编译错误（源自本注入）
        lastCompileError: '',
        reverted: false          // 是否已回滚
    };

    // m24 图案 key → WGSL 模式映射（见文件头 + 下方 GATE_SRC 的模式表）。
    // ★★ 2026-10-14 回滚 8 模式（范围蔓延+默认模式落 catch-all+未验证）后，同日凭探针证据
    //   重做「证据驱动扩展」（tests/probe-lod-pattern-correspondence.mjs 截图闭环）：
    //   【证据】invVP=44/44、center=ok、切换日志全对、零降级行 ⇒ 模式切换链路本身健康；
    //   但 radius=1416m（floater 撑爆，见 captureOctreeBounds 修复）⇒ radial/block key 全≈0
    //   ⇒ 视觉坍缩成 random；且 9 面板键坍缩 3 视觉 ⇒ 用户「图案不对应 / 很多点不了」。
    //   ⇒ 本次新增 3 个**世界坐标可直接合成**的基元（无需逐点 rank 纹理，octree 瓦片局部序
    //     不受限）：4 ring(同心环带) · 5 grid(棋盘) · 6 wave(水平层面)。
    //   真·形状（heart/star）仍无基元可近似 ⇒ hash + supports() 置灰（诚实化不变）。
    //   全部遵守既有红线：f32 uniform、fract 钳制 key<1（终态全量）、pass 宏守卫。
    var KEY2MODE = {
        random: 0, noise: 0, soft: 0,
        star: 11, 'shape:star': 11,               // ★ #42：视线平面星形边界（不再退 random）
        heart: 10, 'shape:heart': 10,             // ★ #42：视线平面心形隐函数（模式 10；9 留给屏幕径向）
        sequential: 1, file: 1, order: 1, hilbert: 1, helix: 1,
        radial: 2, spiral: 2, scan: 2,
        radialcam: 9,                              // ★ 2026-11-25 相机中心/屏幕径向（与揭幕擦拭同式）
        torus: 2, shell: 2, mobius: 2, pinwheel: 2,
        ring: 4,                                        // ★ v4：同心环带（等值线显形）
        block: 3, tile: 3, gyroid: 3,
        grid: 5,                                        // ★ v4：世界网格棋盘交替显形
        wave: 6,
        disc: 7,                                        // ★ #42：栅格族真式（与 m23 同式）
        wedge: 8,                                        // ★ #42：角度扇区栅格（与 m23 同式）
        curtain: 13                                     // ★ 2026-11-25 屏幕幕帘（左→右，WGSL）
    };

    // ★★ v5 无缝图案切换（2026-10-14 用户真机实锤：旧 replay() 整段重播从 L1 微尘开始
    //   ⇒ 每次切图案画面黑数秒，「切换图案黑屏/不是无缝」。改为保持水位只换模式）：
    //   - 四层播放中（TL.running）：只换模式/种子，水位原样 ⇒ 动画无感换图案；
    //   - 已终态（progress≥0.99）：钉到 0.55 观察窗——模型保持半显、图案纹理立现；
    //     观察 PATTERN_HOLD_MS 后自动补完到终态全量（终态全量红线不破，只是延后到达）。
    // ★★ 2026-10-20 #199-b 修「切图案先闪写实大轮廓 1s 再回到 L1 重来」（历史存档）：
    //   0.55/8000ms 已弃用；改用 0.93/1.2s（只回退 7% 显形量，肉眼几乎不可见）。
    //   ★★ 2026-10-21 再更正：quad 路线切图案已改为 **fillFrom=0（从 L1 整段重演）**
    //   （用户定稿「按图案从 L1-L4 渲染」），因此本处的"回退水位"语义对 quad 不再适用；
    //   LOD 路线仍按本窗口（0.93/1.2s）自管水位，两条路线互不插手（见 m24 的 _octreeRoute 分支）。
    // ★★ 2026-10-21 修复（WebGPU 探针实锤「切图案无效果」）：旧值 0.93/1200ms 是
    //   2026-10-21 为避「回弹」把观察窗抬到 0.93（仅隐藏 7%）+ 压到 1.2s——副作用是图案
    //   几乎不可见且一闪即逝。用户明确要图案在 LOD 上生效 ⇒ 恢复 v5 验收值：0.55（隐藏 45%，
    //   ring/grid/wave/radial/block 宏观可见）+ 8000ms（足够看清）。0.55 的回退是看图案的
    //   必要代价（模型短暂降到 55% 显形），8s 后由 completePatternPreview 平滑补满到终态全量。
    var PATTERN_HOLD_MS = 8000;
    var PATTERN_PREVIEW_K = 0.55;
    // ★ 观察窗背景：隐藏比例够大（0.55 ⇒ 隐藏 45% >> MIN_HIDE 0.15）才切淡天空色避免黑洞；
    //   切背景本身是全屏亮变，故阈值门控（本值恒过阈 ⇒ 恒切，与 v5.1 一致）。
    var PATTERN_BG_MIN_HIDE = 0.15;
    var _patternHoldTimer = 0;

    // ★★ v5.1 观察窗背景（2026-10-14 用户抽帧实锤：settings.json background=[0,0,0] 纯黑，
    //   图案隐藏区透出纯黑 =「黑色条纹撕裂画面/黑洞」。观察窗期间把背景切淡天空色，
    //   隐藏区读作「天空/雾」而非黑洞；补完/重播恢复原背景。_fxApp 在 App.start 后才就绪。）
    var PATTERN_BG_RGB = [0.78, 0.84, 0.90];
    var _savedBg = null;
    function setPatternBg(on) {
        try {
            if (!_fxApp || !_fxApp.scene) return;
            if (on) {
                if (!_savedBg) { try { _savedBg = _fxApp.scene.background; } catch (e0) { _savedBg = null; } }
                if (typeof Color === 'function') {
                    _fxApp.scene.background = new Color(PATTERN_BG_RGB[0], PATTERN_BG_RGB[1], PATTERN_BG_RGB[2]);
                }
            } else if (_savedBg) {
                try { _fxApp.scene.background = _savedBg; } catch (e1) { /* fail-soft */ }
                _savedBg = null;
            }
        } catch (e) { /* fail-soft：背景切换绝不影响显形主链 */ }
    }

    // ★★ 2026-10-16 修「观察窗期间再切图案 ⇒ 永久冻结在预览水位」（用户真机截图实锤：radial 环
    //   钉死半显不动）：旧逻辑入口无条件 clearTimeout 补完定时器，但只在 p≥0.99 时重新武装
    //   ——观察窗内 p 已被钉成预览水位(<0.99) ⇒ 定时器被清后不再重挂 ⇒ 补完永不发生。
    //   修复：加 _inPatternHold 闩锁，观察窗内再切图案仍走 hold 分支并重新武装补完定时器。
    var _inPatternHold = false;
    // ════════════════════════════════════════════════════════════════════════
    // ★★ 2026-10-20 观赏性闭环：观察窗结束的「补满」由**瞬跳**改为**短 tween 渐变**
    //   【病灶】旧实现到点直接 `API.setProgress(1)` ⇒ 水位 0.93 → 1.00 一帧跳完，
    //   屏幕上是「啪一下整颗突然变实」的廉价跳变（比切图案本身的闪更破坏观感）。
    //   【新语义】1.2s 图案波纹（0.93 半实，图案可辨）→ 400ms easeOut 柔和补满，
    //   全程连续、无跳变；终态仍是 100% 全量（红线不变，只是到达方式更平滑）。
    //   【为什么不改 PATTERN_PREVIEW_K】那是「回退幅度」的审美旋钮，与到达方式解耦；
    //   二者分开后，将来调回退幅度不会连带破坏补满的顺滑度。
    // ════════════════════════════════════════════════════════════════════════
    var PATTERN_COMPLETE_MS = 400;
    // ★ 代次闸：tween 期间（400ms）用户又切图案 ⇒ 旧 tween 必须立刻让位，
    //   否则两条 rAF 会互相 set 水位（后者被前者覆盖 = 图案"回弹"）。
    var _patternGen = 0;
    // ★★ 2026-10-20 质量审查 P0 修复：**「补满 tween 进行中」闩锁**。
    //   【不做会怎样（审查实锤的真实死锁）】观察窗结束回调里先清 `_inPatternHold` 再启动 tween；
    //   于是 tween 期间水位 p∈[0.93, 0.99) 且 `_inPatternHold=false` ⇒ 若此时再点图案：
    //     hold = (_inPatternHold=false) || (p>=0.99=false) = false
    //     ⇒ seamlessSwitch 走 `API.setProgress(p)` 把水位**钉在中间值**，
    //       既不武装 1.2s 观察窗定时器、也没有别的路径把它推到 1；
    //     ⇒ 旧 tween 又已被 `_patternGen` 代次闸自杀 ⇒ **画面永久停在半实不全态**（只能刷新）。
    //   【本闩锁的语义】"当前有一条通往终态 1 的活动链"，seamlessSwitch 见到它就不许重钉水位，
    //   改为**从当前 p 续补到 1**（零回退，契合「全程连续」的设计意图）。
    //   ★ 不变量（后来者务必守）：**任何把水位钉在非 1 值的路径，都必须同时拥有一条通往 1 的
    //     活动路径（观察窗定时器 / 补满 tween）**。改 `PATTERN_HOLD_MS` 或 `PATTERN_PREVIEW_K`
    //     时必须回看 seamlessSwitch 的 hold 判据是否仍能覆盖新的预览区间。
    var _patternComplete = false;
    /**
     * 直接把显形水位写到 k 并推 uniform。
     * ★ 刻意**不走** `API.setProgress`：后者会 `TL.running=false` + 每次 `wakeTick(4000)`，
     *   每帧调用等于反复重置时间轴与出帧窗口。本函数只做「手动钉水位」的动画化。
     * @param {number} k 0~1
     * @returns {number} 实际生效水位
     */
    function applyWaterLevel(k) {
        var v = clamp01(k);
        setPhaseFromProgress(v);
        STATE.progress = v;
        STATE.playing = false;
        try { pushUniforms(_lastRenderer); } catch (e) { /* fail-soft：推值失败不影响水位 */ }
        wakeTick(160);                       // 保证 tween 期间真的出帧（按需渲染下）
        return v;
    }
    /**
     * 从当前水位平滑补到 1（easeOutQuad），结束后恢复背景。
     * ★ 三条硬约束：① 异常必须落到终态 1（终态全量红线）；② 被新切换接管时**只退出、不碰**
     *   `_patternComplete`（该标志归最新一条链所有，旧链碰它会把新链误标为已结束）；
     *   ③ 末帧用 `API.setProgress(1)` 而不是 applyWaterLevel —— 前者自带 4000ms 强制出帧窗口，
     *   低帧率（真机后台/软渲染）下才能保证终态帧真的上屏。
     */
    function completePatternPreview() {
        var from = clamp01(typeof STATE.progress === 'number' ? STATE.progress : 1);
        if (!(from < 0.999)) { _patternComplete = false; API.setProgress(1); setPatternBg(false); return; }
        var gen = _patternGen;                 // ★ 代次快照：期间若有新切换则本链自杀
        _patternComplete = true;
        var t0 = 0;
        var step = function (ts) {
            if (gen !== _patternGen) return;   // 已被新一次切换接管 ⇒ 立刻让位（不改 _patternComplete）
            try {
                if (!t0) t0 = ts;
                var k = clamp01((ts - t0) / PATTERN_COMPLETE_MS);
                var eased = 1 - Math.pow(1 - k, 2);
                applyWaterLevel(from + (1 - from) * eased);
                if (k < 1) { requestAnimationFrame(step); return; }
                _patternComplete = false;
                API.setProgress(1);            // 终态：钉 1 + 4000ms 出帧窗口（保证上屏）
                setPatternBg(false);
                console.log(TAG + ' 图案观察窗结束 → 平滑补完到终态全量（' + PATTERN_COMPLETE_MS + 'ms easeOut）');
            } catch (e) {
                // fail-soft：动画链异常也绝不把画面停在预览水位（终态全量红线）
                _patternComplete = false;
                try { API.setProgress(1); setPatternBg(false); } catch (e2) { /* ignore */ }
            }
        };
        requestAnimationFrame(step);
    }
    function seamlessSwitch() {
        try {
            _patternGen += 1;      // ★ 新一次切换：作废进行中的补满 tween（见 completePatternPreview）
            if (_patternHoldTimer) { clearTimeout(_patternHoldTimer); _patternHoldTimer = 0; }
            // ★★ 2026-10-21 修复（WebGPU 探针实锤「切图案无效果」）：旧实现在
            //   `TL.running`（播放中 12~35s，用户几乎总在此时切）与 `_patternComplete`
            //   （补满 tween 进行中）两个分支直接 return ⇒ apply 静默无操作。后果：LOD 模型
            //   播放期内切图案永远看不到效果——reveal 已≈1 全显，擦除类图案不可见。
            //   修复：任何一次切换都**钉 PATTERN_PREVIEW_K 观察窗**——API.setProgress 会置
            //   TL.running=false（暂停时间轴，**不触发重播**），window 内 reveal=0.55 图案立现，
            //   8s 后由 completePatternPreview 平滑补满到终态全量（红线不破）。
            //   _patternGen 已在首行自增 ⇒ 进行中的补满 tween 在 step 里因 gen 不匹配自废，
            //   此处显式清 _patternComplete 干净接管，避免残留标志干扰。
            _patternComplete = false;
            API.setProgress(PATTERN_PREVIEW_K);
            // ★★ 2026-11-02 修「点了图案画面不动」（#55/#28 的真实机制，与水位无关）：
            //   按需渲染下 setProgress 只自带 ~4000ms 出帧窗口（见 completePatternPreview
            //   注释③），而观察窗是 PATTERN_HOLD_MS=8000ms ⇒ **相机静止时后半段不再出帧**，
            //   材质上的 wbFxMode 已经是被点的图案（_probe_modeparity58 实测 modeKey=ring /
            //   wbFxMode=4 / progress 钉 0.55），画面上却还是切换前那一帧。
            //   实测口径：同构建 A/B 在"点击后 5.5s 截图"拿到 **md5 完全相同**的两张图
            //   （radius 49.91 vs 69.57 都没能区分它们）；补一次轻微轨道位移后立刻变成
            //   可测差异（Δ质心 0.0043 / Δ覆盖 0.66pp）⇒ 不是"改了没效果"，是"没重绘"。
            //   这里复用 replay() 同一件机器（wakeTick），把出帧窗口覆盖到整个观察窗，
            //   用户不必为了"看见图案"而先动一下鼠标。
            wakeTick(PATTERN_HOLD_MS + 1200);
            _inPatternHold = true;
            setPatternBg((1 - PATTERN_PREVIEW_K) >= PATTERN_BG_MIN_HIDE);
            _patternHoldTimer = setTimeout(function () {
                _patternHoldTimer = 0;
                _inPatternHold = false;
                // ★ 平滑补满（原为 API.setProgress(1) 瞬跳 ⇒ 观感「啪一下」）
                try { completePatternPreview(); } catch (e) { /* fail-soft */ }
            }, PATTERN_HOLD_MS);
        } catch (e) {
            // 钉水位异常 ⇒ 回落旧重播（绝不让切换失败卡死）
            try { _inPatternHold = false; _patternComplete = false; setPatternBg(false); replay(); } catch (e2) { /* ignore */ }
        }
    }

    // ★「本族键」白名单：面板按 supports() 决定是否置灰。
    //   真·形状里 heart/'shape:heart' 自 #42 起有确切视觉（视线平面心形隐函数，模式 9）⇒ 不置灰；
    //   shape:star 尚无基元 ⇒ 仍置灰防误导；其余键映射到模式 0~6 之一 ⇒ 不置灰。
    //   （WebGL2 回落路线 supports() 另有窄判据：仅 random(0)/radial(2) 两种真效果。）
    var EXACT_KEYS = {
        random: true, noise: true, soft: true,
        sequential: true, file: true, order: true,
        radial: true, ring: true, disc: true, wedge: true, spiral: true, scan: true,
        block: true, grid: true, tile: true, wave: true,
        heart: true, 'shape:heart': true, star: true, 'shape:star': true,
        radialcam: true, // ★ 2026-11-25 屏幕径向（模式 9，与揭幕擦拭同式）
        curtain: true   // ★ 2026-11-25 幕帘在 LOD 上也有确切语义（mode 13）
    };

    var _mat4a = null, _mat4b = null, _mat4vp = null;   // 懒初始化（依赖引擎全局 Mat4）
    var _centerArr = new Float32Array(3);
    var _boxMinArr = new Float32Array(3);      // ★ #42 世界系包围盒（栅格族切块用）
    var _boxMaxArr = new Float32Array(3);
    var _nodeC = null, _nodeD = null, _nodeCount = 0;   // ★ #42 逐节点世界中心 + 距离暂存
    var _octreeInst = null;                       // ★ #43 八叉树实例引用（驻留点数每帧现算用）
    var _zero3 = new Float32Array(3);
    var _focusArr = new Float32Array(3);   // ★ v3.2 观察焦点（radial/ring/wave 的 reveal 中心）
    // ★ #42 真·形状族的视线平面基（right/up）。默认落在世界 XY 面：拿不到相机时形状照样
    //   是"正面一个心"，不会退化成随机点。
    var _camRightArr = new Float32Array([1, 0, 0]);
    var _camUpArr = new Float32Array([0, 1, 0]);

    // ════════════════════════════════════════════════════════════════════════
    // 2. WGSL 源串补丁
    // ════════════════════════════════════════════════════════════════════════

    /**
     * ★ 全部自定义 uniform 一律 f32 / vec3f / mat4x4f —— 禁用 u32。
     *   依据（2026-10-12u 实证）：WebGPU 下 JS number → u32 的 uniform 反射写入是最脆的
     *   一环（值可能按 f32 位型写入 ⇒ 恒不等于 1u/2u/3u ⇒ 所有模式都落进 else=random）。
     */
    // ═══ 2026-10-15 重写：统一 uniform 命名 + 双块注入（gsplatVS 渲染块 / gsplatHybridVS）═══
    // 关键教训：渲染 LOD 的材质 vertexWGSL = '#include "gsplatVS"'（= gsplat_default），
    // 旧实现补在 gsplatHybridVS（不渲染的块）⇒ gate 静默失效，k=0 实验画面照常即实锤。
    // 全部 f32 / vec3f / mat4x4f；u32 禁用（JS number→u32 反射写入最脆，模式全落 random）。
    var UNIFORM_DECL = [
        'uniform wbFxOn: f32;',
        'uniform wbFxMode: f32;',
        'uniform wbFxSeed: f32;',
        'uniform wbRevealK: f32;',
        'uniform wbFocusR: f32;',
        'uniform wbTone: f32;',
        'uniform wbColorMix: f32;',
        'uniform wbCenter: vec3f;',
        'uniform wbRadius: f32;',
        'uniform wbInvVP: mat4x4f;',
        'uniform wbSkeleton: f32;',
        // ★ 2026-11-01 尘埃封顶尺寸（NDC 长度，0 = 用块内出厂字面量 ⇒ 零回归）。
        //   为什么必须有：尘埃期点径被钉死 0.0045NDC(≈2.2px)，quad 有千万点铺得出轮廓，
        //   LOD 显形中段只驻留粗层稀疏点 ⇒ 同点径下画面读作"黑屏+几粒灰"（实测 k=0.55
        //   非黑像素仅 0.4%）。点少了就必须把点画大才能保住同一份屏幕覆盖（覆盖守恒）。
        'uniform wbDustCap: f32;',
        // ★ 2026-11-01 (#42) 栅格族图案需要世界包围盒 + 每形状旋钮
        'uniform wbBoxMin: vec3f;',
        'uniform wbBoxMax: vec3f;',
        'uniform wbKnob: vec4f;',
        // ★ #42 真·形状族（heart/star…）需要「相机平面」坐标系：SDF 是二维的，而世界 XYZ 里
        //   没有一张固定表面对着观众。用相机 right/up 把点投到视线平面 ⇒ 无论从哪个机位看，
        //   形状都以本来的样子显形（quad 路线的 m23 也是拿 fr.right/up 做同一件事）。
        'uniform wbCamRight: vec3f;',
        'var<private> wbDepthV: f32;',
        'uniform wbCamUp: vec3f;',
        // ★ #42 无界键的稳健尺度：radial 一类「距离场」键原来除以拍脑袋的 focusR=视距×1.2，
        //   离群瓦片一撑 ⇒ 绝大多数点 key≈0.999 ⇒ 水位 0.85 时非黑像素仅 0.4%（实测）。
        //   现按八叉树节点中心到焦点距离的 p95 实算 ⇒ 点亮比例重新≈水位。0 ⇒ 回落 wbFocusR。
        'uniform wbKeyScale: f32;',
        // ★ radial 的幂指数（CPU 侧按节点距离分布实时反解，见 focusKeyScale）：
        //   固定幂实测会让"放过比例"脱离水位（k=0.15→0.85 只涨 2pp），换成按点数分位后
        //   键<k ≈ 放过 k 分位的点 ⇒ 揭幕才真的"随水位长密"。
        'uniform wbRadP: f32;',
        // ★ 排障反相闸（?wbtint=1，默认关）：>0.5 时把「放过」与「挡下」两个集合互换
        //   ⇒ 同水位两张截图的覆盖率相加≈全量覆盖率，一次实验就分清是「闸门没放过」
        //   还是「放过了但画不出来（尘埃尺寸/亮度）」。#46 的判据分歧就靠它收口。
        'uniform wbTint: f32;'
    ].join('\n');

    /**
     * ★★ 栅格族图案核（与 m23 CPU 策略**同式**，2026-11-01 #42）
     * ─────────────────────────────────────────────────────────────────────
     * 【为什么是这一族先落地】m23 的 rank 之所以恒 <1 且"点亮比例≈水位"，靠的是
     *   `buildRankFromKeys` 的全量 min-max + 65536 桶计数排序（C 类，逐点着色器做不了）。
     *   而栅格族 `(cellIndex + hash·soft) / total` 天生有界且**自身就近似均匀分布**
     *   ⇒ 无需归一化即可直接移植，是第一批零风险形状。
     *   其余（spiral/torus/shell/heart/star/noise/hilbert/gyroid…）键无界，
     *   必须先有 keyMin/keyMax 契约才能上 shader —— 见文件末「形状移植台账」。
     * 【真源纪律】面板可点键由 m23 注册表决定；本表 `SHAPES_EXACT` 声明 shader 侧
     *   真正实现了哪些。加载时做一次对账（见 verifyShapesSync），新增图案只写了 CPU
     *   没写 shader ⇒ 控制台红字 + verify().shapeGap 可见，杜绝"点了静默退化成随机"。
     */
    var SHAPE_FNS = [
        '// ── wb shapes: raster family (mirrors m23-wb-strategies.js) ──',
        'fn wbHash01(i: u32, salt: u32) -> f32 {',
        '\tvar h: u32 = (i * 0x27d4eb2du) ^ salt;',
        '\th = h ^ (h >> 15u); h = h * 0x2c1b3c6du;',
        '\th = h ^ (h >> 13u); h = h * 0x297a2d39u;',
        '\th = h ^ (h >> 16u);',
        // 用 >>8 / 2^24：直接 f32(h)/2^32 在 h 接近 2^32 时会舍入成 1.0 ⇒ 破「key<1」红线
        '\treturn f32(h >> 8u) * 5.9604645e-8;',
        '}',
        '// JS Math.round 是半数向上，WGSL round 是半数向偶 ⇒ 一律 floor(x+0.5)',
        'fn wbJRound(x: f32) -> u32 { return u32(max(0.0, floor(x + 0.5))); }',
        'fn wbAxisF(v: vec3f, k: u32) -> f32 { return select(select(v.x, v.y, k == 1u), v.z, k == 2u); }',
        '// 跨度最小的轴作法向 n，其余两轴当栅格面 (u=列, v=行) —— 与 m23 blockAxes 同式',
        'fn wbBlockAxes(bmin: vec3f, bmax: vec3f) -> vec3u {',
        '\tlet e = bmax - bmin;',
        '\tif (e.x <= e.y && e.x <= e.z) { return vec3u(2u, 1u, 0u); }',
        '\tif (e.y <= e.x && e.y <= e.z) { return vec3u(0u, 2u, 1u); }',
        '\treturn vec3u(0u, 1u, 2u);',
        '}',
        'struct WBPol { r: f32, a: f32 };',
        'fn wbPolar(p: vec3f, c: vec3f, R: f32, ax: vec3u) -> WBPol {',
        '\tlet du = wbAxisF(p, ax.x) - wbAxisF(c, ax.x);',
        '\tlet dv = wbAxisF(p, ax.y) - wbAxisF(c, ax.y);',
        '\tvar ang = atan2(dv, du) * 0.15915494;',
        '\tang = select(ang, ang + 1.0, ang < 0.0);',
        '\treturn WBPol(sqrt(du * du + dv * dv) / max(R, 1e-9), ang);',
        '}',
        'fn wbRingIdx(r: f32, n: u32) -> u32 { return min(max(u32(max(0.0, floor(r * f32(n)))), 0u), n - 1u); }',
        'fn wbWedgeIdx(a: f32, n: u32, rot: f32) -> u32 {',
        '\tlet aa = fract(a - rot);',
        '\treturn min(max(u32(max(0.0, floor(aa * f32(n)))), 0u), n - 1u);',
        '}',
        '// 旋钮：0 ⇒ 用 m23 出厂默认（面板尚未接参数时也能出正确形状）',
        'fn wbKnobOr(v: f32, dflt: f32) -> f32 { return select(dflt, v, v > 0.0001); }',
        'fn wbRasterKey(cell: u32, total: u32, salt: u32, soft: f32, i: u32) -> f32 {',
        '\treturn (f32(cell) + wbHash01(i, salt) * clamp(soft, 0.0, 1.0)) / max(f32(total), 1.0);',
        '}'
    ].join('\n');

    // 显形闸门体（wbKey=该点显形序位∈[0,1]；reveal=水位；wbKey>reveal⇒丢弃）。
    // WBPOS / SPLATIDX 由外层（gsplatVS / hybrid）声明，此处复用。各模式 wbKey 终态均 <1
    // ⇒ reveal→1 时全量显示（不黑屏）。pass 宏守卫：拾取/阴影/prepass 不做闸门。
    //
    // ══ #42 归一化契约（2026-11-03 逐分支核账，纯静态可复核）════════════════════
    //   **红线**：`wbKey > reveal` ⇒ 丢弃 ⇒ 若某分支能产出 key≥1，那些点在 reveal=1 时
    //   **永远不显形**（终态永久缺口）。下面逐条给出上界，写法照抄自源码：
    //   WGSL 闸门（quad/hybrid 共用本块）：
    //     0 random      fract(…)                                   ∈[0,1)        ✔
    //     1 sequential  fract(…)                                   ∈[0,1)        ✔
    //     2 radial      pow(min(d/R,0.999), p≥0.5)                  ≤0.999^0.5≈0.9995 ✔
    //     3 block       (cell + hash·soft≤1)/(nU·nV)，cell<nU·nV    <1            ✔
    //     4 ring        同上                                        <1            ✔
    //     5 grid        min(wbPar·0.55 + jit·0.4, 0.999)            ≤0.95（见下） ✔
    //     6 wave        0.5 + 0.5·sin(…)                           ∈[0,1] ⚠端点理论可达 1.0
    //     7 disc        rasterKey                                   <1            ✔
    //     8 wedge       rasterKey                                   <1            ✔
    //     9 radialcam   length(ndc)/1.45（屏幕中心径向，与揭幕擦拭同式） ✔
    //    10 heart       0.52 + hrad·0.46 + hjit·0.01（hrad,hjit≤1） ≤0.99         ✔
    //    11 star        0.52 + clamp(…,0,1)·0.46 + sJit·0.01        ≤0.99         ✔
    //    12+ angular    (ang+π)/2π（ang∈(-π,π]）                    ∈(0,1] ⚠端点可达 1.0
    //   hybrid（LOD）闸门：1/3/4/6/default 全用 fract ⇒ [0,1)；2 用 min(·,0.999)；
    //                     5 与上表同式（wbPar ∈{0,1} ⇒ ≤0.95）。
    //   ★ 5 号分支的"wbPar∈{0,1}"是前提：`wbC5 = floor(…)` 是**整数格索引**，
    //     `fract(整数·0.5)` 只可能 0 或 0.5 ⇒ ×2 = {0,1}，故 key ≤ 0.95。
    //     我曾用**连续**随机坐标模拟得出"key 可达 1.5、27% 点永不显形"，那是**无效模型**
    //     （shader 不会喂非整数格索引）；用整数格复测最大 key=0.95，原实现正确。留此备查，
    //     避免后人再拿连续模拟误判。
    //   ★ 6 号与 12 号的端点 1.0 属浮点测度零（需 sin 恰好取 1 / ang 恰好取 π），
    //     且只在 reveal=1 的最后一刻影响极少数点；如需绝对严格，可加 min(·,0.999)。
    var GATE_BODY = [
        '\t\tvar wbKey: f32 = 0.0;',
        '\t\tif (uniform.wbFxMode > 8.5 && uniform.wbFxMode < 9.5) {',
        '\t\t\twbKey = clamp(length(wbNdc9) / 1.45, 0.0, 1.0);   // radialcam / 揭幕擦拭：屏幕径向',
        '\t\t} else if (uniform.wbFxMode > 12.5) {',
        '\t\t\twbKey = clamp(wbNdc9.x * 0.5 + 0.5, 0.0, 1.0);   // curtain ：屏幕水平幕帘',
        '\t\t} else if (uniform.wbFxMode < 0.5) {',
        '\t\t\twbKey = fract(sin(dot(WBPOS, vec3f(12.9898, 78.233, 37.719)) + uniform.wbFxSeed) * 43758.5453);',
        '\t\t} else if (uniform.wbFxMode < 1.5) {',
        '\t\t\twbKey = fract(f32(SPLATIDX) * 0.0001373 + uniform.wbFxSeed * 0.2973);',
        '\t\t} else if (uniform.wbFxMode < 2.5) {',
        '\t\t\tlet wbQ = WBPOS - uniform.wbCenter;',
        '\t\t\tlet wbRadScale = select(uniform.wbFocusR, uniform.wbKeyScale, uniform.wbKeyScale > 0.0001);',
        // ★★ 2026-11-02 面积加权：key = (d/R)²，不再用线性 d/R。
        //   病灶（材质 uniform 实读）：R=wbKeyScale=69.52（全模型节点距离 p95），线性口径下
        //   k=0.3 只放过半径 0.3R 的球 ⇒ 屏幕**面积**只亮 5.57%（丽水 · headed · 同机位实测），
        //   用户实拍就是"镜头正对的中心区一片黑、亮的在画面边缘"。场景以墙面/地面为主时
        //   亮到的面积 ∝ (d/R)² ⇒ 取平方后"点亮面积≈水位"。
        //   实测：k=0.3 全框覆盖 5.57% → 10.11%（同机位同档）。
        //   终态红线不变：rr≤0.999 ⇒ reveal→1 时全量显示。
        '\t\t\tlet wbRadLin = min(length(wbQ) / max(wbRadScale, 0.0001), 0.999);',
        // 幂指数由 CPU 按实际点分布反解（wbRadP），使"键 < 水位"≈"放过同分位以内的点"。
        '\t\t\twbKey = pow(wbRadLin, max(uniform.wbRadP, 0.5));',
        '\t\t} else if (uniform.wbFxMode < 3.5) {',
        // block（3）：世界包围盒切矩形块 + 栅格序整块推进 —— 与 m23 registerStrategy('block') 同式
        //   旋钮约定（全栅格族统一）：x=第一计数 y=第二计数 z=块内柔化 w=主序/起始角；0 ⇒ 出厂默认
        '\t\t\tlet bax = wbBlockAxes(uniform.wbBoxMin, uniform.wbBoxMax);',
        '\t\t\tlet loU = wbAxisF(uniform.wbBoxMin, bax.x);',
        '\t\t\tlet spU = wbAxisF(uniform.wbBoxMax, bax.x) - loU;',
        '\t\t\tlet loV = wbAxisF(uniform.wbBoxMin, bax.y);',
        '\t\t\tlet spV = wbAxisF(uniform.wbBoxMax, bax.y) - loV;',
        '\t\t\tif (spU > 0.0 && spV > 0.0) {',
        '\t\t\t\tlet nU = max(1u, wbJRound(wbKnobOr(uniform.wbKnob.x, 12.0)));',
        '\t\t\t\tvar nV = max(1u, wbJRound(f32(nU) * (spV / spU)));',
        '\t\t\t\tif (!(spV > 0.0)) { nV = nU; }',
        '\t\t\t\tlet cu = min(u32(max(0.0, floor((wbAxisF(WBPOS, bax.x) - loU) * f32(nU) / spU))), nU - 1u);',
        '\t\t\t\tlet cv = min(u32(max(0.0, floor((wbAxisF(WBPOS, bax.y) - loV) * f32(nV) / spV))), nV - 1u);',
        // br 编码：0=未设置(默认先行后列) 1=行主序 2=列主序。
        //   不能拿 0 既当"未设置"又当 br 的合法值 —— 那样"显式列主序"永远调不动（自查发现）。
        '\t\t\t\tlet rowMajor = uniform.wbKnob.w < 1.5;',
        '\t\t\t\tlet raster = select(cu * nV + cv, cv * nU + cu, rowMajor);',
        '\t\t\t\twbKey = wbRasterKey(raster, nU * nV, 0x85ebca6bu, wbKnobOr(uniform.wbKnob.z, 0.9), SPLATIDX);',
        '\t\t\t} else {',
        '\t\t\t\twbKey = wbHash01(SPLATIDX, 0x9e3779b9u);',
        '\t\t\t}',
        '\t\t} else if (uniform.wbFxMode < 4.5) {',
        // ring（4）：同心环 × 扇区 栅格序 —— 与 m23 registerStrategy('ring') 同式
        '\t\t\tlet rax = wbBlockAxes(uniform.wbBoxMin, uniform.wbBoxMax);',
        '\t\t\tlet rpol = wbPolar(WBPOS, uniform.wbCenter, uniform.wbRadius, rax);',
        '\t\t\tlet nr = max(1u, wbJRound(wbKnobOr(uniform.wbKnob.x, 6.0)));',
        '\t\t\tlet na = max(1u, wbJRound(wbKnobOr(uniform.wbKnob.y, 12.0)));',
        '\t\t\tlet ridx = min(wbRingIdx(rpol.r, nr) * na + wbWedgeIdx(rpol.a, na, 0.0), nr * na - 1u);',
        '\t\t\twbKey = wbRasterKey(ridx, nr * na, 0x27d4eb2fu, wbKnobOr(uniform.wbKnob.z, 0.9), SPLATIDX);',
        '\t\t} else if (uniform.wbFxMode < 5.5) {',
        '\t\t\tlet wbCell = floor(WBPOS / max(uniform.wbFocusR * 0.2, 0.001));',
        '\t\t\tlet wbPar = fract((wbCell.x + wbCell.y + wbCell.z) * 0.5) * 2.0;',
        '\t\t\twbKey = min(wbPar * 0.55 + fract(sin(dot(wbCell, vec3f(12.9898, 78.233, 37.719)) + uniform.wbFxSeed) * 43758.5453) * 0.4, 0.999);',
        '\t\t} else if (uniform.wbFxMode < 6.5) {',
        '\t\t\tlet wbD = length(WBPOS - uniform.wbCenter);',
        '\t\t\twbKey = 0.5 + 0.5 * sin(wbD * (6.2831 / max(uniform.wbFocusR, 0.0001)) - uniform.wbFxSeed * 6.2831);',
        '\t\t} else if (uniform.wbFxMode < 7.5) {',
        // disc（7）：仅同心环（不分扇区）由内向外逐圈点亮 —— m23 registerStrategy('disc')
        '\t\t\tlet dax = wbBlockAxes(uniform.wbBoxMin, uniform.wbBoxMax);',
        '\t\t\tlet dpol = wbPolar(WBPOS, uniform.wbCenter, uniform.wbRadius, dax);',
        '\t\t\tlet nd = max(1u, wbJRound(wbKnobOr(uniform.wbKnob.x, 8.0)));',
        '\t\t\twbKey = wbRasterKey(min(wbRingIdx(dpol.r, nd), nd - 1u), nd, 0x165667b1u, wbKnobOr(uniform.wbKnob.z, 0.9), SPLATIDX);',
        '\t\t} else if (uniform.wbFxMode < 8.5) {',
        // wedge（8）：按角度切扇区、扇区内再分层 —— m23 registerStrategy('wedge')（列主序）
        '\t\t\tlet wax = wbBlockAxes(uniform.wbBoxMin, uniform.wbBoxMax);',
        '\t\t\tlet wpol = wbPolar(WBPOS, uniform.wbCenter, uniform.wbRadius, wax);',
        '\t\t\tlet nw = max(1u, wbJRound(wbKnobOr(uniform.wbKnob.x, 8.0)));',
        '\t\t\tlet nl = max(1u, wbJRound(wbKnobOr(uniform.wbKnob.y, 2.0)));',
        '\t\t\tlet rot = clamp(uniform.wbKnob.w, 0.0, 1.0);',
        '\t\t\tlet widx = min(wbWedgeIdx(wpol.a, nw, rot) * nl + wbRingIdx(wpol.r, nl), nw * nl - 1u);',
        '\t\t\twbKey = wbRasterKey(widx, nw * nl, 0xc2b2ae35u, wbKnobOr(uniform.wbKnob.z, 0.9), SPLATIDX);',
        '\t\t} else if (uniform.wbFxMode < 10.5) {',
        // heart（10）：视线平面上的心形隐函数 —— #42 的真·形状，不再退化成 random。
        //   方程 (x²+y²−1)³ − x²y³ ≤ 0 是经典心形（x∈≈±1.2、y∈≈[−1.15,1.05]，尖在下、
        //   双瓣在上）。世界 up 为正 ⇒ y 取反，屏幕看到的才是"尖朝下"的心。
        //   显形序 = 两段带宽：心内按到中心的半径先长出来（0~0.46），心外再按半径补外围
        //   （0.52~0.99）；每段掺一点 splatId 哈希抖动，避免同半径拉成硬环。
        //   形状中心用**观看焦点 wbCenter**（相机视线上的模型焦点），不是包围盒中心：
        //   实拍教训——用盒心时星/心形长在视野外，用户看到的仍是一面墙（本帧截图实锤）。
        '\t\t\tlet hcen = uniform.wbCenter;',
        //   尺度用**观看尺度 wbFocusR**（相机前向焦点半径），不是模型包围半径：69.57 的星比
        //   画面还大，截图实锤——选中后整屏仍是均匀尘、看不出轮廓。
        '\t\t\tlet hR = max(uniform.wbFocusR, 0.0001);',
        '\t\t\tlet hq = WBPOS - hcen;',
        '\t\t\tlet hsx = dot(hq, uniform.wbCamRight) / hR;',
        '\t\t\tlet hsy = -dot(hq, uniform.wbCamUp) / hR;',
        '\t\t\tlet hc2 = hsx * hsx + hsy * hsy - 1.0;',
        '\t\t\tlet hf = hc2 * hc2 * hc2 - hsx * hsx * hsy * hsy * hsy;',
        '\t\t\tlet hrad = clamp(length(vec2(hsx, hsy)) / 1.75, 0.0, 1.0);',
        '\t\t\tlet hjit = wbHash01(SPLATIDX, 0x9e3779b9u);',
        '\t\t\twbKey = select(0.52 + hrad * 0.46 + hjit * 0.01, hrad * 0.40 + hjit * 0.06, hf <= 0.0);',
        '\t\t} else if (uniform.wbFxMode < 11.5) {',
        // star（11）：视线平面上的星形边界 r_b(θ)=0.5+0.35·cos(n·θ)（#42 真·形状第二格）。
        //   以前 star/'shape:star' 在 KEY2MODE 里是 0 ⇒ 点它等于点 random，面板上那颗星是假的。
        //   与 heart 共用平面基（wbCamRight/wbCamUp）⇒ 任何机位都是正面一颗星；
        //   显形序同样"星内先长(0~0.40)、星外后补(0.52~0.99)"，角数 n 由旋钮 x 控制（默认 5）。
        '\t\t\tlet scen = uniform.wbCenter;   // 同 heart：以观看焦点为心，形状才落在用户正看的位置',
        '\t\t\tlet sR = max(uniform.wbFocusR, 0.0001);   // 同 heart：跟随观看尺度，形状才落在可见范围内',
        '\t\t\tlet sq = WBPOS - scen;',
        '\t\t\tlet sx = dot(sq, uniform.wbCamRight) / sR;',
        '\t\t\tlet sy = dot(sq, uniform.wbCamUp) / sR;',
        '\t\t\tlet sAng = atan2(sy, sx);',
        '\t\t\tlet sn = max(3u, wbJRound(wbKnobOr(uniform.wbKnob.x, 5.0)));',
        '\t\t\tlet sRb = max(0.5 + 0.35 * cos(f32(sn) * sAng), 0.05);',
        '\t\t\tlet sRel = length(vec2f(sx, sy)) / sRb;',
        '\t\t\tlet sJit = wbHash01(SPLATIDX, 0x85ebca6bu);',
        '\t\t\twbKey = select(0.52 + clamp(sRel - 1.0, 0.0, 1.0) * 0.46 + sJit * 0.01, min(sRel, 1.0) * 0.40 + sJit * 0.06, sRel <= 1.0);',
        '\t\t} else {',
        '\t\t\tlet wbAng = atan2(WBPOS.z - uniform.wbCenter.z, WBPOS.x - uniform.wbCenter.x);',
        '\t\t\twbKey = (wbAng + 3.14159265) / 6.2831853;',
        '\t\t}',
        '\t\tlet wbReveal = clamp(uniform.wbRevealK, 0.0, 1.0);',
        // ★ 反相闸（?wbtint=1）：交换「放过/挡下」两集合。
        //   ★★ 2026-11-02 修复：WGSL 的 let 是**不可变**绑定，上一版直接 `wbReveal = ...`
        //     触发 "cannot assign to 'let wbReveal'" 编译失败 → m27 回滚注入 → 已建材质成
        //     invalid pipeline → 整屏持续黑（海报撤后 0% 覆盖的真根因）。改用独立 var 承接。
        // ★ 反相调试通道：**只在 ?wbtint=1 时才把这几行注入 shader**。
        //   教训（cecfde3 之前的黑屏）：调试代码常驻生产着色器路径，一个 `let` 赋值
        //   就足以让变体编译失败 → invalid pipeline → 整屏黑，并污染随后所有测量读数。
        //   默认构建因此与"没有这个特性时"逐字节一致。
        (WB_TINT ? [
            '\t\tvar wbKeyEff = 1.0 - wbKey;',
            '\t\tvar wbRevEff = 1.0 - wbReveal;',
        ].join('\n') + '\n' : '') +
        '\t\tif (' + (WB_TINT ? 'wbKeyEff' : 'wbKey') + ' > ' + (WB_TINT ? 'wbRevEff' : 'wbReveal') + ') {',
        '\t\t\toutput.position = discardVec;',
        '\t\t\treturn output;',
        '\t\t}'
    ].join('\n');

    // gsplatVS（= gsplat_default，渲染 LOD 的材质）：世界坐标由 wbInvVP × center.proj 反投影。
    // （center.modelCenterModified 在 gsplatVS 路径不可靠 ⇒ 改用与 hybrid 同款的裁剪坐标反投影）
    var GATE_WORLD = [
        '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
        '\tif (uniform.wbFxOn > 0.5) {',
        '\t\tlet wbClip = center.proj;',
        '\t\tlet wbNdc9 = wbClip.xy / max(abs(wbClip.w), 0.0001);',
        '\t\twbDepthV = max(0.001, wbClip.w);',
        '\t\tlet wbWP = uniform.wbInvVP * wbClip;',
        '\t\tlet WBPOS = wbWP.xyz / max(wbWP.w, 0.0001);',
        '\t\tlet SPLATIDX = splat.index;',
        GATE_BODY,
        '\t}',
        '#endif'
    ].join('\n');

    // gsplatHybridVS：世界坐标由 wbInvVP × proj 反推（proj 为裁剪坐标）
    var GATE_HYBRID = [
        '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
        '\tif (uniform.wbFxOn > 0.5) {',
        '\t\tlet wbWP = uniform.wbInvVP * vec4f(proj.x, proj.y, proj.z, proj.w);',
        '\t\tlet wbNdc9 = proj.xy / max(abs(proj.w), 0.0001);',
        '\t\tlet WBPOS = wbWP.xyz / max(wbWP.w, 0.0001);',
        '\t\tlet SPLATIDX = cacheIdx;',
        GATE_BODY,
        '\t}',
        '#endif'
    ].join('\n');

    /// ★★ 尘埃尺寸下限（NDC 半屏=1）。2026-11-02 由 0.0045 抬到 0.0135（3×）：
    //   实读材质 uniform 发现 LOD 的点**本来就比 0.0045 大**（被这条上限收细到 ~2.1px），
    //   所以"把过小的点撑起"是空转（改 clamp 上限 3× 后读数逐位不变），真正卡住中段观感的是
    //   这个尺寸本身太小：k=0.3 时 14.4M 驻留点只铺出 10.44% 屏幕，用户实拍"中心区一片黑"。
    //   金丝雀实锤：把尘埃尺寸整体 ×3 ⇒ k=0.3 覆盖 10.44% → 36.02%、平均亮度 8.1 → 33.3。
    //   故按同一量级抬下限，而不是留一个永远不触发的"撑起"分支。
    var DUST_CAP_FLOOR = 0.0135;

    // 尘埃收细（L1 微尘⇒L4 写实）。★ v3.3 恢复「只收细大的」设计语义（2026-10-15 用户判定
    //   L1-L4 未达标的最大残差）：LOD 粗层大高斯在等比缩放下「缩完还是大」⇒ 微尘期读作
    //   大团糊斑。改为按 **NDC 屏幕尺寸封顶**（深度无关）：尺寸超过尘埃上限的大点收到上限、
    //   小点不动 ⇒ L1 呈空间均匀细尘；L4（wbSkeleton=1）逐像素等价引擎原生。
    //   gsplatVS 缩放 corner.offset（xy/clip.w=NDC 尺寸）；gsplatHybridVS 同理缩 cornerClipped。
    var DUST_WORLD = [
        '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
        '\tif (uniform.wbFxOn > 0.5) {',
        '\t\tlet wbDustAmt = 1.0 - smoothstep(0.60, 0.95, clamp(uniform.wbSkeleton, 0.0, 1.0));',
        '\t\tif (wbDustAmt > 0.001) {',
        '\t\t\tlet wbSzNdc = length(corner.offset.xy) / max(abs(center.proj.w), 0.0001);',
        '\t\t\tlet wbCapNdc = select(0.0045, uniform.wbDustCap, uniform.wbDustCap > 0.0001);',
        // ★★ 2026-11-21 微尘「目标尺寸」双向钳制（用户实锤 L1/L2 黑屏）：
        //   旧实现只收不放大且下限=0 ⇒ 近处巨型高斯（近距离树叶/粗层瓦片）被缩到亚像素
        //   ⇒ 屏幕上主导画面的那批点直接消失 = 整屏黑（实测 garden L2/L3 luma 0.2~0.5，
        //   skelScale→0.93 关闭收细的同一帧跳到 178）。现改为把每个点映射到
        //   [MIN, CAP] 区间：大点收到 CAP（=尘埃），小点最多放大 6× 到 MIN（=均匀细尘）。
        '			let wbK = clamp(wbCapNdc / max(wbSzNdc, 0.000001), 0.0, 1.0);',
        '\t\t\tcorner.offset = corner.offset * mix(1.0, wbK, wbDustAmt);',
        '\t\t}',
        '\t}',
        '#endif'
    ].join('\n');

    // ★ v3.3 hybrid 版尘埃：注入点改在 `pixelOffset`（屏幕像素单位）之后——LOD 的
    //   巨型天空/粗层高斯走 hybrid 材质，等比缩放对它们无效（缩完仍占屏）⇒ 必须
    //   同样按像素尺寸封顶。viewport_size.y = 屏高 ⇒ 上限 = 屏高 × 0.12%。
    //   cornerClipped 保持引擎原生（±1 UV 与尺寸无关，改它会破坏纹理映射）。
    var DUST_HYBRID = [
        '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
        '\tif (uniform.wbFxOn > 0.5) {',
        '\t\tlet wbDustAmt = 1.0 - smoothstep(0.60, 0.95, clamp(uniform.wbSkeleton, 0.0, 1.0));',
        '\t\tif (wbDustAmt > 0.001) {',
        '\t\t\tlet wbPxLen = length(pixelOffset);',
        // NDC 半屏=1 ⇒ 像素 = ndc × 屏高/2；未推值(0) ⇒ 保持出厂 0.0012×屏高
        '\t\t\tlet wbCapPx = select(0.0012, uniform.wbDustCap * 0.5, uniform.wbDustCap > 0.0001) * max(uniform.viewport_size.y, 1.0);',
        // ★★ 2026-11-21 与 DUST_WORLD 同口径：目标像素尺寸钳到 [1.4px, wbCapPx]，
        //   近处巨型高斯不再被缩成 0（旧 clamp(...,0,1) 是 garden 黑屏的直接成因）。
        '			let wbK = clamp(wbCapPx / max(wbPxLen, 0.0001), 0.0, 1.0);',
        '\t\t\tpixelOffset = pixelOffset * mix(1.0, wbK, wbDustAmt);',
        '\t\t}',
        '\t}',
        '#endif'
    ].join('\n');

    // 色调调制：wbColorMix=写实色占比（0=全灰基·微尘期，1=全写实·终态，与 m15 DUST_COLOR_TINT
    // 同语义）；wbTone=填充期 gamma 提亮。改 clr（gaussianColor 取自 clr）。
    // ★ 2026-10-15 修「整屏灰白雾层」：第二段 mix 权重原写成 `1.0 - wbColorMix*0.6`
    //   ⇒ 终态 colorMix=1 反而掺 60% 灰基（方向反了）；正确语义=wbColorMix 直接作写实权重。
    var COLOR_WORLD = [
        '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
        '\tif (uniform.wbFxOn > 0.5) {',
        '\t\tvar wbRgbF = vec3f(clr.rgb);',
        '\t\tvar wbToned = pow(wbRgbF, vec3f(1.0 / max(uniform.wbTone, 0.001)));',
        '\t\tvar wbGradF = mix(wbRgbF, wbToned, uniform.wbColorMix);',
        // ★ 2026-11-20 视深分层：近亮远暗 + 近处先上色（L3 色层/L4 纵深）
        '\t\tlet wbDn = clamp(wbDepthV / (wbDepthV + 2.0), 0.0, 1.0);',
        '\t\tlet wbNear = 1.0 - wbDn;',
        '\t\tlet wbCm = clamp(uniform.wbColorMix, 0.0, 1.0);',
        '\t\tlet wbLayerMix = mix(wbCm * mix(0.35, 1.0, wbNear), wbCm, smoothstep(0.85, 1.0, wbCm));',
        '\t\twbGradF = mix(vec3f(0.45, 0.455, 0.46), wbGradF, clamp(wbLayerMix, 0.0, 1.0));',
        '\t\twbGradF = wbGradF * mix(0.55, 1.18, wbNear);',
        '\t\tclr = half4(half3(wbGradF), clr.a);',
        '\t}',
        '#endif'
    ].join('\n');

    var MARK_GATE = 'wbFxOn';

    /**
     * ① 显形闸门：插在两个 proj 分支合流之后（cornerUV 之前），proj/cacheIdx 均已在作用域。
     *   pass 宏守卫：拾取/阴影/prepass 不做闸门（拾取必须全量）。
     */
    // ★ 显形闸门模式（与 KEY2MODE 对齐）：0 random(hash) · 1 sequential(cacheIdx) ·
    //   2 radial(中心向外) · 3 block(世界网格哈希)。终态红线：各分支 wbKey<1.0（fract/min 上限
    //   0.999），revealK→1 时恒全量。位置类模式(2/3) 共用 wbInvVP 反投影世界坐标；无相机矩阵时
    //   JS 侧（pushUniforms 的 effMode 守卫）把模式降到 0，防 wbInvVP=0 把整屏算成全隐/全显。
    // ★★ 2026-10-14 回滚：此前把 4 模式扩到 8 模式（vertical/depth/spiral/rings/checker）属
    //   范围蔓延且引入「默认模式 0 落入 catch-all 被渲染成 checker」的逻辑 bug，且未做真机验证即
    //   提交 ⇒ 回退到 2026-10-13 已落地的 4 模式基线（非 LOD 闭环同款，真机验证过）。LOD 图案
    //   多样性问题应基于「octree 瓦片局部序」这一结构性限制另行评估，而非盲目扩 WGSL 分支。
    var GATE_SRC = [
        '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
        '\tif (uniform.wbFxOn > 0.5) {',
        '\t\tvar wbKey: f32 = 0.0;',
        '\t\tif (uniform.wbFxMode > 0.5 && uniform.wbFxMode < 1.5) {',
        // ★ sequential 加种子相位（fract 保「终态全量」红线：fract(x)<1 恒成立）
        '\t\t\twbKey = fract(f32(cacheIdx) / max(uniform.wbFxCount, 1.0) + fract(uniform.wbFxSeed * 0.2973));',
        '\t\t} else if (uniform.wbFxMode >= 1.5 && uniform.wbFxMode < 2.5) {',
        '\t\t\tlet wbW = uniform.wbInvVP * vec4f(proj.x, proj.y, proj.z, proj.w);',
        '\t\t\tlet wbP = wbW.xyz / max(wbW.w, 0.0001);',
        // ★ radial 显形中心随种子漂移 —— 同为 radial 的图案（ring/disc/torus…）
        //   连点也能看到「波源换了位置」；min 钳制保证 revealK→1 时终态仍全量。
        '\t\t\tlet wbOff = (fract(uniform.wbFxSeed * 0.1731) - 0.5) * uniform.wbFxRadius * 0.6;',
        '\t\t\tlet wbQ = wbP + vec3f(wbOff, wbOff * 0.7, -wbOff * 0.5);',
        '\t\t\twbKey = min(length(wbQ - uniform.wbFxCenter) / max(uniform.wbFxRadius, 0.0001), 0.999);',
        '\t\t} else if (uniform.wbFxMode >= 2.5 && uniform.wbFxMode < 3.5) {',
        '\t\t\tlet wbW2 = uniform.wbInvVP * vec4f(proj.x, proj.y, proj.z, proj.w);',
        '\t\t\tlet wbP2 = wbW2.xyz / max(wbW2.w, 0.0001);',
        '\t\t\tlet wbCell = floor(wbP2 / max(uniform.wbFxRadius * 0.14, 0.001));',
        '\t\t\twbKey = fract(sin(dot(wbCell, vec3f(12.9898, 78.233, 37.719)) + uniform.wbFxSeed) * 43758.5453);',
        // ── v4（2026-10-14 证据驱动扩展）：世界坐标基元 4/5/6，与 0~3 观感可区分 ──
        //   4 ring：同心环带（dist/ringWidth 的 fract）——中水位呈现等值线环纹，
        //     与 radial（径向擦除）观感可区分；fract<1 恒成立 ⇒ 终态全量红线 ✔
        '\t\t} else if (uniform.wbFxMode > 3.5 && uniform.wbFxMode < 4.5) {',
        '\t\t\tlet wbW4 = uniform.wbInvVP * vec4f(proj.x, proj.y, proj.z, proj.w);',
        '\t\t\tlet wbP4 = wbW4.xyz / max(wbW4.w, 0.0001);',
        '\t\t\tlet wbD4 = length(wbP4 - uniform.wbFxCenter);',
        '\t\t\twbKey = fract(wbD4 / max(uniform.wbFxRadius * 0.06, 0.0001) + fract(uniform.wbFxSeed * 0.1731));',
        //   5 grid：世界网格棋盘——偶/奇单元格分两批显形（偶 0~0.55 先、奇 0.55~0.95 后），
        //     中水位呈现棋盘纹理；key 上限 0.55+0.4=0.95 <1 ⇒ 终态全量红线 ✔
        '\t\t} else if (uniform.wbFxMode > 4.5 && uniform.wbFxMode < 5.5) {',
        '\t\t\tlet wbW5 = uniform.wbInvVP * vec4f(proj.x, proj.y, proj.z, proj.w);',
        '\t\t\tlet wbP5 = wbW5.xyz / max(wbW5.w, 0.0001);',
        '\t\t\tlet wbC5 = floor(wbP5 / max(uniform.wbFxRadius * 0.04, 0.001));',
        '\t\t\tlet wbPar = fract((wbC5.x + wbC5.y + wbC5.z) * 0.5) * 2.0;',
        '\t\t\twbKey = wbPar * 0.55 + fract(sin(dot(wbC5, vec3f(12.9898, 78.233, 37.719)) + uniform.wbFxSeed) * 43758.5453) * 0.4;',
        //   6 wave：水平层面扫（相对 center.y 的 fract）——中水位呈现水平层纹；
        //     WGSL fract = x - floor(x) ⇒ 负坐标也落 [0,1) ⇒ 终态全量红线 ✔
        '\t\t} else if (uniform.wbFxMode > 5.5 && uniform.wbFxMode < 6.5) {',
        '\t\t\tlet wbW6 = uniform.wbInvVP * vec4f(proj.x, proj.y, proj.z, proj.w);',
        '\t\t\tlet wbP6 = wbW6.xyz / max(wbW6.w, 0.0001);',
        '\t\t\twbKey = fract((wbP6.y - uniform.wbFxCenter.y) / max(uniform.wbFxRadius * 0.3, 0.0001) + fract(uniform.wbFxSeed * 0.2973));',
        '\t\t} else {',
        // ★ 默认（mode 0 / 未识别）走 hash，保证「终态全量」且不黑屏
        '\t\t\twbKey = fract(sin(f32(cacheIdx) * 0.61803398875 * 12.9898 + uniform.wbFxSeed) * 43758.5453);',
        '\t\t}',
        '\t\tif (wbKey > uniform.wbRevealK) {',
        '\t\t\toutput.position = discardVec;',
        '\t\t\treturn output;',
        '\t\t}',
        '\t}',
        '#endif'
    ].join('\n');

    /**
     * ② 尘埃收细（v2 新增）：把 `let cornerClipped = cornerUV * f32(clip);` 换成
     *   `var` + 收细块。**位置与 UV 同步缩放** ⇒ 小的实心尘点（对标 demo 1.3~2.5px 点径）。
     *   · 只收细不放大：scaleFactor = min(1, DUST_PX / 当前角半径)
     *   · wbSkelScale=1（L4）⇒ mix 系数 0 ⇒ scaleFactor=1 ⇒ **逐像素等价引擎原生**
     *   · pass 宏 + wbFxOn 双守卫 ⇒ 拾取/阴影/prepass 与「未注入」时零影响
     */
    var DUST_ANCHOR = 'let cornerClipped = cornerUV * f32(clip);';
    var DUST_REPL = [
        'var cornerClipped = cornerUV * f32(clip);',
        '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
        '\tif (uniform.wbFxOn > 0.5) {',
        '\t\tlet wbPix = length(cornerClipped.x * v1 + cornerClipped.y * v2);',
        // ★★ 2026-10-14 交接曲线对齐 GLSL(m14)：目标尺寸 DUST_PX=5.4 引擎单位（1 单位≈0.5
        //   屏幕 px ⇒ ≈σ0.68px）与 GLSL 侧 wbDepth*0.0009（≈σ0.9px）本就同量级，无需改；
        //   但原实现用**线性** mix(1,floor,1-skelScale) ⇒ L2 中段(skelScale≈0.5)尘埃就缩小
        //   一半，而 GLSL 是 smoothstep(0.60,0.95,skelScale)（0.60 前全尘埃、末段才快速转
        //   写实）⇒ LOD 比非 LOD 提早"变大"约半个 L2。改为同款 smoothstep，节奏逐帧对齐。
        '\t\tlet wbDust = 1.0 - clamp(uniform.wbSkelScale, 0.0, 1.0);',
        '\t\tlet wbFloor = min(1.0, uniform.wbDustPx / max(wbPix, 0.0001));',
        '\t\tlet wbK = smoothstep(0.60, 0.95, clamp(uniform.wbSkelScale, 0.0, 1.0));',
        '\t\tcornerClipped = cornerClipped * mix(1.0, wbFloor, wbK);',
        '\t}',
        '#endif'
    ].join('\n\t');

    /**
     * ③ 色调调制（v2 新增）：挂在最终 `output.gaussianColor = half4(...)` 之后
     *   （GSPLAT_OVERDRAW 的 if/else 合流处），与 m14 的 GLSL 注入式逐字对齐：
     *     rgb = mix(灰基, rgb, colorMix) ; rgb *= tone ; a *= mix(0.60,1.0,smoothstep(0.60,0.95,skelScale))
     *   ★ 锚点选 `#endif\n#ifndef DITHER_NONE`：既在赋值之后，又**不在任何条件编译分支里**
     *     （若挂在 `#ifndef DITHER_NONE` 内部，DITHER_NONE 变体就会漏掉 ⇒ 静默半截注入）。
     */
    // ★ `\r?` 与捕获组前的 `\t` 都不能少：vendor-engine.js 是 CRLF 换行，且 `#ifndef DITHER_NONE`
    //   在源串里带一个前导制表符（第一版两者都漏 ⇒ 锚点匹配不上 ⇒ 注入静默跳过）。
    var COLOR_ANCHOR_RE = /\n\t#endif\r?\n\t(#ifndef DITHER_NONE)/;
    var COLOR_SRC = [
        '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
        '\tif (uniform.wbFxOn > 0.5) {',
        '\t\tlet wbGray = vec3f(0.45, 0.455, 0.46);',
        '\t\tlet wbDn = clamp(viewDepth / (viewDepth + 2.0), 0.0, 1.0);',
        '\t\tlet wbNear = 1.0 - wbDn;',
        '\t\tlet wbCm = clamp(uniform.wbColorMix, 0.0, 1.0);',
        '\t\tlet wbLayerMix = mix(wbCm * mix(0.35, 1.0, wbNear), wbCm, smoothstep(0.85, 1.0, wbCm));',
        '\t\tlet wbRgb = mix(wbGray, vec3f(output.gaussianColor.rgb), clamp(wbLayerMix, 0.0, 1.0));',
        '\t\tlet wbDepthTone = mix(0.55, 1.18, wbNear);',
        '\t\tlet wbAlphaK = mix(0.60, 1.0, smoothstep(0.60, 0.95, clamp(uniform.wbSkelScale, 0.0, 1.0)));',
        // ★★ 2026-10-13 修「LOD 模型整屏黑 + 249 条 invalid pipeline」（真机实锤）：
        //   `output.gaussianColor` 是 **half4（f16）**，`.a * wbAlphaK` 是 f16×f32 ——
        //   WGSL 没有 (f16, f32) 的乘法重载 ⇒ 整条 shader 编译失败 ⇒ 材质管线全灭
        //   ⇒ 每帧 SetPipeline/Submit 全部 invalid ⇒ 石头绿植园黑屏。
        //   （编译器只报第一个错：`a * wbAlphaK`；rgb 侧 wbRgb 是 vec3f×f32 合法。）
        //   ⇒ alpha 侧显式 half() 收窄，保证全表达式 f16。
        '\t\toutput.gaussianColor = half4(half3(wbRgb * uniform.wbTone * wbDepthTone), output.gaussianColor.a * half(wbAlphaK));',
        '\t}',
        '#endif'
    ].join('\n');

    // 注入标记（回读校验用）
    var MARK_GATE = 'wbFxOn';
    var MARK_DUST = 'wbDustPx';
    var MARK_DISC = 'wbDustHard';   // ★ 路径 A：片段圆盘 mask 标记（编译错误检测 + 防重入）

    /** 候选注册表探测：命中含 vertexMain 的 gsplatHybridVS 那个 */
    function findWgslSource(mat, device) {
        var langs = [];
        if (typeof SHADERLANGUAGE_WGSL !== 'undefined') langs.push(SHADERLANGUAGE_WGSL);
        langs.push('wgsl', 'glsl');
        var regs = [];
        try { if (mat && typeof mat.getShaderChunks === 'function') regs.push(mat.getShaderChunks(langs[0])); } catch (e0) { /* ignore */ }
        for (var li = 0; li < langs.length; li++) {
            try { if (device && typeof ShaderChunks !== 'undefined') regs.push(ShaderChunks.get(device, langs[li])); } catch (e1) { /* ignore */ }
        }
        try { if (typeof pc !== 'undefined' && pc.shaderChunks) regs.push(pc.shaderChunks.wgsl || pc.shaderChunks.glsl); } catch (e2) { /* ignore */ }
        try { if (typeof window !== 'undefined' && window.pc && window.pc.shaderChunks) regs.push(window.pc.shaderChunks.wgsl || window.pc.shaderChunks.glsl); } catch (e3) { /* ignore */ }
        for (var i = 0; i < regs.length; i++) {
            var src = null;
            try {
                src = (regs[i] && typeof regs[i].get === 'function') ? regs[i].get('gsplatHybridVS') : (regs[i] && regs[i]['gsplatHybridVS']);
            } catch (e4) { src = null; }
            if (typeof src === 'string' && src.indexOf('vertexMain') !== -1) return { reg: regs[i], src: src };
        }
        return null;
    }

    /**
     * 回滚：把注册表源串还原成引擎原始串，并让所有已注册材质回到「原生全量显形」。
     * ★ 触发条件：捕获到源自本 mod 注入的 WGSL 编译错误。绝不让注入把画面搞黑。
     */
    function revertPatch() {
        try {
            var oc = STATE._origChunks || [];
            for (var i = 0; i < oc.length; i++) {
                try {
                    var set = ShaderChunks.get(oc[i].dev, oc[i].lang);
                    if (!set) continue;
                    if (typeof set.set === 'function') set.set(oc[i].name, oc[i].src); else set[oc[i].name] = oc[i].src;
                } catch (e) { /* ignore */ }
            }
        } catch (e) { /* ignore */ }
        STATE.patched = false;
        STATE.reverted = true;
        try {
            for (var j = 0; j < _fxMats.length; j++) {
                try { _fxMats[j].setParameter('wbFxOn', 0); } catch (e2) { /* ignore */ }
            }
        } catch (e3) { /* ignore */ }
        _fxMats.length = 0;
        STATE.renderers = 0;
    }

    /** 编译错误回调：仅当错误代码里带本 mod 的符号时才回滚（避免误伤引擎自身告警） */
    function onShaderCompileError(code, msg) {
        try {
            var ours = !!code && (code.indexOf(MARK_GATE) !== -1 || code.indexOf(MARK_DUST) !== -1 || code.indexOf(MARK_DISC) !== -1);
            if (!ours) return;
            STATE.compileErrors = (STATE.compileErrors || 0) + 1;
            STATE.lastCompileError = String(msg || '').slice(0, 300);
            console.warn(TAG + ' ⚠️ WGSL 编译错误（源自本 mod 注入）⇒ 回滚到引擎原生: '
                + STATE.lastCompileError);
            revertPatch();
        } catch (e) { /* ignore */ }
    }

    /**
     * 编译产物回读：包 GPUDevice.createShaderModule，统计 hybrid 模块里到底有没有
     * 我们的闸门代码 ⇒ 这是「注入是否真的编进 GPU」的唯一硬证据（验收 C）。
     */
    function hookShaderCompile(device) {
        try {
            var wgpu = device && device.wgpu;
            if (!wgpu || typeof wgpu.createShaderModule !== 'function' || wgpu.__wbOctreeFxHook) return false;
            var orig = wgpu.createShaderModule.bind(wgpu);
            wgpu.__wbOctreeFxHook = true;
            wgpu.createShaderModule = function (desc) {
                var mod = null;
                var code = desc && desc.code;
                try { mod = orig(desc); } catch (e) {
                    onShaderCompileError(code, (e && e.message) || String(e));
                    throw e;
                }
                try {
                    if (typeof code === 'string' && code.indexOf('sortedIndices') !== -1
                        && code.indexOf('projCache') !== -1) {
                        if (code.indexOf(MARK_GATE) !== -1) STATE.compiledWithFx += 1;
                        else STATE.compiledWithoutFx += 1;
                    }
                } catch (e2) { /* ignore */ }
                try {
                    if (mod && typeof mod.getCompilationInfo === 'function') {
                        var p = mod.getCompilationInfo();
                        if (p && typeof p.then === 'function') {
                            p.then(function (info) {
                                try {
                                    var msgs = (info && info.messages) || [];
                                    for (var i = 0; i < msgs.length; i++) {
                                        if (msgs[i] && msgs[i].type === 'error') {
                                            onShaderCompileError(code, msgs[i].message);
                                            break;
                                        }
                                    }
                                } catch (e3) { /* ignore */ }
                            }, function () { /* ignore rejection */ });
                        }
                    }
                } catch (e4) { /* ignore */ }
                return mod;
            };
            return true;
        } catch (e) { return false; }
    }

    /**
     * 打补丁（幂等）。成功写入后**回读校验**：源串里必须同时出现闸门与收细标记，
     * 否则视为注入未落盘（注册表只读 / 被覆盖）⇒ 返回 false（fail-soft，走引擎原生）。
     */
    /** ★ v5.5：对单份 hybrid VS 源串做完整注入（注册表与 _shaderDesc 共用同一替换管线） */
    /** gsplatVS（= gsplat_default，渲染 LOD 的材质）：世界坐标取 center.modelCenterModified。
     *   锚点：alphaClipForward 声明 / clipCorner 调用（其后注入 GATE+DUST）/ clr=half4(clrF32)（其后注入 COLOR）。 */
    function injectGsplatVS(src) {
        // ★ WGSL gsplatVS 的 uniform 声明格式不定，且必须声明在模块作用域（函数外），
        //   故 UNIFORM_DECL 锚在 vertexMain 签名之前注入。
        //   ★★ GATE/DUST 都锚在 clipCorner 调用后——此处位于 `#if GSPLAT_2DGS` 之前，
        //   无论 2DGS 宏是否定义都必编译（教训：锚进 #else 分支会被预处理器整支剥掉，
        //   gate 静默失效）；initCenter(64468) 已赋好 center.proj 可安全反投影。
        //   COLOR 锚在 clr=half4(clrF32) 后。
        var aU = 'fn vertexMain(input: VertexInput) -> VertexOutput {';
        var aG = 'clipCorner(&corner, clr.w);';
        var aC = 'clr = half4(clrF32);';
        if (typeof src !== 'string' || src.indexOf(MARK_GATE) !== -1) return null;   // 已打标/非串
        // ★ #50（2026-11-03）：锚缺失先看设备。quad 路线强制 webgl=1（m14:445）⇒ 该设备用的是
        //   GLSL chunk 表，这份 **WGSL** gsplatVS 根本不会被编译 ⇒ 缺锚属正常，打成 ⚠ 会让人
        //   以为注入失败（实测累积 128 条）。WebGPU 上仍缺锚才是真缺口，继续 ⚠。
        function _anchorMiss(what) {
            var kind = 'unknown';
            try {
                var d = _fxApp && _fxApp.graphicsDevice;
                kind = d ? (d.isWebGPU ? 'WebGPU' : 'WebGL2') : 'unknown';
            } catch (e) { /* 设备不可达 ⇒ 按未知处理 */ }
            if (kind === 'WebGL2') {
                console.log(TAG + ' ⓘ gsplatVS 缺锚 ' + what + '（device=WebGL2 走 GLSL chunk，WGSL 这份不参与编译，属正常）');
            } else {
                console.warn(TAG + ' ⚠️ gsplatVS 缺锚 ' + what + '（device=' + kind + '）');
            }
            return null;
        }
        if (src.indexOf(aU) === -1) return _anchorMiss('aU(vertexMain)');
        if (src.indexOf(aG) === -1) return _anchorMiss('aG(clipCorner)');
        if (src.indexOf(aC) === -1) return _anchorMiss('aC(clr=half4)');
        return src.replace(aU, UNIFORM_DECL + '\n' + SHAPE_FNS + '\n\n' + aU)
                  .replace(aG, aG + '\n' + GATE_WORLD + '\n' + DUST_WORLD)
                  .replace(aC, aC + '\n' + COLOR_WORLD);
    }

    /** ★ 2026-11-24：**GLSL** gsplatVS 的门控注入（WebGL2 上引擎流式路线唯一可达的 VS 通道）。
     *   背景：injectGsplatVS 只认 WGSL 语法（fn vertexMain），WebGL2 的 GLSL chunk 因此
     *   静默跳过（日志只有 glsl:gsplatPS）⇒ 大模型（converted SOG）四层逐点效果一直是死码。
     *   本版只做「相机中心径向门控」：screen-space NDC 半径 = length(proj.xy/proj.w)，
     *   相机焦点在视线轴上 ⇒ 其 NDC=(0,0) ⇒ 天然从画面中心向外扩散。
     *   锚：`void main(void) {`（声明 uniform）/ `clipCorner(corner, clr.w);`（其后门控）。
     *   fail-soft：缺锚返回 null，不动原 shader；PICK/SHADOW/PREPASS 宏内不生效。 */
    function injectGsplatVS_GLSL(src) {
        var MARK = 'WB_GATE_GLSL_V2';
        var aMain = 'void main(void) {';
        var aG = 'clipCorner(corner, clr.w);';
        if (typeof src !== 'string' || src.indexOf(MARK) !== -1) return null;
        if (src.indexOf(aMain) === -1 || src.indexOf(aG) === -1) return null;
        var decl = 'uniform float wbFxOn;\nuniform float wbRevealK; // ' + MARK + '\nuniform float wbSkeleton;\nuniform float wbRevealRaw;\nuniform float wbKeyMode;\nuniform float wbDNear;\nuniform float wbDFar;\n';
        // ★ 2026-11-24 v3：显形键支持「从前往后」（用户口径：镜头前最近的先出来）。
        //   默认 depth 模式：key = (视深 - near)/(far - near)，视深 = -center.view.z；
        //   相机不可用时 wbKeyMode=1 退回屏幕半径（旧行为，绝不黑屏）。
        var gate = [
            '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
            '\tif (wbFxOn > 0.5) {',
            '\t\tif (wbRevealK < 0.999) {',
            '\t\t\tfloat wbKey;',
            '\t\t\tif (wbKeyMode < 0.5) {',
            '\t\t\t\tfloat wbDepth = -center.view.z;',
            '\t\t\t\twbKey = clamp((wbDepth - wbDNear) / max(wbDFar - wbDNear, 0.0001), 0.0, 1.0);',
            '\t\t\t} else {',
            '\t\t\t\tvec2 wbNdc = center.proj.xy / max(abs(center.proj.w), 0.0001);',
            '\t\t\t\twbKey = clamp(length(wbNdc), 0.0, 1.0);',
            '\t\t\t}',
            '\t\t\tif (wbKey > wbRevealK) { gl_Position = discardVec; return; }',
            '\t\t}',
            '\t\tfloat wbDustK = 1.0 - smoothstep(0.60, 0.95, clamp(wbSkeleton, 0.0, 1.0));',
            '\t\twbDustK *= 1.0 - smoothstep(0.02, 0.20, clamp(wbRevealRaw, 0.0, 1.0));',
            '\t\tif (wbDustK > 0.001) corner.offset.xyz *= mix(1.0, 0.5, wbDustK);',
            '\t}',
            '#endif'
        ].join('\n');
        return src.replace(aMain, decl + aMain).replace(aG, aG + '\n' + gate);
    }

    /** gsplatHybridVS：世界坐标由 wbInvVP × proj 反推。锚点：clipToViewZ / cornerUV /
     *  cornerClipped（存在性校验）/ pixelOffset（尘埃注入点，改 var 后封顶）/ gaussianUV。 */
    function injectHybridVS(src) {
        var aU = 'uniform clipToViewZ: vec4f;';
        var aG = 'let cornerUV = vec2f(vertex_position.xy);';
        var aD = 'let cornerClipped = cornerUV * f32(clip);';       // 存在性校验（不改写）
        var aPx = 'let pixelOffset = cornerClipped.x * v1 + cornerClipped.y * v2;';
        var aC = 'output.gaussianUV = half2(cornerClipped);';
        if (typeof src !== 'string' || src.indexOf(MARK_GATE) !== -1) return null;   // 已打标/非串
        if (src.indexOf(aU) === -1) { console.log(TAG + ' ⚠️ hybrid 缺锚 aU(clipToViewZ)'); return null; }
        if (src.indexOf(aG) === -1) { console.log(TAG + ' ⚠️ hybrid 缺锚 aG(cornerUV)'); return null; }
        if (src.indexOf(aD) === -1) { console.log(TAG + ' ⚠️ hybrid 缺锚 aD(cornerClipped)'); return null; }
        if (src.indexOf(aPx) === -1) { console.log(TAG + ' ⚠️ hybrid 缺锚 aPx(pixelOffset)'); return null; }
        if (src.indexOf(aC) === -1) { console.log(TAG + ' ⚠️ hybrid 缺锚 aC(gaussianUV)'); return null; }
        return src.replace(aU, aU + '\n' + UNIFORM_DECL + '\n' + SHAPE_FNS)
                  .replace(aG, aG + '\n' + GATE_HYBRID)
                  .replace(aPx, 'var pixelOffset = cornerClipped.x * v1 + cornerClipped.y * v2;' + '\n' + DUST_HYBRID)
                  .replace(aC, aC + '\n' + COLOR_WORLD);
    }

    // ── gsplatPS（渲染片段，GLSL/WGSL 共用）：硬颗粒圆盘 mask（路径 A，2026-10-21）──
    // ★ 设计：复用 LOD 已有的完整四层闭环（时间轴/图案/凝结全在 m27），只把尘埃期软高斯
    //   裁成硬圆——与 m31 的 1.3px 硬点同质感，且**零坐标依赖、零第二几何**（同一 splat）。
    //   锚点：片段内 `X = dot(gaussianUV, gaussianUV);`（A=局部半径²；gaussianUV 即局部坐标）。
    //   fail-soft：缺锚 ⇒ 返回 null（不动原 shader，保持软尘现状，零回归）。
    //   ★ 设计契约：`docs/04-开发文档/LOD路线微尘颗粒闭环设计-v1.0.md` §6（改本函数/阈值前必读）：
    //     ① 只影响 LOD（quad 不激活 m27 ⇒ wbDustHard 恒 0）；② 拾取通道已守卫（pass 宏+独立 pick 着色器）；
    //     ③ skelScale≥0.95 ⇒ wbDustHard=0 ⇒ 写实逐位不变；④ 阈值 WB_DUST_DISC2 默认 0.78（?wbdustdisc 覆盖）。
    function injectGsplatPS(src) {
        // ★★ 2026-10-21 真机修复 v3（8522 黑屏**真根因**，本地 WebGPU 复现实锤）：
        //   patchWgslMaterial 调用注入器只传 src 不传 lang（本文件 targets 循环 `var p = inj(src);`）
        //   ⇒ 此处 lang 恒 undefined ⇒ isWgsl 恒 false ⇒ WGSL 的 gsplatPS 块被按 GLSL 处理：
        //   前缀加了 GLSL 声明 `uniform float wbDustHard;`。WGSL 解析器按 `uniform 名: 类型;` 拆行，
        //   该行无冒号 ⇒ name='float'、type=undefined ⇒ uniformTypeToNameWGSL[undefined][0]
        //   ⇒ 8522 连刷崩、LOD 黑屏（真机 + 本地 WebGPU 复现一致；此前 Node 复现因显式传 'wgsl'
        //   而失真）。改为**按内容判语言**：WGSL 块必有 `fn x(` / `@fragment`，GLSL 块必无——
        //   与 VS 注入器靠 WGSL 锚点自然跳过 GLSL 块的机制同构。
        var isWgsl = /@fragment|fn\s+[A-Za-z_]/.test(src);
        var langName = isWgsl ? 'wgsl' : 'glsl';
        var marker = isWgsl ? 'wbDustAmt' : 'wbDustHard';   // 各语言块的防重入标记（WGSL 块不含 wbDustHard）
        if (typeof src !== 'string' || src.indexOf(marker) !== -1) return null;   // 非串/已注入
        // 锚点：高斯覆盖量 `X = dot(gaussianUV, gaussianUV);`（A=局部半径²；gaussianUV 即局部坐标）。
        // ★ 双写法兼容：GLSL `mediump float A = dot(...)` 与 WGSL `let A: half = dot(...)`（变量名与
        //   = 间夹 `: half` 类型注解）——旧正则要求「两词后直接 =」匹配不了 WGSL ⇒ WebGPU/LOD 走
        //   fail-soft（圆盘未注入）。故用 `(?::\s*\w+)?` 吞掉类型注解。
        var reAssign = /([a-zA-Z_$][\w$]*\s*(?::\s*[\w]+)?\s*=\s*dot\(\s*gaussianUV\s*,\s*gaussianUV\s*\)\s*;)/;
        if (!reAssign.test(src)) {
            console.log(TAG + ' ⚠️ PS(' + langName + ') 缺锚 dot(gaussianUV) ⇒ 跳过硬颗粒（fail-soft）');
            return null;
        }
        // pass 守卫（拾取/阴影/prepass 不做圆盘 —— 否则拾取 ID 漏读）
        var guard = '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)';
        var blockGL = guard + '\n' +
            '\tif (wbDustHard > 0.001) {\n' +
            '\t\tfloat wbA = dot(gaussianUV, gaussianUV);\n' +
            '\t\tif (wbA > wbDustHard) discard;\n' +
            '\t}\n' + '#endif';
        var blockWG = guard + '\n' +
            // ★★ 2026-10-21 真机修复 v2：WGSL 块【零新增 uniform】——上一版给 PS 新增
            //   `uniform wbDustHard: f32;` 声明，真机 WebGPU 上 WebgpuShaderProcessorWGSL
            //   .getUniformShaderDeclaration 崩（uniformTypeToNameWGSL[type][0] 读 undefined，
            //   连刷 67+ 错、LOD 黑屏；无头 --disable-webgpu 走 GLSL 验不到）。现改为复用
            //   VS 侧 UNIFORM_DECL 已声明、pushUniforms 每帧推送（真机生产验证过）的
            //   wbSkeleton 现算尘埃量（与 DUST_WORLD 同式同阈值），阈值烘焙为字面量
            //   （?wbdustdisc 旋钮值打进源码）。WGSL 处理器解析链上无任何新增符号。
            '\tlet wbDustAmt = 1.0 - smoothstep(0.60, 0.95, clamp(uniform.wbSkeleton, 0.0, 1.0));\n' +
            '\tif (wbDustAmt > 0.001) {\n' +
            '\t\tlet wbA = dot(gaussianUV, gaussianUV);\n' +
            '\t\tif (f32(wbA) > f32(' + WB_DUST_DISC2 + ')) { discard; }\n' +
            '\t}\n' + '#endif';
        var body = (isWgsl ? blockWG : blockGL);
        var out = src.replace(reAssign, function (m) { return m + '\n' + body; });
        if (!isWgsl) out = 'uniform float wbDustHard;\n' + out;   // 仅 GLSL 需显式声明（wbDustHard uniform 只给 GLSL 用）
        if (out.indexOf(marker) === -1) return null;             // 注入未落地 ⇒ 跳过
        return out;
    }

    function patchWgslMaterial(mat, device) {
        if (STATE.patched) return true;
        // ★★ 2026-10-13：编译失败回滚后**永不再注入**。旧版只清 STATE.patched ⇒ 回滚后
        //   下一个材质创建时这里原样重注入同一份坏 WGSL ⇒ 再次编译失败 ⇒ invalid pipeline
        //   持续刷屏、画面持续黑。
        if (STATE.reverted) return false;
        // ★★ 2026-10-15 根因修正：渲染 LOD 的材质 vertexWGSL = '#include "gsplatVS"'
        //   （= gsplat_default），旧实现却补在 gsplatHybridVS（不渲染的块）⇒ gate 静默失效，
        //   k=0 实验画面照常即实锤。现直接补正表 ShaderChunks.get(device, lang) 的
        //   gsplatVS 与 gsplatHybridVS 两份（wgsl+glsl），并失效同名 shader 缓存强制重建。
        var dev = device || (window.pc && window.pc.app && window.pc.app.graphicsDevice);
        if (!dev || typeof ShaderChunks === 'undefined') { STATE.reason = 'no-device-or-shaderchunks'; return false; }
        if (!STATE._origChunks) STATE._origChunks = [];
        var ok = false, reason = null;
        // ★ 路径 A 逃生阀（2026-10-21）：?wbdiscwgsl=0 ⇒ 跳过 WGSL PS 圆盘注入，
        //   LOD(WebGPU) 回退 m27 原有软尘（真机万一仍有问题的秒级回退通道，无需重新发版）。
        var _discWgslOn = numParam('wbdiscwgsl', 1) !== 0;
        var targets = [
            [dev, 'wgsl', 'gsplatVS', injectGsplatVS],
            [dev, 'wgsl', 'gsplatHybridVS', injectHybridVS],
            [dev, 'glsl', 'gsplatVS', injectGsplatVS],
            [dev, 'glsl', 'gsplatHybridVS', injectHybridVS]
        ];
        if (_discWgslOn) targets.push([dev, 'wgsl', 'gsplatPS', injectGsplatPS]);   // WGSL 圆盘（零新增 uniform 版）
        targets.push([dev, 'glsl', 'gsplatPS', injectGsplatPS]);                    // GLSL 圆盘（无头已验证）
        // ★ 2026-11-24：试验口开启时才补 GLSL VS 门控（WebGL2 引擎流式路线唯一可达的 VS 通道）
        // ★ 2026-11-24：注入成功才置全局标记（m31 据此停用微尘接管，避免「整屏白点星场」）
        if (WB_LOD_RAD) targets.push([dev, 'glsl', 'gsplatVS', function (src) {
            var p = injectGsplatVS_GLSL(src);
            if (p) { try { window.__wbGateGLSL = true; } catch (e2) { /* ignore */ } }
            return p;
        }]);
        for (var ti = 0; ti < targets.length; ti++) {
            var lang = targets[ti][1], name = targets[ti][2], inj = targets[ti][3];
            try {
                var set = ShaderChunks.get(dev, lang);
                if (!set) continue;
                var src = (typeof set.get === 'function') ? set.get(name) : set[name];
                if (typeof src !== 'string') continue;
                if (src.indexOf(MARK_GATE) !== -1) { ok = true; continue; }   // 已打过（幂等）
                var p = inj(src);
                if (!p) continue;
                // 保存原始串，供编译失败时回滚（每个块只存一次）
                var saved = false;
                for (var si = 0; si < STATE._origChunks.length; si++) {
                    if (STATE._origChunks[si].lang === lang && STATE._origChunks[si].name === name) { saved = true; break; }
                }
                if (!saved) STATE._origChunks.push({ dev: dev, lang: lang, name: name, src: src });
                if (typeof set.set === 'function') set.set(name, p); else set[name] = p;
                ok = true;
                console.log(TAG + ' ✅ 注入 ' + lang + ':' + name + '（' + p.length + ' 字符）');
            } catch (e) { reason = reason || ('exc:' + name + ':' + (e && e.message)); }
        }
        if (!ok) {
            STATE.reason = reason || 'anchors-missing-in-all-targets';
            console.warn(TAG + ' ⚠️ WGSL 注入失败（回退引擎原生）: ' + STATE.reason);
            return false;
        }
        // 失效同名 shader 缓存 + 清已注册材质变体，确保从补丁源重建
        try {
            var pl = (typeof getProgramLibrary === 'function') ? getProgramLibrary(dev) : (dev && dev.programLibrary);
            if (pl && pl.processedCache && typeof pl.processedCache.delete === 'function') {
                pl.processedCache.delete('UnifiedSplatMaterial');
                pl.processedCache.delete('UnifiedSplatHybridMaterial');
            }
        } catch (e) { /* best-effort */ }
        for (var mi = 0; mi < _fxMats.length; mi++) {
            try { if (typeof _fxMats[mi].clearVariants === 'function') _fxMats[mi].clearVariants(); } catch (e) {}
        }
        if (mat && typeof mat.clearVariants === 'function') { try { mat.clearVariants(); } catch (e) {} }
        STATE.patched = true;
        console.log(TAG + ' ✅ gsplatVS/gsplatHybridVS WGSL 注入完成 v3（双块 + 闸门 + 尘埃收细 + 色调，pass 宏守卫）');
        return true;
    }

    function patchWgsl(renderer) {
        if (M27_OFF) return false;
        return patchWgslMaterial(renderer && renderer._material, renderer && renderer.device);
    }

    // ── 已注入的 hybrid 材质注册表（每帧 uniform 推送目标）──────────────────
    var _fxMats = [];
    function registerMaterial(mat) {
        if (!mat || _fxMats.indexOf(mat) !== -1) return;
        _fxMats.push(mat);
        STATE.renderers = _fxMats.length;
        console.log(TAG + ' ✅ octree 特效已激活：材质 #' + _fxMats.length + '（WGSL v3 双块注入 + 每帧 uniform 推送就绪）');
    }

    // ★ 相机节点多源探测（2026-10-13）：radial/block 依赖 `wbInvVP` 做世界坐标
    //   反投影；若拿不到相机 ⇒ 推送的 invVP 为未初始化（全 0）⇒ key 退化成常数
    //   ⇒ 所有空间类图案长得一模一样（闸门实测 radial vs block 仅 0.08% 差异）。
    //   ① director.camerasMap 的键（引擎 62330，键是带 .node 的 camera 组件）
    //   ② app.root.findComponent('camera')  ③ app.root 递归扫描兜底
    var _fxCamNode = null;
    function findCameraNode() {
        try {
            if (_fxCamNode && _fxCamNode.camera) return _fxCamNode;
        } catch (e) { /* ignore */ }
        try {
            var app = _fxApp;
            if (app && app.root && typeof app.root.findComponent === 'function') {
                var c = app.root.findComponent('camera');
                if (c && c.node) { _fxCamNode = c.node; return c.node; }
            }
        } catch (e) { /* ignore */ }
        try {
            var root = _fxApp && _fxApp.root;
            if (root && typeof root.forEach === 'function') {
                var found = null;
                root.forEach(function (n) {
                    if (!found && n && n.camera) found = n;
                });
                if (found) { _fxCamNode = found; return found; }
            }
        } catch (e2) { /* ignore */ }
        return null;
    }

    /** 兜底 invVP：拿不到 renderer 时用 app 主相机算（radial/block 用） */
    function computeInvVPFromApp() {
        try {
            var node = findCameraNode();
            var cam = node && node.camera && node.camera.camera;
            if (!cam || !cam.viewMatrix || !cam.projectionMatrix) return null;
            if (!ensureMat4()) return null;
            _mat4b.copy(cam.viewMatrix);
            _mat4a.copy(cam.projectionMatrix);
            _mat4vp.mul2(_mat4a, _mat4b);
            _mat4vp.invert();
            return _mat4vp;
        } catch (e) { return null; }
    }

    /** 从 director 拿材质（WebGPU hybrid 材质创建即 fire） */
    function hookDirectorMaterial(app) {
        try {
            var cands = [
                app.scene && app.scene.gsplat,
                app.renderer && app.renderer.gsplatDirector,
                app.gsplat && app.gsplat.director
            ];
            var dir = null;
            for (var ci = 0; ci < cands.length; ci++) {
                var cd = cands[ci];
                if (cd && cd.eventHandler && typeof cd.eventHandler.on === 'function') { dir = cd; break; }
            }
            if (!dir) {
                if (!STATE.directorMiss) {
                    STATE.directorMiss = 'dir=' + !!cands[0] + '/' + !!cands[1] + '/' + !!cands[2]
                        + ' eh=' + !!(cands[0] && cands[0].eventHandler);
                }
                return false;
            }
            if (dir.__wbOctreeFxHooked) {
                // 已挂 ⇒ 每帧再试一次编译钩子（device.wgpu 可能异步才就绪）
                try { if (app && app.graphicsDevice) hookShaderCompile(app.graphicsDevice); } catch (e0) { /* ignore */ }
                return true;
            }
            dir.__wbOctreeFxHooked = true;
            STATE.directorHooked = true;
            dir.eventHandler.on('material:created', function (material, camera) {
                try {
                    // ★ 顺手记下相机节点（事件第二参就是 CameraComponent，vendor:62260）
                    if (camera && camera.node) _fxCamNode = camera.node;
                    if (!material) return;
                    if (!STATE.patched) {
                        patchWgslMaterial(material, (app && app.graphicsDevice) || dir.device || material.device);
                    }
                    registerMaterial(material);
                } catch (e) { /* ignore */ }
            });
            try { if (app && app.graphicsDevice) hookShaderCompile(app.graphicsDevice); } catch (e1) { /* ignore */ }
            return true;
        } catch (e) { return false; }
    }

    // ── v3（2026-10-13）：WebGL2 quad 回落路线的 GLSL 四层通道 ──────────────────
    //   octree 瓦片在 WebGL2 由引擎回落 quad/GLSL 渲染，m14 注入的闸门/微尘/色调
    //   代码在场（chunk 级），但 m13~m15 帧驱动已对 octree 守卫直通（单瓦片 count
    //   标定会造成巨矩形/钳制尘点）⇒ 由本 mod 推同一套 uniform，复用 m14 导出的
    //   幂等补丁器（window.__wbRevealChunkFx）。hash 闸门对每瓦片 splatId 序无关 ⇒
    //   跨瓦片统计一致（均匀显形），无「单资源假设」错位问题。
    //   危险位契约：uRevealK=1e9（分支③永不激活）、uWbOrderReady=0（分支①永不激活）、
    //   uWbHash=1（强制走分支②哈希闸门）。WebGPU（WGSL 注入成功）时本函数同样被调用，
    //   但 GLSL uniform 对 hybrid ShaderMaterial 无键 ⇒ setParameter 静默忽略，零干扰。
    function pushGlslFallback(renderer) {
        try {
            var gdev = renderer && renderer.device;
            var gmats = (renderer && renderer._material) ? [renderer._material] : _fxMats;
            if (!gmats.length) return;
            // ★ WebGL2 回落也要注册材质（STATE.renderers 是早揭闩锁的条件之一；
            //   registerMaterial 幂等，且让 m24/探针能看到 renderers>0）
            if (renderer && renderer._material && typeof registerMaterial === 'function') {
                try { registerMaterial(renderer._material); } catch (e0r) { /* ignore */ }
            }
            // ★ 安全阀：四层未起播（TL 未初始化/NaN）时推「完全不调制」的中性值——
            //   绝不能把 uRevealP=0/NaN 推进去（uWbHash=1 下 hash>=0 恒真 ⇒ 全灭黑屏）
            var running = !!(TL.running || STATE.playing);
            var p = running ? clamp01(STATE.progress) : 1;
            // ★ 2026-11-21 与 WGSL 同口径：L1~L3 全量显形（观感交给 tone/colorMix）
            if (TL.phase === 'L1' || TL.phase === 'L2' || TL.phase === 'L3') p = 1;
            var dust = (DBG_SKEL !== null) ? DBG_SKEL : (running && isFinite(TL.skelScale) ? TL.skelScale : 1);
            var tone = running && isFinite(TL.tone) ? Math.pow(clamp01(TL.tone), 0.4545) : 1;
            var cmix = running && isFinite(TL.colorMix) ? clamp01(TL.colorMix) : 1;
            for (var gi = 0; gi < gmats.length; gi++) {
                var gm = gmats[gi];
                try {
                    window.__wbRevealChunkFx.patch(gdev, gm);
                    window.__wbRevealChunkFx.pushStatic(gm);     // 安全基座：uRevealK=1e9 / uWbHash=1 / 中性微尘
                    gm.setParameter('uRevealK', 1e9);            // 契约位：分支③永不激活
                    gm.setParameter('uWbOrderReady', 0);         // 契约位：分支①永不激活
                    gm.setParameter('uWbHash', 1);
                    gm.setParameter('uRevealP', p);
                    gm.setParameter('uWbSkelScale', dust);
                    gm.setParameter('uWbDust', dust);
                    gm.setParameter('uWbAlpha', dust);
                    gm.setParameter('uWbColorMix', cmix);
                    gm.setParameter('uWbTone', tone);
                    gm.setParameter('uWbSkelK', 1e9);            // 骨架域=全部已显形点（值调制全域一致）
                    // ★★ v3.2（2026-10-14）GLSL 回落也支持「中心优先」图案（radial 族）：
                    //   m14 的 gsplatCornerVS 注入里有 uWbFocus/uWbRadius——球内 dust×1.6 先转
                    //   写实、球外保持尘埃 ⇒ 与 random 族（全场均匀微尘）是**可辨异的两种图案**。
                    //   radius 随四层进度 6%→100% 扩张（与 m14 radial 同口径）。非 radial 时
                    //   推 1e9（全场算球内，等效原行为：L1 仍尘埃、L4 仍写实，零回归）。
                    var radialOn = running && STATE.mode === 2 && (STATE.radius || 0) > 0.001;
                    gm.setParameter('uWbFocus', (STATE.center && STATE.center.length === 3) ? STATE.center : _zero3);
                    gm.setParameter('uWbRadius', radialOn ? (STATE.radius * (0.06 + 0.94 * p)) : 1e9);
                    _lastGlsl.p = p; _lastGlsl.dust = dust; _lastGlsl.cmix = cmix;
                    _lastGlsl.tone = tone; _lastGlsl.running = running; _lastGlsl.mats = gmats.length;
                    if (!STATE._glslPushLogged) {
                        STATE._glslPushLogged = true;
                        console.log(TAG + ' ✅ GLSL 回落四层通道首帧推送（uRevealP='
                            + Number(p).toFixed(3) + ' dust=' + Number(dust).toFixed(3)
                            + ' colorMix=' + Number(cmix).toFixed(3) + (running ? '' : ' · 未起播=中性直通') + '）');
                    }
                } catch (e3g) { /* 单材质失败不中断 */ }
            }
        } catch (e3) { /* fail-soft */ }
    }

    // ── 每帧 uniform 推送（setHybridSortedRendering 与 updateLod 双入口共用）──
    var _dualSourceChecked = false;
    var _dualSourceT0 = 0;
    var DUAL_SOURCE_WAIT_MS = 15000;
    function pushUniforms(renderer) {
        // ★★ 双真源分叉探测器（#52，2026-11-02）——只报一次、不改任何行为（零回归）。
        //   背景：quad 路线的显形序真源是 m22 建的 `uWbOrder`（m14 三分支：索引纹理 /
        //   哈希 / 索引水位），而 octree 路线在 GATE_BODY 里自算 wbKey（位置键）。
        //   ⇒ **同名图案，一边按 splatId 索引、一边按世界位置** = 两个不同数学对象。
        //
        //   ★★ 2026-11-02 结构勘察结论（推翻了先前给 #52 定的第一步，别再按旧结论动手）：
        //   · LOD **没有"全局 splatId 空间"**：八叉树每级是独立文件，节点数据是该级文件内的
        //     区间 `placement.intervals = [lod.offset, lod.offset+lod.count-1]`
        //     （index.bundle-legacy.js:1865013）。同一块表面在不同级的文件里是**不同下标**。
        //     ⇒ "把 rank 纹理按全局 splatId 重建，再让 LOD 采样"**结构上不成立**。
        //   · quad 与 LOD 还是**两种图形 API**：showcase 的 quad/meta 路线强制 webgl=1
        //     （m14 注释 :445），走 GLSL；LOD 走 WebGPU/WGSL。本 mod 的 WGSL 里没有任何
        //     textureLoad ⇒ 纹理通路只在 WebGL 分支。
        //   · 但两边其实**都在算空间序**：m23 的策略本来就吃 positions 算 rank。所以统一的
        //     正确形态不是"共用一张纹理"，而是**逐族公式对齐**——同一个位置函数在两侧同式。
        //     已核对：ring 两侧逐字相同（m23:846 与 GATE_BODY mode 4 同 salt/soft/默认值）。
        //     已知残差：radial 在 LOD 侧是 pow(d/R, p) 面积加权 + p50 自适应幂（#51 的修复），
        //     quad 侧（m23）仍是线性 d/R ⇒ 这是**目前唯一确知的公式漂移**，也是下一步该做的。
        //   分叉必须开机即见：下列日志会进全局 Debug 时间线。
        //   ⚠ 为什么是"轮询到盖棺"而不是首帧一次性：纹理边流式边长（实测同一模型两次采样
        //     189,194 / 458,482），首帧读到的覆盖率是半成品，拿它下 #52 的结论会指错第一步。
        if (!_dualSourceChecked) {
            try {
                var otApi = (typeof window !== 'undefined') ? window.__wbOrderTex : null;
                var ot = (otApi && typeof otApi.state === 'function') ? otApi.state() : null;
                var src = STATE.count | 0;
                if (!_dualSourceT0 && src > 0) _dualSourceT0 = Date.now();
                var cover = (ot && ot.count > 0 && src > 0) ? ot.count / src : 0;
                var covered = ot && ot.ready && ot.samplerBound && cover >= 0.98;
                var waited = _dualSourceT0 > 0 && (Date.now() - _dualSourceT0) > DUAL_SOURCE_WAIT_MS;
                if (covered) {
                    _dualSourceChecked = true;
                    console.warn(TAG + ' ⚠ 双真源分叉：quad 侧 uWbOrder 已覆盖全量（count=' + ot.count
                        + '，按 splatId 索引），本路线仍在自算 wbKey（uWbOrderReady=0）'
                        + ' ⇒ 同名图案在两条路线上是两套数学。统一方案见任务 #52，'
                        + '不要再靠调常数追平（今天已验证：调不动，因为比的是两份 rank）。');
                } else if (waited) {
                    _dualSourceChecked = true;
                    console.log(TAG + ' ⓘ 双真源现状（' + DUAL_SOURCE_WAIT_MS + 'ms 盖棺）：uWbOrder 覆盖 '
                        + (cover * 100).toFixed(1) + '%（' + ((ot && ot.count) | 0) + ' / ' + src
                        + '，ready=' + (ot && ot.ready ? 'y' : 'n') + ' bound=' + (ot && ot.samplerBound ? 'y' : 'n')
                        + '）⇒ 这张纹理只在 WebGL(quad) 分支被读，本路线按位置算键；'
                        + '#52 的正确形态是**逐族公式对齐**（不是共用纹理：LOD 无全局 splatId 空间）。');
                }
            } catch (eDual) { /* 探测器本身绝不影响渲染 */ }
        }
        // ★ v3（2026-10-13）：WGSL 未注入（WebGL2 quad 回落）不再整体早退——
        //   改走 GLSL 四层通道（见 pushGlslFallback），两条路线互斥且各自完整。
        if (!STATE.patched) { pushGlslFallback(renderer); return; }
        try {
            var mat = renderer && renderer._material;
            if (mat) registerMaterial(mat);
            var mats = mat ? [mat] : _fxMats;
            if (!mats.length) return;
            var m4 = (renderer && computeInvVP(renderer)) || computeInvVPFromApp();
            // ★★ 2026-11-01 尘埃点径自适应（覆盖守恒）：
            //   尘埃期把每个 splat 封顶到固定屏幕尺寸是 quad 路线的标定（千万点铺轮廓）。
            //   LOD 显形中段只驻留粗层稀疏点（实测 live≪count），同尺寸下轮廓密度掉一个
            //   量级 ⇒ 用户看到的是"黑屏+几粒灰"，图案水位全程无观感。
            //   点少了就把点画大：N 个点盖住投影面积 A ⇒ 半径 r = √(C·A/(π·N))，
            //   C=1.25 轻度重叠避免空洞。L3/L4 交接后 wbDustAmt→0，本值不参与 ⇒ 终态画质不变。
            var dustCap = 0;
            try {
                var liveN = liveSplatsNow();
                STATE.liveSplats = liveN;
                var radW = STATE.radius || 0;
                var camNW = findCameraNode();
                var camW = camNW && camNW.camera && camNW.camera.camera;
                var devH = (renderer && renderer.device && renderer.device.height)
                    || (_fxApp && _fxApp.graphicsDevice && _fxApp.graphicsDevice.height) || 0;
                if (liveN > 0 && radW > 0.001 && camW && camW.projectionMatrix && devH > 0) {
                    var cpW = camNW.getPosition();
                    var ddx = cpW.x - STATE.center[0], ddy = cpW.y - STATE.center[1], ddz = cpW.z - STATE.center[2];
                    var distW = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
                    var cotHalf = Math.abs(camW.projectionMatrix.data[5]) || 1;      // = 1/tan(fovY/2)
                    var projR = radW * (devH * 0.5) * cotHalf / Math.max(distW, 0.001);
                    var revealed = Math.max(1, liveN * Math.max(0.05, clamp01(STATE.progress)));
                    var rPx = Math.sqrt(1.25) * projR / Math.sqrt(revealed);
                    dustCap = Math.min(0.05, Math.max(DUST_CAP_FLOOR, 2 * rPx / devH));
                }
            } catch (eCap) { dustCap = 0; }
            STATE.dustCap = dustCap;
            // ★ 2026-10-13 探针：统计 invVP 推送成功率（radial/block 图案依赖它）
            if (m4) STATE.invVPOk = (STATE.invVPOk || 0) + 1;
            else STATE.invVPNull = (STATE.invVPNull || 0) + 1;
            for (var i = 0; i < mats.length; i++) {
                var m = mats[i];
                // ★ 逐个材质容错：已销毁/异常材质自愈剔除，绝不让一个坏材质中断同帧其余推送
                try {
                    m.setParameter('wbFxOn', 1);
                    // ★★ 2026-11-24（核心需求「从相机中心点渲染扩散」的引擎流式缺口）：
                    //   本路线相位由 m15 骨架驱动（__wbPhase.revealK：L1 0.003/L2 0.018/L3 0.797/L4 1），
                    //   而本文件 TL 未起播。试验口 ?wblodrad=1：用 m15 水位映射 0.30→1，
                    //   配合 GLSL VS 门控（NDC 半径，见 injectGsplatVS_GLSL）从画面中心向外扩散。
                    var _wbGateK = ((TL.phase === 'L1' || TL.phase === 'L2' || TL.phase === 'L3')
                        && (TL.running || STATE.playing)) ? 1.0 : STATE.progress;
                    if (WB_LOD_RAD && typeof window !== 'undefined' && window.__wbPhase
                        && isFinite(window.__wbPhase.revealK)
                        // ★ 2026-11-25：只在 m15 四层**演出期**用它的水位映射；终态(off/L4)
                        //   一律回落 STATE.progress，否则用户钉 0.55 切图案时材质仍被写成 1
                        //   （实测：setProgress 后 100ms 实读 k 从 0.55 被改回 1，图案零差异）
                        && (window.__wbPhase.phase === 'L1' || window.__wbPhase.phase === 'L2' || window.__wbPhase.phase === 'L3')) {
                        _wbGateK = Math.min(1, WB_LOD_FLOOR + (1 - WB_LOD_FLOOR) * Math.min(1, clamp01(window.__wbPhase.revealK) / 0.5));
                    }
                    // LOD（WebGPU）自驱擦拭：屏幕径向键 + 前沿水位
                    var _selfW = (typeof window !== 'undefined') ? window.__wbLodSelfWipe : null;
                    if (_selfW && isFinite(_selfW.k)) { _wbGateK = _selfW.k; }
                    m.setParameter('wbRevealK', _wbGateK);
                    // ★★ 2026-10-14 防错：位置类模式(2~8) 依赖世界坐标（gsplatVS 直接取
                    //   center.modelCenterModified；hybrid 用 wbInvVP 反投影）。若相机矩阵取不到
                    //   （m4=null ⇒ wbInvVP 为 0 矩阵 ⇒ 反投影世界坐标全 0 ⇒ revealKey 集体错乱
                    //   ⇒ 整屏全隐/全显），就地退化成 hash 模式（不吃世界坐标，零回归）。
                    var effMode = (_selfW && isFinite(_selfW.k)) ? 9 : STATE.mode;
                    if (!m4 && effMode >= 2 && effMode !== 9) effMode = 0;
                    m.setParameter('wbFxMode', effMode);
                    // ★ v3.2 观察焦点（2026-10-15 真机截图实锤）：radial/ring/wave 的 reveal
                    //   中心若用模型包围盒中心，LOD 近景机位下该中心在视野外/身后 ⇒ radial 呈
                    //   「全黑只剩边缘一撮」的失败语义。改为「相机视线与模型包围球的交点」——
                    //   用户看向哪，图案从哪绽放（远眺整机时≈包围盒中心，语义平滑退化）。
                    //   取向：viewMatrix 第三行（data[2]/[6]/[10]，列主序）= 相机世界系 Z 基
                    //   （指向背后）⇒ forward = 取负。grid/block 不读 wbCenter，不受影响。
                    var focusArr = STATE.center || _zero3;
                    var focusR = (STATE.radius > 0.001) ? STATE.radius : 1;
                    try {
                        var cnFx = findCameraNode();
                        var ccFx = cnFx && cnFx.camera && cnFx.camera.camera;
                        if (cnFx && ccFx && ccFx.viewMatrix && STATE.center && STATE.radius > 0.001) {
                            var vdFx = ccFx.viewMatrix.data;
                            var ffx = -vdFx[2], ffy = -vdFx[6], ffz = -vdFx[10];
                            var ffl = Math.sqrt(ffx * ffx + ffy * ffy + ffz * ffz) || 1;
                            ffx /= ffl; ffy /= ffl; ffz /= ffl;
                            var px = cnFx.getPosition();
                            var tFocus = (STATE.center[0] - px.x) * ffx + (STATE.center[1] - px.y) * ffy + (STATE.center[2] - px.z) * ffz;
                            if (tFocus < STATE.radius * 0.15) tFocus = STATE.radius * 0.15;
                            if (tFocus > STATE.radius * 2) tFocus = STATE.radius * 2;
                            _focusArr[0] = px.x + ffx * tFocus;
                            _focusArr[1] = px.y + ffy * tFocus;
                            _focusArr[2] = px.z + ffz * tFocus;
                            focusArr = _focusArr;
                            // 观察尺度：相机到焦点距离 ×1.2（实测标定：1.0=气泡过小仅中心一撮、
                            // 1.6=盖满视场无梯度，1.2 时 k=0.55 的边界恰在视场中部，绽放可读），
                            // 钳制到 [0.12R, R]。近景看局部绽放、远眺自然退化为整机扩散。
                            focusR = Math.min(Math.max(tFocus * 1.2, STATE.radius * 0.12), STATE.radius);
                        }
                    } catch (eFocus) { focusArr = STATE.center || _zero3; }
                    m.setParameter('wbCenter', WB_USE_DENSE_CENTER ? (STATE.center || _zero3) : focusArr);
                    m.setParameter('wbFocusR', focusR);
                    m.setParameter('wbRadius', STATE.radius || 1);
                    // ★ #42 栅格族需要世界包围盒 + 旋钮（未推 ⇒ 全 0 ⇒ shader 走出厂默认）
                    m.setParameter('wbBoxMin', STATE.boxMin || _boxMinArr);
                    m.setParameter('wbBoxMax', STATE.boxMax || _boxMaxArr);
                    // ★ #42 视线平面基：viewMatrix 旋转部分的**行**（列主序存储 ⇒ 行是 [0,4,8]/[1,5,9]），
                    //   与本文件 forward 的取法同一条口径（forward = −[2,6,10]，见上方焦点块）。
                    try {
                        var cnH = findCameraNode();
                        var ccH = cnH && cnH.camera && cnH.camera.camera;
                        if (ccH && ccH.viewMatrix) {
                            var vh = ccH.viewMatrix.data;
                            _camRightArr[0] = vh[0]; _camRightArr[1] = vh[4]; _camRightArr[2] = vh[8];
                            _camUpArr[0] = vh[1]; _camUpArr[1] = vh[5]; _camUpArr[2] = vh[9];
                        }
                    } catch (eBasis) { /* 拿不到相机 ⇒ 留世界 XY 面默认，形状仍可读 */ }
                    m.setParameter('wbCamRight', _camRightArr);
                    m.setParameter('wbCamUp', _camUpArr);
                    // ★ 中心口径定版日志（#56）：只报一次，把"两条路线绕哪个点画图案"钉进时间线。
                    //   Δ 就是以前的错位量——相机正对模型中心时接近 0，偏看时可达数十米。
                    if (!STATE.centerLogged && STATE.center && focusArr !== STATE.center) {
                        STATE.centerLogged = true;
                        var _dc = Math.hypot(focusArr[0] - STATE.center[0], focusArr[1] - STATE.center[1], focusArr[2] - STATE.center[2]);
                        console.log(TAG + ' ⚙ 图案中心 = ' + (WB_USE_DENSE_CENTER ? '模型密集中心(对齐m23)' : '相机视线焦点(旧口径)')
                            + ' ｜ 焦点vs密集中心 Δ=' + _dc.toFixed(2)
                            + (WB_USE_DENSE_CENTER ? '' : '（?wbcenter=0 已关对齐）'));
                    }
                    STATE.centerMode = WB_USE_DENSE_CENTER ? 'dense' : 'viewfocus';
                    m.setParameter('wbKnob', knobVec4(STATE.mode));
                    var _ks = 0;
                    // ★ #56：无界键的稳健尺度**必须与中心同源**，否则又是"中心一个点、尺度另一个点"
                    //   的半拉子（#54 已经吃过这个亏：半径鲁棒、中心不鲁棒）。中心既然是模型密集中心
                    //   （wbCenter 同款），这里的分位也必须从模型中心量。p50/p95 的自适应幂指数
                    //   由同一批距离现算 ⇒ "key<k ≈ 放过 k 分位"的口径不受锚点迁移影响。
                    var _anchor = WB_USE_DENSE_CENTER ? (STATE.center || focusArr) : focusArr;
                    try { _ks = focusKeyScale(_anchor[0], _anchor[1], _anchor[2]); } catch (eKs) { _ks = 0; }
                    STATE.keyScale = _ks;
                    STATE.radP = _radP;
                    m.setParameter('wbKeyScale', _ks);
                    // radial 幂指数（focusKeyScale 内按节点距离分布实时算出）
                    m.setParameter('wbRadP', _radP);
                    m.setParameter('wbTint', WB_TINT);
                    m.setParameter('wbFxSeed', STATE.seed);
                    // ── 尺寸 / 色调通道 ──
                    // ★ v3.1 修色调空间：旧 COLOR_SRC 在 gamma 空间（gaussianColor）乘 wbTone，
                    //   CPU 侧预转 pow(0.4545)；新 COLOR_WORLD 在线性空间（clr）做 pow(rgb,1/tone)，
                    //   应直接收线性值——应用后经引擎 prepareOutputFromGamma 输出转换，明度过渡物理正确。
                    // ★★ 2026-11-19 安全阀（用户实锤「加载后满屏彩色硬颗粒 + 整体发灰」）：
                    //   跳过 replay() 的路径（showcase 首次揭幕）里 TL.tone/colorMix/skelScale
                    //   仍是 undefined ⇒ clamp01 得 0 ⇒ wbColorMix=0 全灰、wbTone=0、skelScale
                    //   参与 smoothstep 得 NaN ⇒ 尘埃硬颗粒全开。未起播时必须推中性满态。
                    var _runningU = !!(TL.running || STATE.playing);
                    // ★ 2026-11-24：引擎流式路线 TL 未起播，m15 才是相位真源 ⇒ 径向门控开启时
                    //   用 __wbPhase.skelScale 驱动 wbSkeleton（GLSL VS 用它缩 splat 做硬颗粒）。
                    var _skelM15 = (WB_LOD_RAD && typeof window !== 'undefined' && window.__wbPhase
                        && isFinite(window.__wbPhase.skelScale)) ? window.__wbPhase.skelScale : null;
                    var _skelU = (DBG_SKEL !== null) ? DBG_SKEL
                        : ((_skelM15 !== null) ? clamp01(_skelM15)
                            : ((_runningU && isFinite(TL.skelScale)) ? clamp01(TL.skelScale) : 1));
                    var _toneU = (_runningU && isFinite(TL.tone)) ? clamp01(TL.tone) : 1;
                    var _cmixU = (_runningU && isFinite(TL.colorMix)) ? clamp01(TL.colorMix) : 1;
                    // ★★ 2026-11-24 自驱擦拭期强制源画质（不受 TL 灰基/调色影响）
                    if (_selfW && isFinite(_selfW.k)) { _skelU = 1; _toneU = 1; _cmixU = 1; }
                    m.setParameter('wbSkeleton', _skelU);
                    m.setParameter('wbTone', _toneU);
                    m.setParameter('wbColorMix', _cmixU);
                    // ★ 2026-10-21 路径 A：尘埃期硬颗粒（圆盘 mask）。复用 DUST_WORLD 同款尘埃相位
                    //   skelScale<0.95 ⇒ wbDustHard=阈值（硬边）；≥0.95 ⇒ 0（写实无 disc）。
                    //   与 DUST_WORLD 的 wbDustAmt 同口径（1 - smoothstep(0.60,0.95,skelScale)）。
                    var wbDustAmt = 1.0 - wbSmooth(_skelU, 0.60, 0.95);
                    m.setParameter('wbDustHard', wbDustAmt > 0.001 ? WB_DUST_DISC2 : 0.0);
                    // ★ 尘埃封顶尺寸（0 ⇒ shader 走出厂字面量，零回归）
                    m.setParameter('wbDustCap', dustCap);
                    if (m4) m.setParameter('wbInvVP', m4.data);
                    // ★ v5.3 推送回读（排障「切图案不对应」）：记录本帧真正推到 GPU 材质的值，
                    //   并从材质 getParameter 读回比对——CPU 侧 STATE 对 ≠ GPU 侧材质持有对。
                    //   ★ v5.6：readback 取 .data[0]（getParameter 返回 Float32Array 类对象，
                    //     Number(对象)=NaN ⇒ JSON 序列化成 null 的假信号）；并采样 invVP 矩阵
                    //     对角元——零矩阵即「世界坐标全 0 ⇒ 图案 key 恒定」的实锤。
                    try {
                        var rbK = null, rbMode = null;
                        if (typeof m.getParameter === 'function') {
                            var rv = m.getParameter('wbRevealK');
                            if (rv && rv.data && rv.data.length) rbK = +Number(rv.data[0]).toFixed(3);
                            else if (typeof rv === 'number') rbK = +rv.toFixed(3);
                            var rm = m.getParameter('wbFxMode');
                            if (rm && rm.data && rm.data.length) rbMode = +Number(rm.data[0]).toFixed(1);
                            else if (typeof rm === 'number') rbMode = +rm.toFixed(1);
                        }
                        var invSample = m4 ? [m4.data[0], m4.data[5], m4.data[10], m4.data[15], m4.data[12], m4.data[13], m4.data[14]].map(function (x) { return +Number(x).toFixed(2); }) : null;
                        _lastPush = {
                            mode: effMode, modeKey: STATE.modeKey, k: +STATE.progress.toFixed(3),
                            seed: +Number(STATE.seed).toFixed(3), mats: mats.length, invVP: !!m4,
                            invSample: invSample,
                            readbackMode: rbMode, readbackK: rbK
                        };
                    } catch (e5) { /* ignore */ }
                } catch (e2) {
                    var idx = _fxMats.indexOf(m);
                    if (idx !== -1) _fxMats.splice(idx, 1);
                    STATE.renderers = _fxMats.length;
                }
            }
            pushGlslFallback(renderer);
            // 首个 hybrid 材质就绪 ⇒ 自动揭幕一次（对齐 quad 路线首载体验）
            if (!STATE.autoPlayed && STATE.renderers > 0) {
                STATE.autoPlayed = true;
                // ★ 有海报(嵌入 showcase) ⇒ 由 posterTakeover 在撤海报那一刻起播（无缝衔接）；
                //   独立打开(无海报)才在这里播自动揭幕。
                if (!posterPresent()) replay();
            }
        } catch (e) {
            if (!STATE.error) STATE.error = 'push-exception:' + (e && e.message);
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 3. 八叉树包围盒 / 总点数（radial / block / sequential 依赖）
    // ════════════════════════════════════════════════════════════════════════
    var _tmpV3 = null, _localV3 = null;
    function ensureVec3() {
        if (_tmpV3 || typeof Vec3 === 'undefined') return !!_tmpV3;
        try { _tmpV3 = new Vec3(); _localV3 = new Vec3(); } catch (e) { _tmpV3 = null; }
        return !!_tmpV3;
    }
    function ensureMat4() {
        if (_mat4a || typeof Mat4 === 'undefined') return !!_mat4a;
        try { _mat4a = new Mat4(); _mat4b = new Mat4(); _mat4vp = new Mat4(); } catch (e) { _mat4a = null; }
        return !!_mat4a;
    }

    /**
     * ★★ 归一化域与 m23 同契约（#52/#42，2026-11-02）：密集盒 = 逐轴 2%/98% 分位。
     *   规则逐条照抄 m23 的 denseBox/axisQuantilePair（center=(lo+hi)/2、radius=盒内点到
     *   center 的最远、分位用升序线性插值），**唯一差别是样本**：quad 侧喂逐 splat 坐标，
     *   LOD 侧整份数据不在内存（m19 路线说明），拿得到的是八叉树节点中心 ⇒ 用节点中心
     *   作空间分布代理。同一规则、同一语义，两条路线的同名图案才落在同一个域里。
     *   为什么这是"图案不协调"的真因而非又一个常数：中心取全量 AABB 中点时，
     *   一侧的 floater 离群点会把圆心/栅格平面从可见主体上推开——半径早就用 P85 规避了
     *   离群（2026-10-14 v4），但**中心和盒**没同步规避，等于"半径鲁棒、中心不鲁棒"。
     *   返回 null ⇒ 退化（节点太少/半径非正），调用方沿用旧口径，不做第二次猜测。
     *
     *   ⚠ 已知口径差（别把这条当"已完全等价 m23"）：m23 的分位样本是**逐 splat 坐标**，
     *     这里只能是**节点中心**，且未按各节点承载的点数加权 —— 稀疏区若被切成很多小节点，
     *     它在分位里的话语权会被放大。丽水实测域修正量 Δ中心=33.89 / Δ半径=-19.67（局部尺度）。
     *     ★★ 但 **Δ中心对 shader 无效**（2026-11-02 材质 uniform 实值实测，_probe_domainuniform57）：
     *     pushUniforms 里 `wbCenter` 推的是**相机焦点 focusArr**（m27:1491），不是 STATE.center
     *     ⇒ 密集域真正进画面的只有 `wbRadius`（49.91 vs 69.57）与 `wbBoxMin/Max`
     *     （boxMin.x −27.92 vs −98.53，离群节点确被拒掉）。也就是说"中心错位"这一半其实
     *     从来没有以 STATE.center 的形式参与渲染，改它只统一了 CPU 侧口径，没改 GPU 侧中心。
     *     这条是本轮自己推翻自己 commit 结论的部分，写在这里防止下一次再拿 Δ中心当观感收益。
     *     ⚠ **画面收益仍未量**（两条仪器教训，都比结论重要）：
     *       ① 水位必须读 __wbOctreeFx.state().progress（LOD 权威、与父页遥测 k= 同源）。
     *          读 m15 的 __wbPhase.revealK 会拿到 quad 字段初值 1，把有效的 hold 误判成
     *          "画面已满无从测量"——假阴性差点立成产品缺陷（#55 已据此作废）。
     *       ② ring 的同构建 A/B 一度给出 **md5 完全相同**的两张截图（radius 49.91 vs 69.57
     *          都区分不出来）⇒ 那不是"无影响"，是**没重绘**：setProgress 的强制出帧窗口
     *          ~4000ms < 观察窗 8000ms，相机静止时后半段不出帧（已由 seamlessSwitch 里
     *          补 wakeTick 修掉，修后同条件两张图 md5 不同）。
     *       修后重测：亮区 meanLuma / litFrac / 质心仍相同到小数 4 位，而 md5 不同
     *       ⇒ 残余像素差可由两次运行的 LOD 档位/尘埃抖动解释。**要判"域修正对 ring 有无
     *       可见收益，必须先量同域重复运行的噪声底"**，否则 0.0043 这种数既不能说有效也不能说没有。
     *     下一步：① 噪声底（同 domain 连跑两次取 Δ 分布）；② 分位改按节点承载点数加权；
     *     ③ 判据用亮像素质心偏移（logs/_probe_imgstat56.mjs 已能算，ORBIT=0 即静态条件）。
     */
    var DOMAIN_DENSE = !/[?&]wbdomain=0\b/.test(location.search);   // ?wbdomain=0 ⇒ 同构建 A/B 回旧 AABB 域
    /**
     * ★★ #56（2026-11-02）：图案**中心**对齐 m23 契约 —— 用模型密集中心，不是相机视线焦点。
     *
     * 之前的状态是"一名两义"：`wbCenter` 推的是相机视线上的焦点点（focusArr），
     * 而 m23 的 `computeViewFrame(pos, center)` 拿的是**模型密集盒中心**（pos.center），
     * 只从相机取旋转基（right/up/fwd）。于是同一张 heart 在两条路线上绕不同的点画：
     * quad 绕模型中心、LOD 绕视线焦点。相机正对模型中心时两者几乎重合（所以一直没人发现），
     * 一旦侧看/偏看，LOD 的图案就顺着视线滑走。
     *
     * 尺度不用改：`tFocus` 本来就是"把 STATE.center 投影到视线"得到的距离，
     * 再 ×1.2 并钳到 [0.12R, R]，语义与 m23 的 `ss × |center − camPos|` 同源。
     * 也就是说这次只有**中心**这半截错位，尺度那一半早就对齐了。
     * ?wbcenter=0 ⇒ 退回视线焦点口径，用于同构建 A/B。
     */
    // ★★ 2026-11-19 用户定稿：图案**以镜头中心**渲染（不是模型密集中心）。
    //   大场景下 dense 中心常在视野外/身后 ⇒ 镜头前方一片黑、误判「没加载」。
    //   默认 viewfocus = 相机视线与模型包围球的交点（看向哪就从哪画）；
    //   需要旧口径时用 ?wbcenter=dense。
    var WB_USE_DENSE_CENTER = /[?&]wbcenter=dense\b/.test(location.search);
    // ★ 2026-11-24：引擎流式路线（WebGL2）的 GLSL 门控试验口（相机中心径向显形）。
    //   ?wblodrad=<0..1> = 水位下限（默认关闭；0 = 关）。下限越高，L1 亮起的中心区越大。
    // ★ 2026-11-24 默认开启（用户核心需求「从相机中心点渲染扩散」）：下限 0.45；
    //   ?wblodrad=0 关闭；?wblodrad=0.6 加宽 L1（0.15~0.85 可调，1 兼容旧值=0.30）。
    var WB_LOD_FLOOR = (function () {
        var m = /[?&]wblodrad=([\d.]+)/.exec(location.search);
        if (!m) return 0.45;
        var v = parseFloat(m[1]);
        if (!isFinite(v) || v <= 0) return 0;
        return Math.max(0.15, Math.min(0.85, v === 1 ? 0.30 : v));
    })();
    var WB_LOD_RAD = WB_LOD_FLOOR > 0;
    // ★ 2026-11-25 用户实锤「L4 怎么变暗了」：LOD 路线下 m14 的 __wbWipeSource 未置位 ⇒
    //   m33 仍给 L3 套 `saturate(1.40) brightness(1.12)` 的舞台调色，L4 按规矩清空 ⇒
    //   同一段演出里 L3 比 L4 亮 1.5 倍、饱和 1.47 倍，终帧看起来「突然变暗」。
    //   LOD 的自驱擦拭同样是「源画质」⇒ 与 quad 同口径声明，m33/m34 全相位旁路。
    var _nodeLocal = null;    // 八叉树**局部空间**节点中心（密集盒的样本）
    function denseNodeBox(src, n) {
        if (!(n >= 8) || !src || src.length < n * 3) return null;
        var k, i, scratch = new Float32Array(n);
        var lo = [0, 0, 0], hi = [0, 0, 0];
        for (k = 0; k < 3; k += 1) {
            for (i = 0; i < n; i += 1) scratch[i] = src[i * 3 + k];
            scratch.sort();                                  // TypedArray.sort = 数值升序
            var pos0 = 0.02 * (n - 1), l0 = Math.floor(pos0), h0 = Math.min(n - 1, l0 + 1);
            var pos1 = 0.98 * (n - 1), l1 = Math.floor(pos1), h1 = Math.min(n - 1, l1 + 1);
            lo[k] = scratch[l0] + (scratch[h0] - scratch[l0]) * (pos0 - l0);
            hi[k] = scratch[l1] + (scratch[h1] - scratch[l1]) * (pos1 - l1);
        }
        var c = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5];
        var rmax = 0, inside = 0;
        for (i = 0; i < n; i += 1) {
            var x = src[i * 3], y = src[i * 3 + 1], z = src[i * 3 + 2];
            if (x < lo[0] || x > hi[0] || y < lo[1] || y > hi[1] || z < lo[2] || z > hi[2]) continue;
            inside += 1;
            var ddx = x - c[0], ddy = y - c[1], ddz = z - c[2];
            var d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
            if (d > rmax) rmax = d;
        }
        if (inside < 2 || !(rmax > 0.001)) return null;
        return { lo: lo, hi: hi, center: c, radius: rmax, inside: inside };
    }

    function captureOctreeBounds(inst) {
        try {
            var octree = inst && inst.octree;
            var bf = octree && octree.nodeBoundsMinMax;
            if (!bf || typeof bf.length !== 'number' || bf.length < 6) return;
            var minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
            for (var i = 0; i * 6 + 5 < bf.length; i++) {
                var b = i * 6;
                if (bf[b] < minx) minx = bf[b];     if (bf[b + 1] < miny) miny = bf[b + 1]; if (bf[b + 2] < minz) minz = bf[b + 2];
                if (bf[b + 3] > maxx) maxx = bf[b + 3]; if (bf[b + 4] > maxy) maxy = bf[b + 4]; if (bf[b + 5] > maxz) maxz = bf[b + 5];
            }
            if (!isFinite(minx)) return;
            var lcx = (minx + maxx) * 0.5, lcy = (miny + maxy) * 0.5, lcz = (minz + maxz) * 0.5;
            var dx = maxx - minx, dy = maxy - miny, dz = maxz - minz;
            // ★★ v4（2026-10-14）鲁棒半径：nodeBoundsMinMax 聚合被 floater 离群节点撑爆
            //   （探针实锤石头绿植园 radius=1416m，可见主场景仅几十米 ⇒ radial/block 的
            //   key=距离/半径 全体≈0 ⇒ 水位 0.5 时全量显示 ⇒ 图案视觉坍缩成 random，
            //   用户实测「图案还是很不对应」——与 LOD 黑屏同源的「bound 撑爆」病）。
            //   修法：取节点中心到聚合中心距离的 **85 分位**作主场景半径 ×1.15——
            //   floater 节点（距离>P85）自然落 key≈1 区（最后显形），不污染主场景节奏。
            var _ds = [];
            var _nlN = 0;
            for (var _i2 = 0; _i2 * 6 + 5 < bf.length; _i2++) _nlN++;
            if (!_nodeLocal || _nodeLocal.length < _nlN * 3) _nodeLocal = new Float32Array(_nlN * 3);
            for (var _i3 = 0; _i3 * 6 + 5 < bf.length; _i3++) {
                var _b2 = _i3 * 6;
                var _cx2 = (bf[_b2] + bf[_b2 + 3]) * 0.5, _cy2 = (bf[_b2 + 1] + bf[_b2 + 4]) * 0.5, _cz2 = (bf[_b2 + 2] + bf[_b2 + 5]) * 0.5;
                _nodeLocal[_i3 * 3] = _cx2; _nodeLocal[_i3 * 3 + 1] = _cy2; _nodeLocal[_i3 * 3 + 2] = _cz2;
                var _ddx = _cx2 - lcx, _ddy = _cy2 - lcy, _ddz = _cz2 - lcz;
                _ds.push(Math.sqrt(_ddx * _ddx + _ddy * _ddy + _ddz * _ddz));
            }
            _ds.sort(function (a, b) { return a - b; });
            var _p85 = _ds.length ? _ds[Math.min(_ds.length - 1, Math.floor(_ds.length * 0.85))] : 0;
            var localRadius = Math.max(_p85 * 1.15, 0.001);
            // ★ 归一化域：默认走与 m23 同规则的密集盒（中心+盒+半径一起换，不留"半径鲁棒、
            //   中心不鲁棒"的半拉子）；节点太少 ⇒ denseNodeBox 返回 null ⇒ 原样沿用上面的
            //   AABB 中心 + P85 半径（旧口径），不做第二次猜测。?wbdomain=0 可整块关掉做同构建 A/B。
            var domMin = [minx, miny, minz], domMax = [maxx, maxy, maxz];
            var _abCx = lcx, _abCy = lcy, _abCz = lcz, _abR = localRadius;
            if (DOMAIN_DENSE) {
                var _db = denseNodeBox(_nodeLocal, _nlN);
                if (_db) {
                    lcx = _db.center[0]; lcy = _db.center[1]; lcz = _db.center[2];
                    localRadius = _db.radius;
                    domMin = _db.lo; domMax = _db.hi;
                }
            }

            // ★ 坐标空间对齐：nodeBoundsMinMax 是八叉树**局部(模型)空间**，而 shader 里
            //   `wbInvVP * proj` 反投影出的是**世界坐标** ⇒ 必须变换到世界空间。
            var wc = _centerArr;
            var _wt = null;
            try {
                var wt = inst.placement && inst.placement.node && inst.placement.node.getWorldTransform();
                _wt = wt || null;
                if (wt) {
                    if (ensureVec3()) {
                        _localV3.set(lcx, lcy, lcz);
                        var p = wt.transformPoint(_localV3, _tmpV3);
                        wc[0] = p.x; wc[1] = p.y; wc[2] = p.z;
                        var s = wt.getScale();
                        var sc = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3;
                        STATE.radius = localRadius * (sc > 0 ? sc : 1);
                    } else { wc[0] = lcx; wc[1] = lcy; wc[2] = lcz; STATE.radius = localRadius; }
                } else { wc[0] = lcx; wc[1] = lcy; wc[2] = lcz; STATE.radius = localRadius; }
            } catch (e) {
                wc[0] = lcx; wc[1] = lcy; wc[2] = lcz; STATE.radius = localRadius;
            }
            STATE.center = wc;
            // ★ #42 栅格族（block/ring/disc/wedge）需要世界系包围盒：局部盒 8 角点过同一
            //   世界变换取 AABB。取不到变换 ⇒ 退回局部盒（与 center 同口径，不会更差）。
            //   ★ 2026-11-02：盒源从"全量 AABB"换成 domMin/domMax（与 center/radius 同域）。
            //     m23 的契约写得很死：center/radius/bbox 三件套必须**同源**，否则形状类 SDF
            //     的归一化基准自相矛盾（bbox 全量而 center 密集 ⇒ 同一个点算出两个 r）。
            try {
                STATE.boxMin = _boxMinArr; STATE.boxMax = _boxMaxArr;
                if (ensureVec3()) {
                    var bmnx = Infinity, bmny = Infinity, bmnz = Infinity, bmxx = -Infinity, bmxy = -Infinity, bmxz = -Infinity;
                    for (var _ci = 0; _ci < 8; _ci++) {
                        _localV3.set((_ci & 1) ? domMax[0] : domMin[0], (_ci & 2) ? domMax[1] : domMin[1], (_ci & 4) ? domMax[2] : domMin[2]);
                        var _cp = _wt ? _wt.transformPoint(_localV3, _tmpV3) : _localV3;
                        if (_cp.x < bmnx) bmnx = _cp.x; if (_cp.y < bmny) bmny = _cp.y; if (_cp.z < bmnz) bmnz = _cp.z;
                        if (_cp.x > bmxx) bmxx = _cp.x; if (_cp.y > bmxy) bmxy = _cp.y; if (_cp.z > bmxz) bmxz = _cp.z;
                    }
                    _boxMinArr[0] = bmnx; _boxMinArr[1] = bmny; _boxMinArr[2] = bmnz;
                    _boxMaxArr[0] = bmxx; _boxMaxArr[1] = bmxy; _boxMaxArr[2] = bmxz;
                } else {
                    _boxMinArr[0] = domMin[0]; _boxMinArr[1] = domMin[1]; _boxMinArr[2] = domMin[2];
                    _boxMaxArr[0] = domMax[0]; _boxMaxArr[1] = domMax[1]; _boxMaxArr[2] = domMax[2];
                }
            } catch (eBox) { /* 包围盒失败 ⇒ 栅格族在 shader 内落 hash 早退分支，不致命 */ }
            // ★ #42 逐节点世界中心：无界键（radial 这类距离场）的稳健尺度要从真实分布取分位，
            //   不能再用"视距×1.2"猜。存模块级变量而非 STATE —— STATE 会被 state() 整体 JSON 化。
            try {
                _nodeCount = Math.floor(bf.length / 6);
                if (!_nodeC || _nodeC.length < _nodeCount * 3) {
                    _nodeC = new Float32Array(_nodeCount * 3);
                    _nodeD = new Float32Array(_nodeCount);
                }
                if (ensureVec3()) {
                    for (var _ni = 0; _ni < _nodeCount; _ni++) {
                        var _nb = _ni * 6;
                        _localV3.set((bf[_nb] + bf[_nb + 3]) * 0.5,
                            (bf[_nb + 1] + bf[_nb + 4]) * 0.5,
                            (bf[_nb + 2] + bf[_nb + 5]) * 0.5);
                        var _np = _wt ? _wt.transformPoint(_localV3, _tmpV3) : _localV3;
                        _nodeC[_ni * 3] = _np.x; _nodeC[_ni * 3 + 1] = _np.y; _nodeC[_ni * 3 + 2] = _np.z;
                    }
                } else {
                    for (var _nj = 0; _nj < _nodeCount; _nj++) {
                        var _nc = _nj * 6;
                        _nodeC[_nj * 3] = (bf[_nc] + bf[_nc + 3]) * 0.5;
                        _nodeC[_nj * 3 + 1] = (bf[_nc + 1] + bf[_nc + 4]) * 0.5;
                        _nodeC[_nj * 3 + 2] = (bf[_nc + 2] + bf[_nc + 5]) * 0.5;
                    }
                }
            } catch (eNode) { _nodeCount = 0; }
            // ★ 归一化域定版日志：把"这次用的哪个域、和旧口径差多少"钉进全局 Debug 时间线。
            //   中心偏移 (wc - AABB中心) 就是 ring/disc/wedge 的错位量——以前只能靠肉眼
            //   比较两条路线的图案猜到这里，现在开机即见，且 ?wbdomain=0 可同构建 A/B。
            STATE.domainDense = DOMAIN_DENSE && (lcx !== _abCx || lcy !== _abCy || lcz !== _abCz);
            console.log(TAG + ' ✅ octree 包围盒已捕获(世界空间) center=('
                + wc[0].toFixed(2) + ',' + wc[1].toFixed(2) + ',' + wc[2].toFixed(2)
                + ') radius=' + STATE.radius.toFixed(2)
                + ' 域=' + (STATE.domainDense ? '密集盒(与m23同契约,节点中心2%/98%)' : 'AABB(旧口径)')
                + ' Δ中心=' + Math.hypot(lcx - _abCx, lcy - _abCy, lcz - _abCz).toFixed(2)
                + ' Δ半径=' + (localRadius - _abR).toFixed(2) + '(均局部尺度)');
        } catch (e) { /* 包围盒失败只影响 radial/block 精度，不致命 */ }
    }

    // ★ #42 旋钮槽位约定（全栅格族统一）：x=第一计数 y=第二计数 z=块内柔化 w=主序/起始角。
    //   名字对齐 m23 的 pnum 键；面板未传参数 ⇒ 槽位 0 ⇒ shader 用 m23 出厂默认，
    //   于是"面板还没接线"与"接线了"两种情况下形状都正确，不会退化成随机。
    var KNOB_SLOTS = {
        3: ['bc', null, 'bs', 'br'],        // block
        4: ['wr', 'ws', 'wf', null],        // ring
        7: ['wd', null, 'wf', null],        // disc
        8: ['ww', 'wl', 'wf', 'wr0']        // wedge
    };
    var _knobArr = new Float32Array(4);    function knobVec4(mode) {
        _knobArr[0] = _knobArr[1] = _knobArr[2] = _knobArr[3] = 0;
        var slots = KNOB_SLOTS[mode];
        var pr = STATE.knobs;
        if (!slots || !pr) return _knobArr;
        for (var s = 0; s < 4; s++) {
            var name = slots[s];
            if (!name) continue;
            var v = pr[name];
            if (typeof v !== 'number' || !isFinite(v)) continue;
            // br 是 0/1 两态且 0 合法 ⇒ 另编码（1=行主序 2=列主序），不能与"未设置=0"撞车
            if (name === 'br') { _knobArr[s] = v >= 0.5 ? 1 : 2; continue; }
            if (v > 0) _knobArr[s] = v;
        }
        return _knobArr;
    }

    /**
     * ★ #42 无界键的稳健尺度：焦点到各八叉树节点中心距离的 p95。
     *   为什么用分位而不是最大/平均：floater 离群节点会把最大值撑到几百米（正是当年
     *   radial「全黑只剩一撮」的病灶），平均值又会被主体质量拉偏。p95 既盖住几乎全部
     *   主体、又不被尾巴绑架 ⇒ 点亮比例重新≈水位。
     *   节点数量级 ~10²，每帧一次排序开销可忽略；焦点随相机变 ⇒ 尺度实时跟随。
     *
     * ★★ 2026-11-02 顺带算出**幂指数 p**（写进 _radP → uniform wbRadP），把 radial 的键从
     *   固定幂换成"按点数分位"：实测固定 p=1 与 p=2 的揭幕曲线都只涨 ~2pp（k=0.15→0.85
     *   分别 8.89→10.81、21.85→24.09）⇒ 键在低水位就饱和，"放过比例"根本不跟水位走。
     *   解法：让曲线穿过实测中位数 ⇒ p = ln(0.5)/ln(d50/d95)，于是"键<k"≈"放过 k 分位的点"。
     */
    var _radP = 1;
    // ★ 同构建 A/B 闸门：`?wbradp=2` 强制幂指数（只用于取证，缺省不传=按实测分布自动反解）。
    //   为什么必须有：上一轮我拿 8.89% 与 27.58% 比较，得出"分位键让前段过满"——那是**两个变量
    //   一起变**（尘埃下限同时从 0.0045 抬到 0.0135），结论不成立。留一个单变量闸门，
    //   同一构建、同一机位、一次只改指数，才配说"是它造成的"。
    var RAD_P_OVERRIDE = (function () {
        try {
            var m = /[#&?]wbradp=([0-9]*\.?[0-9]+)/.exec((typeof location !== 'undefined' && location.search) || '');
            var v = m ? parseFloat(m[1]) : 0;
            return (v >= 0.2 && v <= 8) ? v : 0;
        } catch (e) { return 0; }
    })();
    function focusKeyScale(fx, fy, fz) {
        if (!_nodeC || !_nodeCount || !_nodeD) return 0;
        var m = 0;
        for (var i = 0; i < _nodeCount; i++) {
            var dx = _nodeC[i * 3] - fx, dy = _nodeC[i * 3 + 1] - fy, dz = _nodeC[i * 3 + 2] - fz;
            _nodeD[m++] = Math.sqrt(dx * dx + dy * dy + dz * dz);
        }
        if (m < 4) return 0;
        var view = _nodeD.subarray(0, m);
        view.sort();                       // TypedArray.sort 默认数值序（Array.sort 不是！）
        var p95 = view[Math.min(m - 1, Math.floor(m * 0.95))];
        // 幂指数：让 (d/d95)^p 在 d=d50 处正好等于 0.5 ⇒ 键≈"点到 d95 内的分位排名"
        var d50 = view[Math.min(m - 1, Math.floor(m * 0.50))];
        var ratio = (p95 > 0.001 && d50 > 0.001 && d50 < p95) ? (d50 / p95) : 0;
        _radP = ratio > 0 ? Math.min(6, Math.max(0.6, Math.log(0.5) / Math.log(ratio))) : 1;
        if (RAD_P_OVERRIDE) _radP = RAD_P_OVERRIDE;   // 取证用：同构建单变量对照
        return (p95 > 0.001) ? p95 : 0;
    }

    /**
     * 本帧**分配口径**的 splat 数：`nodeInfos[i].currentLod` → `octree.nodes[i].lods[li].count`
     * 求和（实测 137/137 节点命中，丽水终值 3,622,594）。
     * ★ 口径修正（实证）：纯 currentLod 求和是 LOD 选择后的**应有量**，实测拿它当分母时
     *   k=0.7 覆盖仅 2.9%，而用早期粗层的 181k 反而 14.4% ⇒ 它高估真实驻留量一个量级
     *   （瓦片还在解码）。故再叠一道"文件真已到位"闸门（fileResources 值非 null 才算完成，
     *   与早揭闩锁的 doneN 同一判据）。更精确的 GPU 侧真值在 GSplatWorldState
     *   .totalActiveSplats（vendor-engine 58117），实例 1~2 跳内够不到，留作后续。
     *
     * ★★ 2026-11-01 (#43) 两条被证据推翻的旧口径，留字防再踩：
     *   ① `nodeInfos[i].inst.activeSplats` —— `inst` 是 **GSplatOctreeInstance 自引用**，
     *      该字段恒 undefined（对象图走查实锤 sumInstActive=0），它不是"每节点一个缓冲"。
     *   ② 在 updateLod 钩子里算并缓存 —— LOD 一旦收敛，updateLod 就不再每帧调，
     *      缓存值**冻结在早期粗层的 181,130**（全量的 1/20），尘埃点径自适应因此间歇失效。
     *      ⇒ 本函数改由 pushUniforms 每帧直读实例，不做缓存。
     */
    function liveSplatsNow() {
        var inst = _octreeInst;
        var infos = inst && inst.nodeInfos;
        var nodes = inst && inst.octree && inst.octree.nodes;
        if (!infos || !infos.length || !nodes) return 0;
        // ★ 只算"文件真已到位"的节点：fileResources 是入队即占位的 Map，值非 null 才是完成
        //   （同一判据在早揭闩锁里用过，见 doneN 注释）。拿不到 Map ⇒ 退回分配口径，不恶化。
        var frs = inst.octree && inst.octree.fileResources;
        var canCheck = !!(frs && typeof frs.get === 'function' && frs.size > 0);
        var n = 0;
        for (var i = 0; i < infos.length; i++) {
            var info = infos[i];
            if (!info) continue;
            var lods = nodes[i] && nodes[i].lods;
            var li = info.currentLod;
            if (!lods || typeof li !== 'number' || !lods[li] || !(lods[li].count > 0)) continue;
            if (canCheck) {
                var lod = lods[li];
                var ok = (lod.fileIndex !== undefined && frs.get(lod.fileIndex)) || (lod.file && frs.get(lod.file));
                if (!ok) continue;
            }
            n += lods[li].count;
        }
        return n | 0;
    }

    
    function captureCount(inst) {        try {
            var res = inst && inst.placement && inst.placement.resource;
            var n = res && res.numSplats;
            // ★ LOD 流式路线兜底：hybrid 实例的 placement.resource 无 numSplats ⇒ count 恒 0
            //   ⇒ active 判据（count>0）恒 false ⇒ octree 图案 handler 永不激活，点击全被吞
            //   （用户实测"很多图案点击没有渲染效果"根因）。m12 流式出口（totalActiveSplats）
            //   是可靠真值（流式推进时持续增长）。
            if (!n) n = (window.__wbLiveSplats | 0) || 0;
            if (n > STATE.count) STATE.count = n;
        } catch (e) { /* 拿不到只影响 sequential 归一化 */ }
    }

    function computeInvVP(renderer) {
        if (!ensureMat4()) return null;
        try {
            var cam = renderer.cameraNode && renderer.cameraNode.camera && renderer.cameraNode.camera.camera;
            if (!cam || !cam.viewMatrix || !cam.projectionMatrix) return null;
            _mat4b.copy(cam.viewMatrix);
            _mat4a.copy(cam.projectionMatrix);
            _mat4vp.mul2(_mat4a, _mat4b);      // VP = P × V
            _mat4vp.invert();
            return _mat4vp;
        } catch (e) { return null; }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 4. App 实例捕获（按需渲染会冻结图案切换重播）
    // ════════════════════════════════════════════════════════════════════════
    var _fxApp = null;
    function hookFxApp() {
        try {
            if (typeof App !== 'undefined' && App && App.prototype && typeof App.prototype.start === 'function'
                && !App.prototype.__wbOctreeFxAppHooked) {
                var origStart = App.prototype.start;
                App.prototype.start = function () {
                    try {
                        _fxApp = this;
                        hookDirectorMaterial(this);
                    } catch (e) { /* 捕获失败不影响启动 */ }
                    return origStart.apply(this, arguments);
                };
                App.prototype.__wbOctreeFxAppHooked = true;
            }
        } catch (e) { /* 引擎结构变化 ⇒ 无帧强制 */ }
    }
    hookFxApp();

    // ════════════════════════════════════════════════════════════════════════
    // 5. 四层时间轴（★ 与 m15-wb-skeleton.driver 同式）
    // ════════════════════════════════════════════════════════════════════════
    var TL = {
        running: false,
        t0: 0,
        released: false,
        lastCount: 0,
        lastCountAt: 0,
        lastFrameAt: 0,
        stalls: 0,
        stalledMs: 0
    };

    /** 数据是否沉降：count 连续 SETTLE_MS 无增长 */
    function dataSettled(ts, c) {
        if (c !== TL.lastCount) { TL.lastCount = c; TL.lastCountAt = ts; }
        return (ts - TL.lastCountAt) >= SETTLE_MS;
    }

    /** 卡顿补偿：把异常阻塞的时间还给时间轴（m15 compensateStall 同口径） */
    function compensateStall(ts) {
        if (!TL.lastFrameAt) { TL.lastFrameAt = ts; return; }
        var gap = ts - TL.lastFrameAt;
        TL.lastFrameAt = ts;
        if (gap > STALL_GAP_MS) {
            var refund = gap - STALL_KEEP_MS;
            if (TL.t0) TL.t0 += refund;
            TL.stalls += 1;
            TL.stalledMs += Math.round(refund);
        }
    }

    /**
     * ★★ #20/#44/#46「L4 凭什么算写实」的定量结论与修复（2026-11-02 遥测时序第一次给出）。
     *   现象：LOD 路线进 L4 后画面仍比非 LOD 路线糊，图案观赏性上不去。
     *   证据（同页同镜头同水位 k=1，只改 scene.gsplat.splatBudget 一个变量）：
     *     · 预算 4,000,000（引擎默认，见 m10 applyPerfSettings：desktop high=4M）
     *         ⇒ 驻留 live=3,961,979 = 源点数 14,490,378 的 **27%**；
     *           268 个节点的选中层直方图 {L0:9, L1:53, L2:39, L3:167} ⇒ 62% 停在**最粗档**
     *     · 预算 8M ⇒ live=7,929,384（55%），{L0:69, L1:62, L2:7, L3:130}
     *     · 预算 15M ⇒ live=14,490,378（100%），{L0:268} 全最细
     *   ⇒ 把点数钉住的不是着色器、不是归一化、不是"点不够"，而是**引擎的泼溅预算闸门**：
     *     预算驱动的 balancer 在超预算时强制节点退回粗层（vendor-engine.js evaluateOptimalLods
     *     的 budgetScale / _budgetBalancer.balance）。所以「L4＝满量原色原尺寸」在 LOD 路线上
     *     只是**系数**到位，几何细节从来没到位。
     *   帧率代价（★ 2026-11-02 真实操控复测**推翻**了本注释早先"三档都 60fps"的读数——那是
     *   静置按需渲染下的 vsync 假象；45s 拖拽/滚轮/换图案期间引擎自报 fps 随驻留点数崩）：
     *       drawn 724,519 → 60/52fps ｜ 3,808,661 → 29 ｜ 6,354,587 → 17
     *       drawn 8,573,260 → 12 ｜ 14,376,899 → 9/8/10
     *   ⇒ 规则补一条硬约束：**台阶只在相机停稳后抬**（IDLE_MS 内无位姿变化才动手）。
     *     动起来时保持引擎出厂预算 = 用户操作手感（#19「移动掉帧根治」不回退），
     *     停下来看时给满细节 = L4「写实接管」名副其实。这不是降级：终态画质只延后到
     *     静止那一刻，而拖拽中的糊与掉帧都是看得见的损失。
     *   另有一次性成本：细层现场流式到位会造成主线程尖刺（实测 0.76s/1.66s/2.59s 对应
     *     4M/8M/15M 档），按水位上台阶把它摊开，且只在停稳时发生。
     *   修复规则：**预算跟着显形水位走**（点亮多少就驻留多少），而不是一次拉满，也不只在 L4 抬：
     *     只抬 L4 等于让 L1–L3 整个前段继续在 27% 细节上表演（就是"中段偏黑"的另一半成因）；
     *     而一次拉满会把 2.6s 尖刺堆在终态那一刻 ⇒ 按水位上台阶、带 20% 迟滞，一次揭幕只迈 3~4 步。
     *     终态（p≥1）不受迟滞限制，必须迈最后一级 —— 否则 0.88→1.00 只差 13% 会被迟滞吃掉，
     *     L4 停在 88% 细节（上一轮实测正是 bud=12,776,730 ≠ n=14,490,378，自查发现后修）。
     *   边界：出厂值只当**下限**（永不压到引擎给的值以下）；封顶 L4_BUDGET_CAP；
     *     移动端与非桌面 shell 一律让位（m10/m26 自己的分级预算不在本项范围）。
     */
    // ★ 2026-11-04：抬升上限改由显卡分级决定（m10 的 window.__wbGpuTier）——
    //   核显 4M（≈引擎出厂值，等于"不抬到爆"）、独显 16M（原行为）、未知 8M。
    //   依据：本仓复测 4M→29fps / 6.35M→17fps / 14.4M→8~12fps，核显上把预算抬到 16M
    //   只会让"停稳看"变成 PPT；抬升仍保留（独显照旧能拿到 L4 满细节）。
    // ⚠️ 时序坑（自审发现）：m27 在 m10 **之前**执行，而 m10 的 window.__wbGpuTier 要等
    //   模型起来（renderer init）才挂上。若在这里就求值，永远拿不到 → 兜底 8M，
    //   独显会平白丢掉 16M 的 L4 余量（回归）。⇒ 改为**使用时惰性解析**，解析一次即缓存。
    var L4_BUDGET_CAP_FALLBACK = 8000000;
    // 诊断/调参口：?wblodcap=8 / 10（单位百万）覆盖显卡分级上限；默认 0=按分级
    var LOD_CAP_OVERRIDE_M = (function () {
        var v = Number(numParam('wblodcap', 0));
        return (isFinite(v) && v > 0) ? v : 0;
    })();
    var _l4CapResolved = 0;
    function l4BudgetCap() {
        if (LOD_CAP_OVERRIDE_M > 0) return Math.round(LOD_CAP_OVERRIDE_M * 1000000);
        if (_l4CapResolved > 0) return _l4CapResolved;
        var t = (typeof window !== 'undefined') ? window.__wbGpuTier : null;
        if (t && Number.isFinite(t.capM) && t.capM > 0) {
            _l4CapResolved = Math.round(t.capM * 1000000);
            return _l4CapResolved;
        }
        return L4_BUDGET_CAP_FALLBACK;
    }
    var BUDGET_HYSTERESIS = 0.2;   // 需求比现值高出 20% 才动 ⇒ 整个揭幕只迈几步，避免每帧抖动
    var CAM_IDLE_MS = 700;         // 相机连续 700ms 无位姿变化才算"停下来看"
    var CAM_IDLE_EPS = 0.02;       // 世界系位移阈值（小于它视作没动）
    var _camLast = null, _camIdleAt = 0;
    var _camMoveSince = 0;         // 连续拖动起点（>600ms 才回落预算，避免微调就降档）
    var _budgetYielded = false;    // 移动端/引擎自管 ⇒ 彻底不再插手
    var _budgetLog = false;
    var _budgetDemoteLog = false;
    // 观感 A/B 用闸门：?wbladbud=0 ⇒ 完全按引擎出厂预算跑（修前语义）。同一构建内做双臂
    // 对照，绝不拿"改前那一次"和"改后那一次"的绝对值比（跨小时漂移能把结论抹平）。
    var BUDGET_LADDER_OFF = /[?&]wbladbud=0\b/.test((typeof location !== 'undefined' && location.search) || '');
    // 诊断：?wbm27=0 关闭 m27 着色器注入（引擎原生 LOD，用于隔离渲染层雾感）
    var M27_OFF = /[?&]wbm27=0\b/.test((typeof location !== 'undefined' && location.search) || '');
    function armRevealBudget() {
        if (_budgetYielded || BUDGET_LADDER_OFF) return;
        try {
            var mg = window.__wbMobileGuard;
            if (mg && mg.reason && mg.reason !== 'desktop') { _budgetYielded = true; return; }
            var gaf = (typeof window.getApplication === 'function') ? window.getApplication : null;
            var app = gaf ? gaf() : null;
            var g = app && app.scene && app.scene.gsplat;
            if (!g || typeof g.splatBudget !== 'number') { _budgetYielded = true; return; }
            var src = STATE.count | 0;
            if (src <= 0) return;                       // 点数还没拿到 ⇒ 下帧再看（不算失败）
            // 等引擎先把它的出厂预算写上再动手：m10 的 applyPerfSettings 要到 ready 才写 4M，
            // 而本函数逐帧都在跑。抢在它前面抬会有两个后果（A/B 实测抓到的）：
            //   · 出厂值读成 0 ⇒ 下限失效，k 小的时候 want=k·n 反而**低于** 4M；
            //   · 于是揭幕中段驻留比修前更稀（?wbladbud=0 对照臂：k=0.6 时 3,961,979 vs 台阶臂 2,113,189）
            // ⇒ 这一步让台阶**只抬不降**：下限永远 ≥ 引擎自己的预算。
            var cur = g.splatBudget | 0;
            if (cur <= 0) return;
            var factory = STATE.engineBudget | 0;
            if (!factory) { factory = cur; STATE.engineBudget = factory; }
            // ★★ 只在**相机停稳**后抬台阶（45s 真实操控复测量出来的硬约束：拖拽期间
            //   drawn 14.4M ⇒ 引擎自报 8~12fps，而 0.72M ⇒ 52~60fps）。
            //   动起来保持引擎出厂预算 = 手感不糊不卡（#19「移动掉帧根治」不回退）；
            //   停下来 700ms 再给满细节 = L4「写实接管」名副其实。
            //   已抬上去的不回收（降回去会引发重新流式与二次尖刺，且拖拽中降档才是真降级）。
            var cnCam = findCameraNode();
            var pCam = (cnCam && typeof cnCam.getPosition === 'function') ? cnCam.getPosition() : null;
            if (pCam) {
                var moved = !_camLast
                    || Math.abs(pCam.x - _camLast[0]) + Math.abs(pCam.y - _camLast[1]) + Math.abs(pCam.z - _camLast[2]) > CAM_IDLE_EPS;
                if (moved) {
                    _camLast = [pCam.x, pCam.y, pCam.z];
                    _camIdleAt = 0;
                    STATE.camMoving = 1;
                    if (!_camMoveSince) _camMoveSince = performance.now();
                    // ★ 2026-11-22：高预算只在「看」时保留。持续拖动 >600ms ⇒ 回落到出厂预算，
                    //   保住操作手感；停稳 700ms 后再按水位抬回去（细层文件已缓存，重抬无二次下载尖刺）。
                    if (performance.now() - _camMoveSince > 600 && cur > factory * 1.05) {
                        g.splatBudget = factory;
                        STATE.revealBudget = factory;
                        if (!_budgetDemoteLog) {
                            _budgetDemoteLog = true;
                            console.log(TAG + ' ⇩ 持续拖动：预算 ' + cur + ' → 出厂 ' + factory + '（停稳后自动再抬）');
                        }
                    }
                    return;
                }
                _camMoveSince = 0;
                if (!_camIdleAt) _camIdleAt = performance.now();
                STATE.camMoving = 0;
                if (performance.now() - _camIdleAt < CAM_IDLE_MS) return;
            }
            var want = Math.min(Math.max(Math.round(clamp01(TL.p) * src), factory), l4BudgetCap());
            // 终态必满量：迟滞只适用于途中。否则最后一级台阶（0.88→1.00 只差 13%）会被迟滞
            // 吃掉，L4 就停在 88% 细节 —— 上一轮实测正是这样（bud=12,776,730 ≠ n=14,490,378）。
            var needStep = (TL.p >= 1) ? (want > cur) : (want > cur * (1 + BUDGET_HYSTERESIS));
            if (!needStep) return;
            g.splatBudget = want;
            STATE.revealBudget = want;
            if (!_budgetLog) {
                _budgetLog = true;
                console.log(TAG + ' ⇧ 显形预算随水位上台阶 ' + cur + ' → ' + want +
                    '（点亮多少就驻留多少' + (factory ? '；引擎出厂 ' + factory + '＝源点数 ' +
                        Math.round(factory / src * 100) + '%' : '') + '）');
            }
        } catch (e) { /* 预算闸门失败不拖累渲染 */ }
    }

    /**
     * 由**整体显形水位** k（0~1）反解出四层相位与三个观感系数。
     *   k ≤ SKEL_RATIO ⇒ L1（微尘：收细 + 灰暖染色，tone=1）
     *   k < 1         ⇒ L2（填充：随水位变密 + tone 0.4→1）
     *   k ≥ 1         ⇒ L4（终态：满量、原色、原尺寸）
     */
    function wbSyncPhaseClass(ph) {
        try {
            var b = document.body;
            if (!b || !b.classList) return;
            b.classList.toggle('wb-l1', ph === 'L1');
            b.classList.toggle('wb-l2', ph === 'L2');
            b.classList.toggle('wb-l3', ph === 'L3');
            b.classList.toggle('wb-l4', ph === 'L4');
        } catch (e) { /* ignore */ }
    }

    function setPhaseFromProgress(k) {
        var p = clamp01(k);
        TL.p = p;
        armRevealBudget();
        if (p >= 1) {
            TL.phase = 'L4'; TL.toneP = 1;
            TL.tone = _sty('L4', 'tone', 1);
            TL.skelScale = _sty('L4', 'skelScale', 0.93);
            TL.colorMix = _sty('L4', 'colorMix', 1);
            wbSyncPhaseClass('L4');
            return;
        }
        // ★★ 2026-11-21 修「LOD 永远没有 L1」：advance() 的 L1 平台把水位钳在
        //   holdK = revealEase(1)*SKEL_RATIO = 0.35，恰好等于 SKEL_RATIO；旧判定用
        //   `p < SKEL_RATIO` ⇒ 0.35 落入 L2 ⇒ 手动重播时 L1 被整段跳过（实测 auto() 首帧即 L2）。
        //   边界改为 `<=`：只有 p==边界（平台）算 L1，真正的填充从 0.35+ 起。
        if (p <= SKEL_RATIO) {
            TL.phase = 'L1'; TL.toneP = 0;
            TL.tone = _sty('L1', 'tone', 1);
            wbSyncPhaseClass('L1');
            TL.skelScale = 1.0; TL.colorMix = _sty('L1', 'colorMix', DUST_COLOR_TINT);
            return;
        }
        var f = clamp01((p - SKEL_RATIO) / (1 - SKEL_RATIO));
        TL.phase = f >= L3_START_P ? 'L3' : 'L2';
        wbSyncPhaseClass(TL.phase);
        if (TL.phase === 'L3' && !TL._l3At) TL._l3At = performance.now();
        var tMin = _sty('L2', 'tone', toneMinVal());
        TL.toneP = Math.pow(f, TONE_GAMMA);
        TL.tone = tMin + (1 - tMin) * TL.toneP;
        if (TL.phase === 'L3') TL.tone = Math.max(TL.tone, 0.90);
        // ★ 尘埃→写实交接时刻重排（2026-10-19 #颗粒膜，见 SKEL_HANDOVER_P 注释）：
        //   填充前 85% 钉纯尘埃、末段 15% 快速交接，与 m15 同口径。
        var skp = f < SKEL_HANDOVER_P ? 0 : (f - SKEL_HANDOVER_P) / (1 - SKEL_HANDOVER_P);
        TL.skelScale = 1.0;   // ★ 2026-11-21：L1~L3 不缩点（全量模型 + 分级调色）
        // ★★ 2026-11-19 四段语义：L2 只微增底色（0.35→0.45），L3 才真正上色（0.45→1）
        var cm0 = _sty('L2', 'colorMix', DUST_COLOR_TINT);
        var cm1 = _sty('L3', 'colorMix', L3_COLOR_TINT);
        TL.colorMix = f < L3_START_P
            ? cm0 + (cm1 - cm0) * (f / L3_START_P)
            : cm1 + (1 - cm1) * ((f - L3_START_P) / (1 - L3_START_P));
    }

    /** 每帧推进（rAF 时间戳驱动） */
    function advance(ts) {
        if (!TL.running) return;
        try {
            if (!TL.t0) { TL.t0 = ts; TL.lastFrameAt = ts; }
            compensateStall(ts);
            var c = STATE.count || 0;
            var l1 = l1MsFor(c);
            var span = spanMsFor(c);
            var el = (ts - TL.t0) * _speed;
            // ★★ 2026-10-20（审查 P1）：时长真源**先于各分支回写**，与 m15「标定即写 state」
            //   同口径。旧实现只在 L2 末尾赋值 ⇒ hold 期 / L1 期的 state().l1Ms/spanMs 恒 0，
            //   取证时无法区分「档位没生效」与「还没演到 L2」——本轮 8s 口径排查就被它误导过。
            STATE.l1Ms = Math.round(l1);
            STATE.spanMs = Math.round(span);
            STATE.elapsed = Math.round(el);

            if (!TL.released) {
                // ── L1 微尘平台：钳在 revealK=0.35，直到「最短观赏时长已满足」
                //    且（数据已沉降 或 触到 hold 上限）⇒ 才放行 L2
                if (el < l1WatchMs() || (!dataSettled(ts, c) && el < l1HoldMaxMs())) {
                    var holdK = revealEase(1) * SKEL_RATIO;   // = 0.35
                    setPhaseFromProgress(holdK);
                    STATE.progress = holdK;
                    STATE.playing = true;
                    return;
                }
                TL.released = true;
                TL.t0 = ts - (l1 / (_speed > 0 ? _speed : 1));   // 相位对准 L2 起点
                el = l1;
            }

            if (el < l1) {
                var k1 = revealEase(clamp01(el / (l1 || 1))) * SKEL_RATIO;
                setPhaseFromProgress(k1);
                STATE.progress = k1;
                STATE.playing = true;
                return;
            }

            var ef = el - l1;
            var pf = clamp01(ef / (span || 1));
            var k2 = SKEL_RATIO + (1 - SKEL_RATIO) * revealEase(pf);
            setPhaseFromProgress(k2);
            STATE.progress = k2;
            // ★ 2026-11-19：水位已满但 L3 未待够 ⇒ 停在 L3 尾（全彩 + 仍颗粒），再进 L4
            if (pf >= 1 && TL._l3At && (performance.now() - TL._l3At) < L3_MIN_MS) {
                TL.p = 1;
                TL.phase = 'L3';
                TL.toneP = 1;
                TL.tone = _sty('L4', 'tone', 1);
                TL.colorMix = _sty('L4', 'colorMix', 1);
                TL.skelScale = 1.0;
                STATE.progress = 1;
                STATE.playing = true;
                return;
            }
            if (pf >= 1) {
                TL.running = false;
                STATE.playing = false;
                _tail = 6;              // 补几帧，保证 progress=1 的终态帧真的上屏
            } else {
                STATE.playing = true;
            }
            // ★ 时长字段已在 advance 开头统一回写（见该处注释），此处不再重复
        } catch (e) {
            if (!STATE.error) STATE.error = 'advance-exception:' + (e && e.message);
        }
    }

    // ── rAF 驱动（静止态主动释放 ⇒ 零常驻开销）──────────────────────────────
    var _tail = 0;          // 播完后补渲染帧数
    var _rafId = 0;         // rAF 句柄（0 = 已释放/静止）
    var _forceUntil = 0;    // 强制出帧截止时刻（验收脚本手动钉水位时用）

    // ★★ 2026-11-01（#41 修「LOD 模型重开后图案恒为 random」）：
    //   面板挂载即恢复上次选择 → 门面 setStrategy。但那一刻 updateLod 还没抓到
    //   count>0 ⇒ isActive=false ⇒ 派发给 legacy(quad 通道)，本路线的 modeKey 停在出厂值，
    //   用户每次打开 LOD 模型看到的都是同一套随机点（quad 模型不受影响，故只在此认领）。
    //   门面已记下「调用方要的图案 + 当时去向」，本路线**首次激活**时认领一次。
    var _strategyAdopted = false;
    function adoptStrategy() {
        if (_strategyAdopted) return;
        if (!API.active) return;      // 等本路线就绪再认领（getter 只读 4 个标志，每帧可忽略）
        _strategyAdopted = true;
        var p = window.__wbPattern;
        if (!p || typeof p.last !== 'function') return;
        var want = null;
        try { want = p.last(); } catch (e) { return; }
        if (!want || !want.key || want.route === 'octree') return;
        if (KEY2MODE[want.key] === undefined || want.key === STATE.modeKey) return;
        console.log(TAG + ' ↺ 认领派发时本路线未激活的图案: ' + want.key
            + '（当时去向=' + want.route + '）');
        // payload.params 一起认领：否则"重开模型"这条路径上面板旋钮全丢，LOD 只拿出厂默认
        try { API.apply(want.key, want.params ? { params: want.params } : null); } catch (e2) { /* fail-soft */ }
    }

    function tick(ts) {
        try { adoptStrategy(); } catch (e6) { /* ignore */ }
        try { advance(ts); } catch (e) { /* ignore */ }
        // ★ 2026-11-21 修「L4 预算停在出厂 2M」：入口满态（TL.running=false）时 setPhaseFromProgress 只调一次
        //   armRevealBudget，而抬档要求「相机停稳 700ms」——那一刻往往还在镜头交接 ⇒ 永远抬不上去，
        //   8M 源只渲染 1.5~2M（远景糊成团）。这里在 rAF tick 里持续尝试（函数自带节流与迟滞）。
        try { armRevealBudget(); } catch (eB) { /* ignore */ }
        // ★ 2026-10-13：追加「流式进行中」⇒ 引擎仍在加载瓦片时**持续要帧**，
        //   否则 m10 的按需渲染会让 updateLod 停摆（uniform 停推 ⇒ 图案切换不上屏）。
        var need = TL.running || _tail > 0 || Date.now() < _forceUntil
                   || (!STATE.coarseReady) || (STATE.pendingNow > 0);
        if (need && _fxApp) {
            _fxApp.renderNextFrame = true;
            if (_tail > 0) _tail -= 1;
        }
        // ★★ v3.1 关键修复：时间轴推进 **必须同步**把新水位写进材质。
        //   原实现只在 GSplatOctreeInstance.updateLod 里推——WebGL2 quad 回落路线 updateLod
        //   并不是每帧都调（或压根不调）⇒ GLSL 值永远停在首帧的「中性直通值」，
        //   四层调制**从未真正上屏**（实测：L1 时刻 _lastGlsl 仍 p=1/dust=1 ⇒ 与 wb=0 画面
        //   像素无差异）。这里按同帧补推（renderer=null ⇒ 走 _fxMats 全量），两路线都受益。
        if (need || TL.running) {
            try { pushUniforms(_lastRenderer); } catch (e4) { /* fail-soft */ }
        }
        // ★ POINTS 微尘层（LOD 路线同口径驱动，2026-10-19 #颗粒膜）：
        //   m31 只提供「已显形的点长什么样」，本路线只给水位于相位（progress / skelScale）。
        //   ★ MODE=0（默认）时 m31 的 sync 立即返回 ⇒ 零开销、零回归；启用后与 quad 同语义。
        try {
            var _pts = (typeof window !== 'undefined') ? window.__wbPoints : null;
            if (_pts && typeof _pts.sync === 'function') {
                _pts.sync({
                    count: STATE.count,
                    progress: TL.p,
                    skelScale: TL.skelScale
                });
            }
        } catch (e5) { /* fail-soft */ }
        if (need) _rafId = requestAnimationFrame(tick);
        else _rafId = 0;
    }
    function wakeTick(ms) {
        if (typeof requestAnimationFrame !== 'function') return;
        _forceUntil = Math.max(_forceUntil, Date.now() + (ms === undefined ? 1500 : ms));
        if (!_rafId) _rafId = requestAnimationFrame(tick);
    }

    function replay() {
        setPatternBg(false);   // ★ v5.1：手动重播离开观察窗 ⇒ 恢复原背景
        _inPatternHold = false; // ★ 2026-10-16：重播离开观察窗 ⇒ 清闩锁（防下次切换误钉预览水位）
        // ★ 2026-10-20：重播会从 0 起跑，进行中的补满 tween 必须立刻作废
        //   （否则它每帧把水位写回 0.93→1，把重播的 L1 覆盖掉 = 四层"演不起来"）。
        _patternGen += 1;
        _patternComplete = false;   // ★ 2026-10-20：重播从 0 起跑 ⇒ 补满链一并作废
        if (_patternHoldTimer) { clearTimeout(_patternHoldTimer); _patternHoldTimer = 0; }
        TL.running = true;
        TL.t0 = 0;
        TL.released = false;
        TL.lastCount = 0;
        TL.lastCountAt = 0;
        TL.lastFrameAt = 0;
        TL._l3At = 0;
        STATE.progress = 0;
        STATE.playing = true;
        STATE.phase = 'L1';
        STATE.released = false;
        // ★ 2026-10-20（审查 P2）：重播清掉上一轮的时长观测值，避免 state() 短暂吐出旧值
        STATE.elapsed = 0; STATE.l1Ms = 0; STATE.spanMs = 0;
        wakeTick(4000);     // 静止后唤醒 + 强制出帧窗口（软渲染下也要把切换画上去）
    }

    // ════════════════════════════════════════════════════════════════════════
    // 6. 海报接管：octree 路线把"撤海报"推迟到粗层真正就绪之后（无缝衔接）
    //    ★ 2026-10-13 重构为【事件驱动】：revealNow() 由粗层闩锁点（引擎 updateLod 钩子内，
    //      天然运行在引擎帧间隙）直接调用；setInterval 只作看门狗。
    //    【为什么必须改】真机取证（REALGPU 探针，石头绿植园 430 节点）：主线程被瓦片
    //      解码持续占满时，150ms interval 被饿到 95s 才拿到第一个执行片 ⇒ 内层海报
    //      多盖 80s 黑窗（父页海报 19.9s 已撤，用户看到的就是纯黑）。定时器在
    //      "主线程长任务饥饿"下不可信，事件回调随引擎 update 走才可靠。
    // ════════════════════════════════════════════════════════════════════════
    var _posterRevealed = false;
    var _takeoverT0 = Date.now();
    // ════════════════════════════════════════════════════════════════════════
    // ★★ 2026-11-19 揭幕像素闸门（用户实锤：拍照保存后重进，海报撤掉即黑屏一段）
    //   【病灶】旧闸门是「真完成 1 个瓦片 + 300ms」。1284 节点的 LOD 模型里，1 片瓦片
    //     可能不在视野内/小到看不见。真机探针（园博园文莱花园 390MB）实测：
    //     揭幕时刻画布 luma=0.1，此后 5s 仍是 0.1，16s 才 0.4，27s 才 95
    //     （同期 liveSplats 已 18~67 万但仍全黑）⇒ 撤海报=揭开纯黑画布。
    //   【判据】「无缝衔接」的字面语义 = 撤封面那一刻画面上已有可见像素。
    //     帧末读回画布中心 64×64，统计非黑像素占比；<1% ⇒ 暂缓，每 300ms 重试。
    //     · WebGL：gl.readPixels（同帧有效）
    //     · WebGPU：copyTextureToBuffer + mapAsync（异步，getCurrentTexture 只在帧末有效，
    //       实测本仓浏览器走的就是 WebGPU，bgra8unorm 读回与截图亮度同步）
    //   【边界】读回不可测（异常/尺寸不足）⇒ 10s 后放行；60s 硬上限必揭；
    //     采样只在帧末发起（once('frameend')），节流 250ms，不影响正常帧率。
    // ════════════════════════════════════════════════════════════════════════
    var _litAt = 0, _litLast = null, _litSampling = false, _litErrLogged = false, _litOkLogged = false;
    function _litOkLog() {
        if (_litOkLogged) return;
        _litOkLogged = true;
        console.log(TAG + ' 📷 画布采样可用 lit=' + (_litLast === null ? 'n/a' : _litLast.toFixed(3)));
    }
    function _litFail(where, e) {
        _litSampling = false;
        if (!_litErrLogged) {
            _litErrLogged = true;
            console.warn(TAG + ' ⚠ 画布读回失败（' + where + '）⇒ 揭幕闸门退化为时间兜底:', String(e).slice(0, 160));
        }
    }
    function sampleLitNow() {
        try {
            var gd = _fxApp && _fxApp.graphicsDevice;
            if (!gd) return;
            var w = gd.width | 0, h = gd.height | 0;
            if (w < 320 || h < 200) return;
            // ★★ 2026-11-19「镜头中心辐射」口径（用户实锤）：
            //   只采**视口正中**的 256×160（约 17%×19%），刻意不采四边/四角——
            //   周边偶尔出现的点不代表用户正看着的画面，用它判「已有内容」会提前揭幕，
            //   用户看到的仍是中心一片黑。判据必须来自镜头正对的方向。
            //   宽 256 ⇒ bytesPerRow=1024（256 的倍数，满足 WebGPU 对齐）。
            var bw = 256, bh = 160;
            var sx = Math.max(0, (w >> 1) - 128);
            var sy = Math.max(0, (h >> 1) - 80);
            var gl = gd.gl;
            if (gl && typeof gl.readPixels === 'function') {
                var buf = new Uint8Array(bw * bh * 4);
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.readPixels(sx, sy, bw, bh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
                var lit = 0;
                for (var i = 0; i < buf.length; i += 4) {
                    if (buf[i] + buf[i + 1] + buf[i + 2] > 24) lit++;
                }
                _litLast = lit / (bw * bh);
                _litOkLog();
                _litSampling = false;
                return;
            }
            var dev = gd.wgpu, ctx = gd.gpuContext;
            if (!dev || !ctx) return;
            var tex = ctx.getCurrentTexture();
            if (!tex || !tex.width) return;
            var tw = Math.min(bw, tex.width | 0), th = Math.min(bh, tex.height | 0);
            var tx = Math.max(0, (tex.width >> 1) - 128);
            var ty = Math.max(0, (tex.height >> 1) - 80);
            var bpr = 1024;
            var rbuf = dev.createBuffer({ size: bpr * th, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
            var enc = dev.createCommandEncoder();
            enc.copyTextureToBuffer(
                { texture: tex, origin: { x: tx, y: ty } },
                { buffer: rbuf, bytesPerRow: bpr },
                { width: tw, height: th, depthOrArrayLayers: 1 });
            dev.queue.submit([enc.finish()]);
            rbuf.mapAsync(GPUMapMode.READ).then(function () {
                var data = new Uint8Array(rbuf.getMappedRange());
                var lit = 0;
                for (var k = 0; k < tw * th; k++) {
                    var o = k * 4;
                    if (data[o] + data[o + 1] + data[o + 2] > 24) lit++;
                }
                _litLast = lit / (tw * th);
                _litOkLog();
                try { rbuf.unmap(); rbuf.destroy(); } catch (e0) { /* ignore */ }
                _litSampling = false;
            }).catch(function (e) { _litFail('mapAsync', e); });
        } catch (e) { _litFail('sample', e); }
    }
    function scheduleLitSample() {
        if (_litSampling) return;
        if (Date.now() - _litAt < 250) return;
        _litAt = Date.now();
        _litSampling = true;
        // ★ 必须用 rAF 而不是 app.once('frameend')：实测 frameend 时 swapchain 纹理已呈现，
        //   getCurrentTexture 拿到的是新纹理 ⇒ 恒读回 0（黑）；rAF（排在引擎渲染之后）
        //   读回的 litRatio 与截图亮度严格同步（0 → 0.168 → 0.25）。
        try {
            requestAnimationFrame(sampleLitNow);
            setTimeout(function () { _litSampling = false; }, 1200);   // rAF 不触发（后台/停摆）时解锁
        } catch (e) { _litSampling = false; }
    }
    var _revealHolds = 0, _revealHoldLogAt = 0;
    function revealNow(reason) {
        if (_posterRevealed) return;
        scheduleLitSample();
        var _elapsed = Date.now() - _takeoverT0;
        var _lit = _litLast;
        // 不可测（尚未采到/读回失败）⇒ 25s 后才放行（与引擎 20s 兜底同量级），
        // 避免 WebGL/WebGPU 兼容差异卡死，又不至于在真黑屏时过早掀海报。
        // ★★ 2026-11-21 用户裁决（覆盖 11-20 的细节闸门）：海报与模型必须**无缝**——
        //   **只要有模型像素（lit≥1%）就让位**，不再等「细化到 80 万点/8~12s」；
        //   旧闸门会让海报盖住已经渲染出来的画面（用户口径：有模型就该体现）。
        //   `?wbrevealmin=<点数>` 保留为排障用「最少上屏点数」逃生口（默认 0 = 不等）。
        var _minDrawn = numParam('wbrevealmin', 0);
        var _drawnOk = (_minDrawn > 0)
            ? ((STATE.liveSplats | 0) >= _minDrawn || _elapsed > 60000)
            : true;
        var _ok = (_lit === null) ? (_elapsed > 25000) : ((_lit >= 0.01 && _drawnOk) || _elapsed > 60000);
        if (!_ok) {
            _revealHolds++;
            if (Date.now() - _revealHoldLogAt > 3000) {
                _revealHoldLogAt = Date.now();
                console.log(TAG + ' ⏳ 揭幕暂缓：画布中心仍无可见像素（lit='
                    + (_lit === null ? 'n/a' : _lit.toFixed(3)) + '，第 ' + _revealHolds
                    + ' 次，reason=' + reason + '）');
            }
            if (!STATE._revealRetry) {
                STATE._revealRetry = setTimeout(function () {
                    STATE._revealRetry = 0;
                    revealNow(reason);
                }, 300);
            }
            return;
        }
        if (_lit !== null && _lit < 0.01) {
            console.warn(TAG + ' ⚠ 揭幕闸门 60s 仍等不到画面 ⇒ 强制放行（reason=' + reason + '）');
        }
        _posterRevealed = true;
        // ★ 2026-11-19：像素闸门通过后才置 coarseReady / 淡出父页海报。
        //   父页 startOctreeReadyPoll 读 coarseReady 会直接 revealPoster —— 提前置位 = 绕过闸门。
        STATE.coarseReady = true;
        // ★★ fast-reveal：直写父页海报（合成器即时）+ postMessage 让父页 setState 接管
        //   （防 React re-render 冲掉直加的内联样式；class 由 React posterFading 受控）。
        try {
            var _pd = window.parent.document;
            var _pel = _pd.querySelector('.sg-modal-poster');
            if (_pel && _pel.style.opacity !== '0') {
                _pel.style.opacity = '0';
                _pel.style.pointerEvents = 'none';
                try { _pel.classList.add('sg-modal-poster--fading'); } catch (_ec) { /* ignore */ }
                console.log(TAG + ' ⚡ fast-reveal：内联淡出父页海报（画布已有可见像素，合成器即时）+ 通知 setState 接管');
            }
            window.parent.postMessage('wb:fast-reveal', '*');
        } catch (_fre) { /* ignore */ }
        try {
            var el = document.getElementById('poster');
            if (el) el.style.display = 'none';
            document.documentElement.style.setProperty('--canvas-opacity', '1');
        } catch (e0) { /* ignore */ }
        // ★★ 2026-11-19「无缝衔接」真因修复（用户实锤：拍照保存后重进，撤海报即黑一段）：
        //   replay() 会把 STATE.progress 归零 ⇒ 四层从 L1 微尘重建。探针实测：撤海报那一拍
        //   画布 lit=0.22（已有完整内容），replay 后立刻掉到 0，并持续 6~8s 才渐渐回亮
        //   ——「海报下接着黑」的不是加载慢，是演出自己把画面清空了。
        //   showcase 消费者是"看模型"，不需要"从尘到实"的演出 ⇒ 首次揭幕保持满态直出
        //   （STATE.progress 初值=1）。图案面板切换/手动重播仍走 replay()（m27 其它入口）。
        var _hasPosterNow = _hasPoster;
        try { _hasPosterNow = _hasPosterNow || (window.parent !== window && !!window.parent.document.querySelector('.sg-modal-poster')); } catch (_eP) { /* 跨域忽略 */ }
        if (!(_hasPosterNow && _isLodContent)) {
            try { replay(); } catch (e0) { /* ignore */ }
        }
        else {
            // ★★ 2026-11-20 用户裁决（撤掉 2026-11-19 的「L2 起跑生长」）：实锤该分支就是
            //   「黑屏 + 萎缩一团」——8M 点园区模型 L2 径向闸门只放过视线焦点附近一小球
            //   （截图里就是一小团彩色尘），且揭幕后 13s 内 meanLuma≈0.7 = 纯黑。
            //   ⇒ 首次揭幕直接给 L4 中性满态（与引擎原生点云同观感），海报撤掉即完整模型；
            //   生长演出保留给手动 replay()（图案面板）。?wbentry=1 恢复旧行为。
            var _entryFull = true;
            try {
                var _forced = /[?&]wbentry=1/.test(location.search);
                try { _forced = _forced || (window.parent !== window && /[?&]wbentry=1/.test(window.parent.location.search)); } catch (_ep) { /* 跨域忽略 */ }
                _entryFull = !_forced;
            } catch (_ee) { /* ignore */ }
            if (_entryFull) {
                setPhaseFromProgress(1);
                STATE.progress = 1;
                TL.running = false;
                STATE.playing = false;
                STATE.released = true;
                wakeTick(4000);
            } else {
                // ★★ 2026-11-21 修复：`?wbentry=1` 的入场演出**必须从 L1 起播**。
                //   旧实现把时间轴对齐到 L2 起点（progress=0.36），结果 LOD 路线的入场演出
                //   序列是 L2>L3>L4 —— 第一层「石墨素描」整段缺失，与 quad 路线不一致
                //   （实测 _probe-entry-show：雅鹿 L1>L2>L3>L4，北站只有 L2>L3>L4）。
                //   直接复用 replay()（与 ▶ 手动重播同一条初始化），保证两条路线同口径。
                replay();
            }
        }
        // ★★ v3：揭幕瞬间压制瓦片解码并发 1.2s —— 同源 iframe 与父页**同一线程**，
        //   解码长任务会饿死父页的揭幕消息回调（'wb:octree-ready' 已入队但处理不了
        //   ⇒ 海报多挂数秒，headless 实测 5.1s→8.4s）。先让父页把海报撤了，再恢复并发细化。
        try {
            var _ld = _loaderRef;
            if (_ld && typeof _ld.maxConcurrentLoads === 'number') {
                var _origC = _ld.maxConcurrentLoads;
                _ld.maxConcurrentLoads = 1;
                // ★★ v3.2 父页应答闭环：同源 iframe 与父页同线程，解码长任务会饿死父页的
                //   揭幕回调（'wb:octree-ready' 已入队却处理不了 ⇒ 海报多挂数秒）。
                //   压制并发直到父页回 'wb:poster-lifted'（海报淡出完毕）⇒ 精确恢复，不盲等。
                //   6s 兜底防父页不应答时永久慢速。
                var _restored = false;
                var _restore = function () {
                    if (_restored) return;
                    _restored = true;
                    try { _ld.maxConcurrentLoads = Math.max(_origC, 4); } catch (e2c) { /* ignore */ }
                    try { window.removeEventListener('message', _onMsg); } catch (e3c) { /* ignore */ }
                };
                var _onMsg = function (ev) {
                    try { if (ev && ev.data === 'wb:poster-lifted') _restore(); } catch (e) { /* ignore */ }
                };
                window.addEventListener('message', _onMsg);
                setTimeout(_restore, 6000);
            }
        } catch (e1c) { /* fail-soft */ }
        try { if (window.parent && window.parent !== window) window.parent.postMessage('wb:octree-ready', '*'); } catch (e) { /* ignore */ }
        console.log(TAG + ' ✅ 海报→LOD 无缝交接（' + reason
            + ' renderer=' + STATE.renderers
            + ' 粗层=' + (STATE.coarseReady ? 'ok' : '兜底放行')
            + ' 等待=' + ((Date.now() - _takeoverT0) / 1000).toFixed(1) + 's）→ 四层起播');
    }
    // ★ 2026-10-18 无缝衔接修复（用户实锤「海报退出有黑屏空隙」）：
    //   闩锁只代表「瓦片已解析」，上屏还要经本帧渲染管线（updateLod 运行在渲染前）。
    //   统一推迟到 frameend（本帧渲染即含新瓦片）再执行揭幕动作；coarseReady 置位
    //   也一并推迟——父页同源直查轮询读它，提前置位=轮询提前揭=黑屏空隙。
    //   600ms 安全网：on-demand 渲染停摆（autoRender=false 后无新帧）也照样揭。
    function revealOnNextFrame(fn) {
        if (STATE._revealPending) return;
        STATE._revealPending = true;
        var run = function () {
            if (!STATE._revealPending) return;
            STATE._revealPending = false;
            try { fn(); } catch (e) { /* fail-soft */ }
        };
        try {
            _fxApp.once('frameend', run);
            setTimeout(run, 600);
        } catch (e) { run(); }
    }
    (function posterTakeover() {
        if (!posterPresent() || !_isLodContent) return;
        var iv = setInterval(function () {
            try {
                var el = document.getElementById('poster');
                if (!el) { clearInterval(iv); return; }
                var _fxDeadlineBase = STATE._streamStartAt || _takeoverT0;
                var _fxDeadlineMs = 20000;
                var pastDeadline = Date.now() - _fxDeadlineBase > _fxDeadlineMs;
                // ★ 看门狗硬顶：无论如何 45s 内必须揭（事件驱动万一失手的最后保险）
                var hardCap = Date.now() - _takeoverT0 > 45000;
                if (pastDeadline || hardCap) revealNow(pastDeadline ? '兜底放行' : '看门狗硬顶');
                if (_posterRevealed) clearInterval(iv);
            } catch (e) { clearInterval(iv); revealNow('interval-exception'); }
        }, 150);
    })();

    // ── 流式诊断（每 2s 轮询，coarseReady 后停；排障「LOD 揭幕为何走兜底」）──
    //   doneN=真完成瓦片数 / expect=全树粗节点数 / sawQ=是否见入队 / streamT=入队起毫秒数 /
    //   pending=在途瓦片数。早揭闩锁条件：!coarseReady && sawQ && renderers>0 && doneN>=1 && late。
    // ★★ 2026-10-20 修「非 LOD 模型上刷屏 30s」：
    //   · 病灶（真机日志）：非 LOD 模型上这段每 2s 一行、连打 15 次，且 `_streamStartAt=0` 时
    //     `Date.now() - 0` 打印成 1792482282820 这种垃圾值，既刷屏又让人误判「LOD 坏了」。
    //   · ⚠️ 踩过的坑：先想用 `window.__wbLodRoute.isLod` 判定 —— **该全局从未被任何模块赋值**
    //     （grep 全库 0 处赋值），用它会把 LOD 模型的诊断也一起关掉（实测叁月陶艺 0 行）。
    //   · 改用不依赖外部开关的**空闲自停**：连续 2 次「无入队 + 无 renderer + count=0」
    //     ⇒ 判定本模型不走 octree，打一行说明后停（噪音 15 行 → 1 行）；LOD 模型一旦
    //     sawQ/renderers 出现即照常诊断。
    var _diagIdleSince = 0;
    var _diagIv = setInterval(function () {
        try {
            var _idle = (!STATE._sawQueue && STATE.renderers === 0 && STATE.count === 0);
            if (!_idle) {
                _diagIdleSince = 0;
                console.log(TAG + ' [诊断] patched=' + STATE.patched + ' renderers=' + STATE.renderers
                    + ' count=' + STATE.count + ' coarseReady=' + STATE.coarseReady
                    + ' doneN=' + (STATE._doneN || 0) + ' expect=' + (STATE._coarseExpect || 0)
                    + ' sawQ=' + STATE._sawQueue
                    + ' streamT=' + (STATE._streamStartAt ? (Date.now() - STATE._streamStartAt) + 'ms' : '未开始')
                    + ' pending=' + (STATE.pendingNow || 0) + ' center=' + (STATE.center ? 'ok' : 'null')
                    + ' mode=' + STATE.modeKey + ' reason=' + (STATE.reason || '-'));
            } else {
                // ★★ 2026-10-20 审查 P1-5：改用「**连续空闲起始时刻**」判据。
                //   旧 `_diagIdle>=2 && elapsed>=8000` 组合在始终空闲时必然同时成立
                //   （_diagIdle ≈ elapsed/2）⇒ 实际判据只有 8s ⇒ **8s 后才开始入队的大模型
                //   会被误判为非 LOD 并永久停诊断**（同文件 _fxDeadlineMs=20000、看门狗 45s
                //   正是为此而设）。现在：从第一次空闲起算，**连续 15s** 仍无入队/renderer 才停。
                if (!_diagIdleSince) _diagIdleSince = Date.now();
                if (Date.now() - _diagIdleSince >= 15000) {
                    console.log(TAG + ' ℹ️ 连续 15s 未见入队/renderer（按非 LOD 停止诊断；'
                        + '此模型走 quad 四层，见 m19 状态行。如需继续观察可刷新或调本阈值）');
                    clearInterval(_diagIv);
                }
            }
            if (STATE.coarseReady) clearInterval(_diagIv);
        } catch (e) { clearInterval(_diagIv); }
    }, 2000);
    setTimeout(function () { clearInterval(_diagIv); }, 45000);

    // ════════════════════════════════════════════════════════════════════════
    // 7. 对外 API
    // ════════════════════════════════════════════════════════════════════════
    var API = {
        get active() {
            // octree 模式判定：已捕获 hybrid 材质 且 WGSL 已注入成功
            // ★★ 2026-10-13【修「quad 页面点击被误路由到 octree handler」· E2E 探针实锤】
            //   旧判据只看「installed+patched+renderers>0」——但 quad 模型页面上引擎也会
            //   构造 1 个 hybrid 材质（诊断 renderers=1 count=0）⇒ isActive 误报 true ⇒
            //   门面按 priority 20 把点击全派给 octree handler ⇒ **quad 的 rank 纹理永远
            //   不重建**，用户看到的只是 m15 的 55% 回填扫动（每次都一样 =「切了没反应」）。
            //   ⇒ 补 count>0 硬闸：count 只在 GSplatOctreeInstance.updateLod 捕获，
            //     quad 页面恒为 0 ⇒ 必然回落 quad handler。
            return !!(STATE.installed && STATE.renderers > 0 && STATE.count > 0
                && (STATE.patched || !!_loaderRef));
        },
        apply: function (key, payload) {
            try {
                // ★ #42 面板参数（knobs）随图案一起落地；无 payload ⇒ 清成默认，避免沿用上个图案的旋钮
                STATE.knobs = (payload && payload.params && typeof payload.params === 'object') ? payload.params : null;
                if (!this.active) {
                    // ★ v3.2 首击自愈：load 完成瞬间 renderers/patched 可能尚未就绪（tick 空窗）
                    //   ⇒ 首次点击图案会静默失败。记录 key + 唤醒 tick（pushUniforms ⇒ 注册/补丁）
                    //   + 600ms 后用记录的 key 自愈重试（幂等，面板随后 rebuild 亦无害）。
                    STATE.error = 'octree-not-active';
                    if (key && KEY2MODE[key] !== undefined) STATE.lastKey = key;
                    wakeTick(2000);
                    var apiSelf = this;
                    setTimeout(function () {
                        try { if (apiSelf.active && STATE.lastKey) apiSelf.apply(STATE.lastKey, { params: STATE.knobs }); } catch (eRetry) { /* fail-soft */ }
                    }, 600);
                    return false;
                }
                // ★ WebGL2 GLSL 回落——无 WGSL per-splat 通道，但 m14 的 GLSL 注入
                //   真支持两种图案：random(hash) 与 radial(中心优先, uWbFocus/uWbRadius)。
                //   ★★ 修（2026-10-14）：旧实现强制 STATE.mode=0 ⇒ 即便面板按 supports()
                //      把 radial 标为「可用」、GLSL 也真推了 uWbRadius，点击 radial 仍渲染成
                //      纯 hash（与 random 零差异）=「图案不按图案渲染」。现按 KEY2MODE 取
                //      模式、把 GLSL 不支持的（sequential/block ⇒ 1/3）统一退化成 hash(0)，
                //      仅保留 radial(2) 真效果（4 模式基线；8 模式扩谱已回滚）。
                if (!STATE.patched) {
                    var km = KEY2MODE[key];
                    if (km === undefined) km = 0;
                    STATE.mode = (km === 2) ? 2 : 0;   // GLSL 仅 random/radial 两种真图案
                    STATE.modeKey = (key && KEY2MODE[key] !== undefined) ? key : 'random';
                    STATE.lastKey = STATE.modeKey;
                    STATE.seed = (STATE.seed + 0.61803398875) % 1000;
                    seamlessSwitch();
                    console.log(TAG + ' ✅ octree 图案切换(WebGL2 GLSL 回落·无缝): ' + STATE.modeKey
                        + ' (mode=' + STATE.mode + (km === 2 ? ', radial 中心优先' : ', hash 均匀') + ')');
                    return true;
                }
                var m = KEY2MODE[key];
                if (m === undefined) m = 0;
                // ★ fail-soft：缺数据时降级为 random，绝不让模型变不可见
                //   - sequential(1)：count<2 时 key 恒 >> revealK ⇒ 永久不可见
                //   - 位置类模式(2~8)：未捕获 center/radius 时 key 巨大 ⇒ 永久不可见
                var degraded = null;
                if (m === 1 && STATE.count < 2) { m = 0; degraded = 'count-missing→random'; }
                if (m >= 2 && (!STATE.center || !(STATE.radius > 0.001))) {
                    m = 0; degraded = (degraded || 'bounds-missing→random');
                }
                STATE.mode = m;
                STATE.modeKey = KEY2MODE[key] !== undefined ? key : 'random';
                STATE.lastKey = STATE.modeKey;
                STATE.seed = (STATE.seed + 0.61803398875) % 1000;   // 每次切换换布局
                seamlessSwitch();
                console.log(TAG + ' ✅ octree 图案切换(无缝): ' + STATE.modeKey
                    + ' (mode=' + m + (degraded ? ', ' + degraded : '') + ')');
                return true;
            } catch (e) {
                STATE.error = 'apply-exception:' + (e && e.message);
                return false;
            }
        },
        /** ★ 2026-11-22 档案下发：分层观感锚点（null = 恢复内置默认） */
        setTierStyle: function (styles) { return setTierStyle(styles); },
        tierStyle: function () { return tierStyleSnap(); },
        /** 调试/探针只读：当前已注册的渲染材质（诊断 uniform 是否真的推到 GPU） */
        materials: function () { return (_fxMats || []).slice(0); },
        /** 调试/探针：octree 资源加载器（只读引用；可临时改 maxConcurrentLoads 做并发 A/B） */
        loader: function () { return _loaderRef; },
        state: function () {
            try {
                var s = JSON.parse(JSON.stringify(STATE));
                s.phase = TL.phase;
                s.progress = STATE.progress;
                // ★ 2026-10-20 可观测性补口（面板档位口径排障必读）：把「本路线的时长真源」
                //   一起暴露。此前只能看到 phase/progress，无法判断「8s 档到底有没有生效」，
                //   排查时只能在代码里猜 DUR_TOTAL_MS/l1WatchMs —— 这正是本项反复返工的原因。
                s.durTotalMs = DUR_TOTAL_MS;      // 0 = auto（内置标定）
                s.l1WatchMs = Math.round(l1WatchMs());
                s.l1Ms = STATE.l1Ms || 0;
                s.spanMs = STATE.spanMs || 0;
                s.elapsed = STATE.elapsed || 0;
                s.speed = _speed;
                s.released = TL.released;
                s.tone = TL.tone;
                s.toneP = TL.toneP;
                s.skelScale = TL.skelScale;
                s.colorMix = TL.colorMix;
                s.stalls = TL.stalls;
                s.stalledMs = TL.stalledMs;
                s.tierStyle = tierStyleSnap();   // ★ 档案下发回读
                return s;
            } catch (e) { return { error: String(e && e.message) }; }
        },
        /**
         * 验收/调试：把水位**钉**在 p（0~1）并冻结时间轴（等价于「演到 p 那一幕」）。
         * 三个观感系数（tone / skelScale / colorMix）按 m15 同式由 p 反解 ⇒ 跨图案可比。
         */
        setProgress: function (p) {
            var v = clamp01(Number(p) || 0);
            TL.running = false;
            setPhaseFromProgress(v);
            STATE.progress = v;
            STATE.playing = false;
            _tail = 0;
            // ★ 2026-11-25：直推 uniform。按需渲染下 updateLod 空闲时不再调用 ⇒ 只靠
            //   pushUniforms 的话，"钉 0.55 / 切图案观察窗"材质实读仍是上一次的 k=1
            //   （实测切 heart 后材质 k=1/mode=10，画面零差异）。这里立即写一次。
            try {
                for (var _pi = 0; _pi < _fxMats.length; _pi++) {
                    _fxMats[_pi].setParameter('wbFxOn', 1);
                    _fxMats[_pi].setParameter('wbRevealK', v);
                }
            } catch (eP) { /* fail-soft */ }
            wakeTick(4000);
            return true;
        },
        /** ★ v5.2：面板「时长圆钮」真源同步——定时长(秒)后下一次起播即按此时长走完 L1→L4。
         *  0 / auto ⇒ 交还内置标定（L1 3~12s + 填充 ≤12s）。 */
        setDuration: function (sec) {
            var v = Number(sec);
            DUR_TOTAL_MS = (v > 0) ? v * 1000 : 0;
            console.log(TAG + ' ⏱ 四层总时长 → ' + (DUR_TOTAL_MS ? (DUR_TOTAL_MS / 1000) + 's（L1 ' + l1WatchMs()
                + 'ms + 填充 ' + spanMsFor(STATE.count || 0) + 'ms）' : 'auto（内置标定）'));
            return true;
        },
        /** 释放手动锁，四层从头重播 */
        auto: function () { replay(); return true; },
        /** ★ 后台图案目录用：该图案在 LOD(WebGPU) 是否有确切语义（EXACT_KEYS） */
        lodSupports: function (k) { return EXACT_KEYS[k] === true; },
        /** 观赏节奏压缩（与 m18/m15 的 setSpeed 同通道；>1 快进） */
        setSpeed: function (s) {
            _speed = Math.max(0.1, Math.min(50, Number(s) || 1));
            return _speed;
        },
        /** 注入可靠性体检（验收 C 用） */
        verify: function () {
            return {
                patched: STATE.patched,
                reverted: STATE.reverted,
                dustDisc: STATE.dustDisc,
                compiledWithFx: STATE.compiledWithFx,
                compiledWithoutFx: STATE.compiledWithoutFx,
                compileErrors: STATE.compileErrors,
                lastCompileError: STATE.lastCompileError,
                reason: STATE.reason,
                error: STATE.error,
                materials: STATE.renderers,
                count: STATE.count,
                coarseReady: STATE.coarseReady,
                hasCenter: !!STATE.center,
                radius: STATE.radius,
                shapeGap: STATE.shapeGap || [],
                liveSplats: STATE.liveSplats || 0,
                canvasLit: _litLast,
                revealBudget: STATE.revealBudget || 0,
                engineBudget: STATE.engineBudget || 0
            };
        }
    };
    window.__wbOctreeFx = API;

    // ★ 2026-11-24：引擎流式路线（WebGL2）没有 hybrid renderer 的每帧 push 钩子 ⇒ 材质收不到
    //   wbFxOn/wbRevealK，GLSL 门控恒关（实测 getParameter 为空、画面不动；手动 setParameter
    //   后立即可见：L2 lit 0.03 / inner 0.75 / meanR 0.41 = 画面中心径向团）。
    //   试验口下用 120ms 定时器直推（仅 _fxMats，fail-soft；默认关闭）。
    if (WB_LOD_RAD) {
        var _lastRadK = -1;
        var _lodWipeT0 = 0;
        var _lodWipeArmed = false;
        var _lodWipeDone = false;   // ★ 2026-11-25 擦拭跑完置位：之后不再重播种，交还图案控制
        // ★ 2026-11-25 海报期冻结擦拭（用户实锤「海报撤掉后整个 L1-L4 没体现」）：
        //   本擦拭原来在内容就绪后 ~1s 自动起跑，大模型往往在海报底下就跑完了。
        //   带海报入口改为等父页 wb:poster-lifted（8s 看门狗自动放行）；等待期把
        //   __wbLodSelfWipe 钉在 0.01（画布全隐，海报盖着看不见），揭帖后从头发车。
        var _posterGateArmed = null, _posterGateUntil = 0;
        function _posterGateActive() {
            if (_posterGateArmed === null) {
                _posterGateArmed = false;
                try {
                    if (window.parent !== window && window.parent.document.querySelector('.sg-modal-poster')) {
                        _posterGateArmed = true;
                        _posterGateUntil = performance.now() + 8000;
                        console.log(TAG + ' ⏸ 海报期冻结擦拭（等待 wb:poster-lifted）');
                    }
                } catch (e0) { /* 跨域忽略 */ }
            }
            return _posterGateArmed && performance.now() < _posterGateUntil;
        }
        try {
            window.addEventListener('message', function (ev) {
                if (ev && ev.data === 'wb:poster-lifted') {
                    _lodWipeArmed = true; _lodWipeT0 = performance.now(); _lodWipeDone = false;
                    _posterGateArmed = false; _posterGateUntil = 0;
                }
            });
        } catch (e0) { /* ignore */ }
        setInterval(function () {
            try {
                var ph = (typeof window !== 'undefined') ? window.__wbPhase : null;
                if (!ph || !isFinite(ph.revealK) || !_fxMats || !_fxMats.length) return;
                // ★★ 2026-11-24：本口只服务 LOD/引擎流式路线。quad 路线的显形已由 m14
                //   「相机球心、由近及远」闸门负责（L1~L3 水位是全量、不参与裁点）。
                //   两套闸门同时生效会互相裁切 —— 实测屏幕径向键把画面中心的猫脸裁到最后。
                if (!(window.__wbOctreeRouteActive || window.__wbOctreeInst)) {
                    for (var _q = 0; _q < _fxMats.length; _q++) { try { _fxMats[_q].setParameter('wbFxOn', 0); } catch (e0) { /* ignore */ } }
                    return;
                }
                // ★ LOD 自驱擦拭（揭帖起表，easeOutCubic，时长按体量）
                var _selfWipe = (!ph.phase || ph.phase === 'off') && (window.__wbOctreeInst || window.__wbOctreeRouteActive);
                var k;
                if (_selfWipe) {
                    if (!(STATE.count > 0)) { window.__wbLodSelfWipe = null; return; }
                    // ★ 2026-11-25：擦拭已完成 ⇒ 停止重播种（旧实现每 120ms 把 k=1 塞回
                    //   __wbLodSelfWipe ⇒ 图案切换全被盖掉，实测材质恒 k=1/mode=9）
                    if (_lodWipeDone) { window.__wbLodSelfWipe = null; return; }
                    if (!_lodWipeArmed) {
                        // ★ 2026-11-25 海报盖着时不起表（否则揭帖时已跑完）：钉全隐等待
                        if (_posterGateActive()) { window.__wbLodSelfWipe = { k: 0.01 }; return; }
                        if (!window.__wbOctreeWipeAt) window.__wbOctreeWipeAt = performance.now();
                        if (performance.now() - window.__wbOctreeWipeAt < 800) { window.__wbLodSelfWipe = null; return; }
                        _lodWipeArmed = true;
                    }
                    if (!_lodWipeT0) _lodWipeT0 = performance.now();
                    var _lms = Math.max(3200, Math.min(6000, 4200 + (STATE.count || 0) / 1e6 * 450));
                    var _lp = Math.max(0, Math.min(1, (performance.now() - _lodWipeT0) / _lms));
                    var _le = 1 - Math.pow(1 - _lp, 3);
                    k = 0.01 + 0.99 * _le;
                    if (k >= 0.999) _lodWipeDone = true;
                    window.__wbLodSelfWipe = { k: k };
                } else {
                    var _rp = Math.min(1, clamp01(ph.revealK) / 0.5);
                    k = Math.min(1, WB_LOD_FLOOR + (1 - WB_LOD_FLOOR) * _rp);
                    window.__wbLodSelfWipe = null;
                }
                // 终态（k=1 且已推过）⇒ 不再唤醒，避免演完后常驻 8fps 唤醒。
                // ★ 2026-11-25 关键修复：终态必须清掉 __wbLodSelfWipe，否则 pushUniforms 会
                //   永远走 `effMode = selfW ? 9 : STATE.mode` 分支 ⇒ 擦拭完成后模式被钉在 9、
                //   水位被钉在 1 ⇒ LOD 上任何图案切换都不可见（实测：钉 0.55 + heart(mode10)，
                //   材质实读仍 k=1/mode=9）。清空后 pushUniforms 回落到 STATE.progress/mode。
                if (k >= 0.999 && _lastRadK >= 0.999) { window.__wbLodSelfWipe = null; return; }
                _lastRadK = k;
                // ★ 2026-11-24：显形键「从前往后」——near/far 随镜头轨道距离走；
                //   相机不可用（或距离非法）⇒ wbKeyMode=1 退回屏幕半径，绝不黑屏。
                var _cm = (typeof window !== 'undefined' && window.__wbCamMgr) ? window.__wbCamMgr() : null;
                var _cam = _cm && _cm.camera;
                var _dist = (_cam && typeof _cam.distance === 'number' && isFinite(_cam.distance)) ? _cam.distance : 0;
                var _mode = _dist > 0 ? 0 : 1;
                var _near = _dist > 0 ? Math.max(0.05, _dist * 0.25) : 0;
                var _far = _dist > 0 ? Math.max(_near + 0.1, _dist * 2.2) : 1;
                for (var i = 0; i < _fxMats.length; i++) {
                    _fxMats[i].setParameter('wbFxOn', 1);
                    _fxMats[i].setParameter('wbRevealK', k);
                    _fxMats[i].setParameter('wbRevealRaw', clamp01(ph.revealK));
                    _fxMats[i].setParameter('wbKeyMode', _mode);
                    _fxMats[i].setParameter('wbDNear', _near);
                    _fxMats[i].setParameter('wbDFar', _far);
                }
                wakeTick(160);
            } catch (e) { /* fail-soft */ }
        }, 120);
        console.log(TAG + ' ▶ GLSL 门控试验口已开（wblodrad：相机中心径向，' + WB_LOD_FLOOR + '→1）');
    }

    /**
     * ★★ #42 形状能力对账（防漂移契约）——「换渲染引擎/加图案就不会失效」的机制保障。
     *   CPU 真源是 m23 的注册表（`__wbStrategiesList()`），本路线的映射表是 KEY2MODE。
     *   任何人新增一个策略却忘了给本路线补 wbKey 分支 ⇒ 以前会**静默退化成随机点**
     *   （用户表现为"图案没效果"，排障要重走一遍今天的取证链）。现在：
     *     · 控制台红字点名缺哪些键 + 给出补法位置；
     *     · verify().shapeGap 可被面板/探针/后台直接读，能力缺口变成**可观测指标**。
     */
    function verifyShapesSync() {
        try {
            var list = (typeof window.__wbStrategiesList === 'function') ? window.__wbStrategiesList() : [];
            if (!list.length) return null;
            var missing = list.filter(function (k) { return KEY2MODE[k] === undefined; });
            STATE.shapeGap = missing;
            if (missing.length) {
                console.warn(TAG + ' ❗ 形状漂移：m23 有 ' + missing.length + ' 个策略本路线无映射 '
                    + JSON.stringify(missing) + ' ⇒ 在 LOD 上会退化成 random。'
                    + '补法：KEY2MODE 加映射 + GATE_BODY 加 wbKey 分支'
                    + '（栅格族可直接复用 SHAPE_FNS 的 wbRasterKey/wbPolar，零新 uniform 之外的改动）。');
            }
            return missing;
        } catch (e) { return null; }
    }
    window.__wbOctreeFxShapeGap = verifyShapesSync;
    setTimeout(verifyShapesSync, 1500);      // 等 m23 注册完再对账

    // ════════════════════════════════════════════════════════════════════════
    // 8. 钩子 ①：hybrid renderer（构造 + setHybridSortedRendering）
    // ════════════════════════════════════════════════════════════════════════
    function hookHybridRenderer() {
        if (typeof GSplatHybridRenderer === 'undefined' || !GSplatHybridRenderer.prototype) {
            STATE.reason = 'hybrid-class-missing';
            console.warn(TAG + ' ⚠️ GSplatHybridRenderer 不可见，octree 特效不启用');
            return false;
        }
        try {
            var origCtor = GSplatHybridRenderer;
            GSplatHybridRenderer = function () {
                var inst = new (Function.prototype.bind.apply(origCtor, [null].concat([].slice.call(arguments))))();
                try { if (!STATE.patched) patchWgsl(inst); } catch (e) { /* 构造期 patch 失败，等首帧兜底 */ }
                return inst;
            };
            GSplatHybridRenderer.prototype = origCtor.prototype;
            for (var sk in origCtor) { if (Object.prototype.hasOwnProperty.call(origCtor, sk)) GSplatHybridRenderer[sk] = origCtor[sk]; }
        } catch (e) {
            /* 构造器包裹失败 ⇒ 退回首帧兜底（director material:created 已覆盖） */
        }
        var proto = GSplatHybridRenderer.prototype;
        var origSorted = proto.setHybridSortedRendering;
        if (typeof origSorted !== 'function') {
            STATE.reason = 'sorted-rendering-missing(引擎结构变化)';
            console.warn(TAG + ' ⚠️ setHybridSortedRendering 不存在，降级引擎原生');
            return false;
        }
        proto.setHybridSortedRendering = function () {
            try { if (!STATE.patched) patchWgsl(this); } catch (e) { /* 等 updateLod 兜底 */ }
            pushUniforms(this);
            return origSorted.apply(this, arguments);
        };
        STATE.installed = true;
        return true;
    }

    // ════════════════════════════════════════════════════════════════════════
    // 9. 钩子 ②：octree 实例每帧（包围盒 / 点数 / uniform 推送 / 粗层闩锁）
    // ════════════════════════════════════════════════════════════════════════
    // ════════════════════════════════════════════════════════════════════════
    // 视锥优先 LOD（2026-11-21）：引擎的 LOD 只按「距离」选级，相机贴树丛时
    //   93% 的驻留点落在视锥外（实测园博园：可见区只分到 27 万点，Laplacian 90）。
    //   这里在 evaluateNodeLods 之后做一次再分配：
    //     · 视锥外节点 → 最粗级（背后/边缘快）
    //     · 视锥内节点 → 在 splatBudget 内逐级升到最细（屏幕可视区优先吃细节）
    //   ?wbfq=0 关闭；window.__wbFq 暴露 {inNodes,outNodes,inSplats,outSplats,budget}。
    // ════════════════════════════════════════════════════════════════════════
    var FQ_ON = numParam('wbfq', 1) !== 0;
    function fqPlanes(m) {
        var r0 = [m[0], m[4], m[8], m[12]];
        var r1 = [m[1], m[5], m[9], m[13]];
        var r2 = [m[2], m[6], m[10], m[14]];
        var r3 = [m[3], m[7], m[11], m[15]];
        function add(a, b, sg) { return [a[0] + sg * b[0], a[1] + sg * b[1], a[2] + sg * b[2], a[3] + sg * b[3]]; }
        return [add(r3, r0, 1), add(r3, r0, -1), add(r3, r1, 1), add(r3, r1, -1), add(r3, r2, 1), add(r3, r2, -1)];
    }
    function fqVisible(planes, mn, mx) {
        for (var k = 0; k < 6; k++) {
            var pl = planes[k];
            var x = pl[0] >= 0 ? mx[0] : mn[0];
            var y = pl[1] >= 0 ? mx[1] : mn[1];
            var z = pl[2] >= 0 ? mx[2] : mn[2];
            if (pl[0] * x + pl[1] * y + pl[2] * z + pl[3] < 0) return false;
        }
        return true;
    }
    function fqLodCount(node, lv) {
        var l = node.lods[lv];
        return (l && l.count) ? l.count : 0;
    }
    function frustumRebalance(inst, cameraNode, maxLod, rangeMin, rangeMax, fallback) {
        try {
            if (!FQ_ON || !inst || !inst.octree || !cameraNode || !cameraNode.camera) return fallback;
            var occ = inst.octree;
            var cam = cameraNode.camera;
            var view = cameraNode.getWorldTransform().clone().invert();
            var base = new Mat4();
            base.mul2(cam.projectionMatrix, view);
            var occW = (inst.placement && inst.placement.node) ? inst.placement.node.getWorldTransform() : null;
            var vp = new Mat4();
            if (occW) vp.mul2(base, occW); else vp.copy(base);
            var planes = fqPlanes(vp.data);
            var nb = occ.nodeBoundsMinMax;
            var infos = inst.nodeInfos;
            var nodes = occ.nodes;
            var budget = 0;
            try {
                var app = (typeof getApplication === 'function') ? getApplication() : null;
                budget = (app && app.scene && app.scene.gsplat && app.scene.gsplat.splatBudget) | 0;
            } catch (e0) { /* ignore */ }
            if (!(budget > 0)) budget = fallback;
            var i, sum = 0, inNodes = [], outNodes = 0, inS = 0, outS = 0;
            for (i = 0; i < nodes.length; i++) {
                var b6 = i * 6;
                var vis = fqVisible(planes, [nb[b6], nb[b6 + 1], nb[b6 + 2]], [nb[b6 + 3], nb[b6 + 4], nb[b6 + 5]]);
                var info = infos[i];
                if (!vis) {
                    // ★ 索引语义：0=最细、maxLod=最粗（节点点数递减）。屏外一律降到最粗。
                    if (info.optimalLod !== rangeMax) info.optimalLod = rangeMax;
                    var oc = fqLodCount(nodes[i], rangeMax);
                    sum += oc; outS += oc; outNodes++;
                } else {
                    var c0 = fqLodCount(nodes[i], info.optimalLod);
                    sum += c0; inS += c0; inNodes.push(i);
                }
            }
            // 预算内升级可见节点（逐级，最多 4 轮防止长循环）
            var rounds = 0;
            while (rounds < 4) {
                var changed = false;
                for (var k = 0; k < inNodes.length; k++) {
                    var idx = inNodes[k];
                    var cur = infos[idx].optimalLod;
                    if (cur <= rangeMin) continue;
                    var nx = cur - 1;   // 0=最细 ⇒ 升级 = 索引减小
                    var dc = fqLodCount(nodes[idx], nx) - fqLodCount(nodes[idx], cur);
                    if (dc <= 0) continue;
                    if (sum + dc > budget) continue;
                    infos[idx].optimalLod = nx;
                    sum += dc; inS += dc; changed = true;
                }
                if (!changed) break;
                rounds++;
            }
            window.__wbFq = { inNodes: inNodes.length, outNodes: outNodes, inSplats: inS, outSplats: outS, total: sum, budget: budget, rounds: rounds };
            return sum;
        } catch (e) { return fallback; }
    }
    function hookFrustumLod() {
        try {
            if (typeof GSplatOctreeInstance === 'undefined' || !GSplatOctreeInstance.prototype) return false;
            var proto = GSplatOctreeInstance.prototype;
            if (proto.__wbFqHooked) return true;
            var orig = proto.evaluateNodeLods;
            if (typeof orig !== 'function') return false;
            proto.evaluateNodeLods = function (cameraNode, maxLod, base, mult, rangeMin, rangeMax, params, uniformScale, accumulate, globalMax) {
                var total = orig.apply(this, arguments);
                return frustumRebalance(this, cameraNode, maxLod, rangeMin, rangeMax, total);
            };
            proto.__wbFqHooked = true;
            return true;
        } catch (e) { return false; }
    }

    function hookOctreeInstance() {
        try {
            try { hookFrustumLod(); } catch (eFq) { /* fail-soft */ }
            if (typeof GSplatOctreeInstance === 'undefined' || !GSplatOctreeInstance.prototype) return false;
            var orig = GSplatOctreeInstance.prototype.updateLod;
            if (typeof orig !== 'function') return false;
            GSplatOctreeInstance.prototype.updateLod = function () {
                try {
                    // ★ v3：记录 assetLoader 引用（revealNow 的解码节流要用）
                    try { if (this.octree && this.octree.assetLoader) _loaderRef = this.octree.assetLoader; } catch (e0l) { /* ignore */ }
                    if (!STATE.center) captureOctreeBounds(this);
                    // ★ 2026-11-01 (#43) 存实例引用；驻留点数**必须每帧现算**（pushUniforms 里
                    //   也算一次）：LOD 收敛后 updateLod 不再每帧调，只在这里算会把值冻结在
                    //   早期粗层的 1/20（实锤：181,130 vs 终值 3,622,594）。
                    _octreeInst = this;
                    if (!window.__wbOctreeInst) window.__wbOctreeInst = this;
                    if (STATE.count < 2) captureCount(this);
                    // 尘埃点径自适应的分母：本帧应驻留的 splat 数
                    try {
                        STATE.liveSplats = liveSplatsNow();
                    } catch (e0c) { /* ignore */ }
                    // ★ 2026-11-19：揭幕前持续采「画布是否真有像素」（帧末读回，250ms 节流）
                    if (!_posterRevealed) scheduleLitSample();
                    // ★ director 可能晚于本文件出现 ⇒ 每帧重试挂载（内部幂等）
                    try { hookDirectorMaterial(_fxApp); } catch (e0) { /* ignore */ }
                    _lastRenderer = this.renderer || null;
                    if (this.renderer) {
                        if (!STATE.patched) { try { patchWgsl(this.renderer); } catch (e1) { /* ignore */ } }
                        pushUniforms(this.renderer);
                    } else {
                        pushUniforms(null);   // 用 app 主相机算 invVP，推给全部已注入材质
                    }
                    // ── 粗层就绪闩锁（三重闸）─────────────────────────────
                    if (!STATE.coarseReady) {
                        try {
                            // ★★ 2026-10-17 修早揭失效：优先用 fileResources.size（引擎已注册入队的瓦片数）
                            //   作为「在途」可靠信号；_fxN（pending/prefetchPending）在 octree 实例上读不到，
                            //   旧代码只认 _fxN ⇒ _sawQueue 恒 false ⇒ 早揭闩锁条件永不满足 ⇒ 只能走
                            //   父页 POSTER_SETTLE_MAX_MS 兜底（国际帆船实测 13.6s 才揭）。
                            var _fxLoaded = 0;
                            try { _fxLoaded = (this.octree && this.octree.fileResources && this.octree.fileResources.size) || 0; } catch (e2) { /* ignore */ }
                            var _fxSrc = (this.prefetchPending !== undefined) ? this : this.octree;
                            var _fxN = ((_fxSrc.pending && _fxSrc.pending.size) || 0)
                                     + ((_fxSrc.prefetchPending && _fxSrc.prefetchPending.size) || 0);
                            if (_fxN > 0 || _fxLoaded > 0) {
                                if (!STATE._sawQueue) STATE._streamStartAt = Date.now();
                                STATE._sawQueue = true;
                            }
                            // ★ 2026-10-13：把「引擎还在排队加载瓦片」暴露给 rAF，
                            //   使流式期间**持续出帧**（否则引擎停渲 ⇒ 画面冻结）。
                            STATE.pendingNow = _fxN;
                            STATE.streamBusy = (!STATE.coarseReady) || (_fxN > 0);
                            // ★ 流式由「静止」转「忙」⇒ 唤醒已释放的 rAF，保证持续出帧
                            if (STATE.streamBusy) wakeTick(2000);
                            // ★★ v3（2026-10-13）早揭闩锁：50% 粗瓦片就绪即揭，不等全部排空。
                            //   【为什么】全排空=最慢瓦片决定海报时长（真机大模型多等数秒）；
                            //   L1 微尘本就是稀疏画面，先揭后补完全符合观感。期望值=带粗文件的节点数，
                            //   首次见到入队时计算一次（_coarseExpect）。
                            if (!STATE.coarseReady && STATE._sawQueue && !STATE._coarseExpect) {
                                try {
                                    var _exN = 0;
                                    var _exNodes = (this.octree && this.octree.nodes) || [];
                                    for (var _ei = 0; _ei < _exNodes.length; _ei++) {
                                        var _exLods = _exNodes[_ei] && _exNodes[_ei].lods;
                                        if (_exLods && _exLods.length && _exLods[_exLods.length - 1]
                                            && typeof _exLods[_exLods.length - 1].fileIndex === 'number'
                                            && _exLods[_exLods.length - 1].fileIndex !== -1) _exN++;
                                    }
                                    STATE._coarseExpect = _exN;
                                } catch (e3e) { STATE._coarseExpect = 0; }
                            }
                            // ★★ v3 修订：fileResources 是「入队即占位」的 Map ⇒ size 不代表完成；
                            //   真完成 = 值非 null。用真完成数做 50% 判据（防止没下载完就揭=黑屏）。
                            var _doneN = 0;
                            try {
                                var _frs = this.octree && this.octree.fileResources;
                                if (_frs && typeof _frs.forEach === 'function') _frs.forEach(function (v) { if (v) _doneN++; });
                            } catch (e3f) { _doneN = _fxLoaded; }
                            // 节点 lods 结构不可得（_coarseExpect=0）时退化为启发式：前 2 个
                            //   真完成 + 距入队起 ≥800ms（保证至少首帧渲染已有瓦片上屏）。
                            STATE._doneN = _doneN; STATE._fxLoaded = _fxLoaded;   // 排障读数
                            // ★★ v3.1（实证修订）：50% 判据是**死代码**——430 节点的模型在
                            //   海报等待窗口内只能真完成 ~5 个（headless 实测 doneN=5/expect=430），
                            //   215 的门槛永远达不到。改为「10% + 绝对下限 3 + 800ms」：
                            //   既保证画面已有若干瓦片（不黑屏），又不等最慢瓦片。
                            var _exOk = STATE._coarseExpect > 0;
                            // ★★ v3.2（二次实证修订）：比例阈值一律失效——大模型是**长期流式**
                            //   （430 节点在等待窗口内只真完成 5 个），任何百分比门槛都达不到。
                            //   早揭的本意就是「先揭后补」⇒ 固定最小阈值 1 个真完成瓦片即揭
                            //   （粗层单瓦片已是剪影级数据，揭幕即有内容、不黑屏；多等无观赏增益
                            //   反而拖长海报遮挡——用户实测海报 5s+ 异常，根因就是阈值偏高 +
                            //   首次瓦片下载延迟叠加。降到 1 片 + 300ms 让海报尽快让位）。
                            var _need = 1;
                            var _late = _exOk ? true
                                : (Date.now() - (STATE._streamStartAt || Date.now()) >= 300);
                            if (!STATE.coarseReady && STATE._sawQueue && STATE.renderers > 0
                                && _doneN >= _need && _late) {
                                console.log(TAG + ' ✅ 粗层早揭闩锁（真完成 ' + _doneN + ' 瓦片 ≥' + _need
                                    + (_exOk ? '，全树 ' + STATE._coarseExpect + ' 节点' : '')
                                    + '，renderers=' + STATE.renderers + '）→ 待本帧渲染后揭幕');
                                // ★ 2026-10-18 LOD 取景紧凑化改在 m10 引擎 boot 路径处理（CameraManager
                                //   构造前）：对 octree 路径用叶子瓦片中心百分位重算紧凑 sceneBound ⇒ 引擎
                                //   原生 auto-fit 直接对着「内容盒」取景，无 re-fit 竞态（hybrid 构造后
                                //   会按 tree.bound 重拟合，此处再动相机也白动，故不在此处改相机）。
                                // ★ 2026-10-18 无缝衔接：coarseReady 置位 + 通知 + 父页海报淡出 +
                                //   revealNow 全部推迟到 frameend——瓦片已解析≠已渲染，noui=1 下
                                //   父页海报是唯一封面，提前揭=纯黑空隙（用户实锤）。
                                revealOnNextFrame(function () {
                                    // ★ 桥接 m12：LOD hybrid 路线 frame:ready 不触发，海报会挂满父页兜底才撤
                                    //   ⇒ 本帧渲染已完成（含粗瓦片），通知父页收 first-frame（幂等）。
                                    try { window.__wbNotifyFirstFrame && window.__wbNotifyFirstFrame(); } catch (e) { /* fail-soft */ }
                                    // ★★ 2026-11-19：coarseReady 置位与父页海报淡出全部收敛进 revealNow。
                                    //   父页 startOctreeReadyPoll 读 coarseReady 会**直接揭海报**，提前置位
                                    //   = 绕过像素闸门 = 用户看到的黑屏（实测 1284 节点模型 1 瓦片即置位）。
                                    if (posterPresent() && _isLodContent) revealNow('早揭');
                                    else STATE.coarseReady = true;
                                });
                            }
                            if (STATE._sawQueue && _fxN === 0 && _fxLoaded > 0) {
                                var _fxOk = false;
                                if (STATE.renderers > 0) _fxOk = true;
                                else if (!STATE._drainedSince) STATE._drainedSince = Date.now();
                                else if (Date.now() - STATE._drainedSince > 3000) _fxOk = true;
                                if (_fxOk) {
                                    console.log(TAG + ' ✅ 粗层就绪闩锁（已解析瓦片=' + _fxLoaded
                                        + '，renderers=' + STATE.renderers
                                        + '，耗时=' + ((Date.now() - (STATE._t0 || Date.now())) / 1000).toFixed(1) + 's）');
                                    // ★ 2026-10-13 事件驱动揭幕：闩锁点直呼 revealNow（引擎 update
                                    //   钩子内执行，不等被饥饿的 interval）——粗层一就绪立刻衔接。
                                    // ★ 2026-10-18 无缝衔接：推迟到 frameend（粗瓦片本帧已渲染）再揭，
                                    //   coarseReady 置位一并推迟（父页轮询闸门，见 revealOnNextFrame）。
                                    revealOnNextFrame(function () {
                                        if (posterPresent() && _isLodContent) revealNow('闩锁直揭');
                                        else STATE.coarseReady = true;
                                    });
                                }
                            } else {
                                STATE._drainedSince = 0;
                            }
                            // ★ 2026-10-13 事件驱动兜底：流式开始后 20s 仍未闩锁 ⇒ 在本钩子内
                            //   放行（同样的"兜底放行"语义，但从 update 钩子走，免疫 interval 饥饿）。
                            if (!STATE.coarseReady && STATE._sawQueue && STATE._streamStartAt
                                && Date.now() - STATE._streamStartAt > 20000) {
                                console.warn(TAG + ' ⚠ 流式 20s 未闩锁 ⇒ 钩子内兜底放行（推迟到本帧渲染后）');
                                // ★ 2026-10-18 无缝衔接：兜底也走 frameend 推迟（含 coarseReady 置位）
                                revealOnNextFrame(function () {
                                    if (posterPresent() && _isLodContent) revealNow('钩子兜底放行');
                                    else STATE.coarseReady = true;
                                });
                            }
                        } catch (e3) { /* ignore：等兜底 */ }
                    }
                } catch (e4) { /* ignore */ }
                return orig.apply(this, arguments);
            };
            return true;
        } catch (e) { return false; }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 10. 钩子 ③：向通用图案切换门面注册 octree(WGSL) handler
    // ════════════════════════════════════════════════════════════════════════
    function hookPanelBridgeLegacy() {
        try {
            var origSet = window.__wbStrategiesSetStrategy;
            window.__wbStrategiesSetStrategy = function (key, payload) {
                if (typeof key === 'string' && key) STATE.lastKey = key;
                return (typeof origSet === 'function') ? origSet.call(this, key, payload)
                    : { ok: true, strategy: key };
            };
            var origRebuild = window.__wbOrderTexRebuild;
            window.__wbOrderTexRebuild = function () {
                if (API.active) {
                    var ok = API.apply(STATE.lastKey || 'random');
                    return ok ? { ok: true, strategy: STATE.lastKey }
                              : { ok: false, reason: STATE.error || 'octree-apply-failed' };
                }
                return (typeof origRebuild === 'function') ? origRebuild.apply(this, arguments)
                    : { ok: false, reason: 'not-ready' };
            };
            return true;
        } catch (e) {
            console.warn(TAG + ' ⚠️ 面板桥接失败（m24 保持原行为）: ' + (e && e.message));
            return false;
        }
    }

    function registerOctreeHandler() {
        try {
            if (!window.__wbPattern || typeof window.__wbPattern.register !== 'function') {
                console.warn(TAG + ' ⚠️ __wbPattern 门面缺失，octree 图案切换回落全局桥接');
                return hookPanelBridgeLegacy();
            }
            window.__wbPattern.register('octree', {
                priority: 20,   // 高于 quad：同模型两路线不会共存，仅作确定性保险
                isActive: function () { return API.active; },
                setStrategy: function (key, payload) {
                    if (typeof key === 'string' && key) STATE.lastKey = key;
                    // ★ 修「图案点击无反应」：面板(m24)只调 setStrategy、不调 rebuild ——
                    //   旧实现只记 lastKey 就返回 ⇒ octree 路线点任何图案都不应用
                    //   （modeKey 恒 random，与 quad 路线 m22 handler「setStrategy 即应用」不对齐）。
                    //   此处立即应用（含面板旋钮 payload.params）；未激活时 apply 内部有自愈重试。
                    var ok = API.apply(STATE.lastKey, payload);
                    return ok ? { ok: true, strategy: STATE.modeKey || STATE.lastKey }
                              : { ok: false, reason: STATE.error || 'octree-apply-failed' };
                },
                rebuild: function () {
                    var ok = API.apply(STATE.lastKey || 'random');
                    return ok ? { ok: true, strategy: STATE.lastKey }
                              : { ok: false, reason: STATE.error || 'octree-apply-failed' };
                },
                // ★★ v3.2（2026-10-14）路线诚实化：告诉面板「这个按钮在本路线到底有没有独立效果」。
                //   WebGPU(WGSL)：20 键归并到 4 模式 ⇒ 只有**本族键**有确切语义（heart/star/
                //   hilbert/mobius… 全部退化为 random，点了看不出区别 ⇒ 置灰防误导）；
                //   WebGL2 回落：仅 random 族(hash 均匀) 与 radial 族(中心优先) 两种真实图案，
                //   sequential/block 也退化为 hash ⇒ 一并置灰。
                supports: function (key) {
                    var m = KEY2MODE[key];
                    if (m === undefined) return false;
                    if (!STATE.patched) return m === 0 || m === 2;      // GLSL 回落：两种真实图案
                    return EXACT_KEYS[key] === true;                    // WGSL：仅本族键确切
                }
            });
            return true;
        } catch (e) {
            console.warn(TAG + ' ⚠️ 门面注册失败（回落全局桥接）: ' + (e && e.message));
            return hookPanelBridgeLegacy();
        }
    }

    // ── 启动（本文件在 index.html 中排 m16/m22/m24 之后 ⇒ 门面已就绪）────────
    var okRenderer = hookHybridRenderer();
    var okOctree = hookOctreeInstance();
    var okBridge = registerOctreeHandler();
    // 若 device 已经可用（晚加载场景），现在就挂上编译钩子
    try { if (_fxApp && _fxApp.graphicsDevice) hookShaderCompile(_fxApp.graphicsDevice); } catch (e) { /* ignore */ }
    console.log(TAG + (okRenderer
        ? ' ✅ 已激活 v2（hybrid WGSL 注入待首次材质创建生效；桥接=' + (okBridge ? 'ok' : 'fail')
          + '，octree bounds=' + (okOctree ? 'ok' : 'n/a') + '）'
        : ' ❌ 未激活（octree 显形特效保持引擎原生）: ' + STATE.reason));
})();
