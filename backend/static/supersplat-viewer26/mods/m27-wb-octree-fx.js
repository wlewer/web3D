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
    window.__wbOctreeFxGlsl = function () { return JSON.parse(JSON.stringify(_lastGlsl)); };
    /** 骨架/微尘段占全量的比例（m15 `SKEL_RATIO` ← 桌面 OUTLINE_RATIO） */
    var SKEL_RATIO = 0.35;
    /** L1 微尘收细系数（m15 `SKEL_DUST_SCALE`，三次出帧标定） */
    var SKEL_DUST_SCALE = 0.05;
    /** L1 微尘灰基掺真实色的比例（m15 `DUST_COLOR_TINT`） */
    var DUST_COLOR_TINT = 0.35;
    /** L2 填充期色调起点（m14 `uWbTone` ← 桌面 FILL_TONE_MIN） */
    var TONE_MIN = 0.4;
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

    /** URL 数值覆盖（真机调参不改码；解析失败 ⇒ 用默认） */
    function numParam(name, def) {
        try {
            var v = parseFloat(new URLSearchParams(location.search).get(name) || '');
            return Number.isFinite(v) ? v : def;
        } catch (e) { return def; }
    }
    DUST_PX = Math.max(0.5, Math.min(12, numParam('wbdustpx', DUST_PX)));
    var _speed = Math.max(0.1, Math.min(50, numParam('wbspeed', 1)));   // 观赏节奏压缩（m18 同通道）
    var _spanOverrideSec = numParam('wbspan', 0);                        // >0 ⇒ 直接指定 L2 时长(秒)

    function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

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
    function toneBaseMs() { var c = coreApi(); return (c && typeof c.FILL_TONE_MS === 'number') ? c.FILL_TONE_MS : TONE_BASE_MS; }

    function l1MsFor(c) { return Math.max(L1_MIN_MS, Math.min(L1_MAX_MS, rampMsFor(c) * SKEL_RATIO)); }
    function spanMsFor(c) {
        if (_spanOverrideSec > 0) return _spanOverrideSec * 1000;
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
        mode: 0,                 // 0=random 1=sequential 2=radial 3=block
        modeKey: 'random',
        lastKey: 'random',
        progress: 1,             // 水位 0~1（= wbRevealK）
        playing: false,
        autoPlayed: false,       // 首载自动揭幕只播一次
        duration: 2400,          // ★ 仅兼容旧字段；v2 实际节奏由 L1/L2 常量决定
        seed: 0,
        center: null,            // Float32Array(3)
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
        heart: 0, 'shape:heart': 0, 'shape:star': 0,   // 真·形状无基元可近似 ⇒ random
        sequential: 1, file: 1, order: 1, hilbert: 1, helix: 1,
        radial: 2, disc: 2, wedge: 2, spiral: 2, scan: 2,
        torus: 2, shell: 2, mobius: 2, pinwheel: 2,
        ring: 4,                                        // ★ v4：同心环带（等值线显形）
        block: 3, tile: 3, gyroid: 3,
        grid: 5,                                        // ★ v4：世界网格棋盘交替显形
        wave: 6                                         // ★ v4：水平层面扫
    };

    // ★★ v5 无缝图案切换（2026-10-14 用户真机实锤：旧 replay() 整段重播从 L1 微尘开始
    //   ⇒ 每次切图案画面黑数秒，「切换图案黑屏/不是无缝」。改为保持水位只换模式）：
    //   - 四层播放中（TL.running）：只换模式/种子，水位原样 ⇒ 动画无感换图案；
    //   - 已终态（progress≥0.99）：钉到 0.55 观察窗——模型保持半显、图案纹理立现；
    //     观察 PATTERN_HOLD_MS 后自动补完到终态全量（终态全量红线不破，只是延后到达）。
    var PATTERN_HOLD_MS = 8000;
    var PATTERN_PREVIEW_K = 0.55;
    var _patternHoldTimer = 0;
    function seamlessSwitch() {
        try {
            if (_patternHoldTimer) { clearTimeout(_patternHoldTimer); _patternHoldTimer = 0; }
            if (TL.running) { wakeTick(3000); return; }   // 播放中：水位不动，仅换图案
            var p = (typeof STATE.progress === 'number') ? STATE.progress : 1;
            API.setProgress(p >= 0.99 ? PATTERN_PREVIEW_K : p);
            if (p >= 0.99) {
                _patternHoldTimer = setTimeout(function () {
                    _patternHoldTimer = 0;
                    try {
                        API.setProgress(1);
                        console.log(TAG + ' 图案观察窗结束 → 自动补完到终态全量');
                    } catch (e) { /* fail-soft */ }
                }, PATTERN_HOLD_MS);
            }
        } catch (e) {
            // 钉水位异常 ⇒ 回落旧重播（绝不让切换失败卡死）
            try { replay(); } catch (e2) { /* ignore */ }
        }
    }

    // ★「本族键」白名单：面板按 supports() 决定是否置灰。
    //   真·形状（heart/shape:heart/shape:star）shader 内只能退化成 hash ⇒ 置灰防误导；
    //   其余键映射到模式 0~6 之一（各有确切视觉）⇒ 不置灰。
    //   （WebGL2 回落路线 supports() 另有窄判据：仅 random(0)/radial(2) 两种真效果。）
    var EXACT_KEYS = {
        random: true, noise: true, soft: true,
        sequential: true, file: true, order: true,
        radial: true, ring: true, disc: true, wedge: true, spiral: true, scan: true,
        block: true, grid: true, tile: true, wave: true
    };

    var _mat4a = null, _mat4b = null, _mat4vp = null;   // 懒初始化（依赖引擎全局 Mat4）
    var _centerArr = new Float32Array(3);
    var _zero3 = new Float32Array(3);

    // ════════════════════════════════════════════════════════════════════════
    // 2. WGSL 源串补丁
    // ════════════════════════════════════════════════════════════════════════

    /**
     * ★ 全部自定义 uniform 一律 f32 / vec3f / mat4x4f —— 禁用 u32。
     *   依据（2026-10-12u 实证）：WebGPU 下 JS number → u32 的 uniform 反射写入是最脆的
     *   一环（值可能按 f32 位型写入 ⇒ 恒不等于 1u/2u/3u ⇒ 所有模式都落进 else=random）。
     */
    var UNIFORM_DECL = [
        'uniform wbInvVP: mat4x4f;',
        'uniform wbFxCenter: vec3f;',
        'uniform wbFxOn: f32;',
        'uniform wbRevealK: f32;',
        'uniform wbFxRadius: f32;',
        'uniform wbFxSeed: f32;',
        'uniform wbFxCount: f32;',
        'uniform wbFxMode: f32;',
        // ── v2 新增：尺寸 / 色调通道 ──
        'uniform wbSkelScale: f32;',
        'uniform wbTone: f32;',
        'uniform wbColorMix: f32;',
        'uniform wbDustPx: f32;'
    ].join('\n');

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
        '\t\tlet wbRgb = mix(wbGray, vec3f(output.gaussianColor.rgb), clamp(uniform.wbColorMix, 0.0, 1.0));',
        '\t\tlet wbAlphaK = mix(0.60, 1.0, smoothstep(0.60, 0.95, clamp(uniform.wbSkelScale, 0.0, 1.0)));',
        // ★★ 2026-10-13 修「LOD 模型整屏黑 + 249 条 invalid pipeline」（真机实锤）：
        //   `output.gaussianColor` 是 **half4（f16）**，`.a * wbAlphaK` 是 f16×f32 ——
        //   WGSL 没有 (f16, f32) 的乘法重载 ⇒ 整条 shader 编译失败 ⇒ 材质管线全灭
        //   ⇒ 每帧 SetPipeline/Submit 全部 invalid ⇒ 石头绿植园黑屏。
        //   （编译器只报第一个错：`a * wbAlphaK`；rgb 侧 wbRgb 是 vec3f×f32 合法。）
        //   ⇒ alpha 侧显式 half() 收窄，保证全表达式 f16。
        '\t\toutput.gaussianColor = half4(half3(wbRgb * uniform.wbTone), output.gaussianColor.a * half(wbAlphaK));',
        '\t}',
        '#endif'
    ].join('\n');

    // 注入标记（回读校验用）
    var MARK_GATE = 'wbFxOn';
    var MARK_DUST = 'wbDustPx';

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
            if (STATE._origReg && typeof STATE._origSrc === 'string') {
                if (typeof STATE._origReg.set === 'function') STATE._origReg.set('gsplatHybridVS', STATE._origSrc);
                else STATE._origReg['gsplatHybridVS'] = STATE._origSrc;
            }
        } catch (e) { /* ignore */ }
        STATE.patched = false;
        STATE.reverted = true;
        try {
            for (var i = 0; i < _fxMats.length; i++) {
                try { _fxMats[i].setParameter('wbFxOn', 0); } catch (e2) { /* ignore */ }
            }
        } catch (e3) { /* ignore */ }
        _fxMats.length = 0;
        STATE.renderers = 0;
    }

    /** 编译错误回调：仅当错误代码里带本 mod 的符号时才回滚（避免误伤引擎自身告警） */
    function onShaderCompileError(code, msg) {
        try {
            var ours = !!code && (code.indexOf(MARK_GATE) !== -1 || code.indexOf(MARK_DUST) !== -1);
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
    function patchWgslMaterial(mat, device) {
        if (STATE.patched) return true;
        // ★★ 2026-10-13：编译失败回滚后**永不再注入**。旧版只清 STATE.patched ⇒ 回滚后
        //   下一个材质创建时这里原样重注入同一份坏 WGSL ⇒ 再次编译失败（真机日志实锤：
        //   回滚后又打「✅ 注入完成 v2」）⇒ invalid pipeline 持续刷屏、画面持续黑。
        if (STATE.reverted) return false;
        try {
            var found = findWgslSource(mat, device);
            if (!found) { STATE.reason = 'hybrid-source-not-found'; return false; }
            var reg = found.reg;
            var src = found.src;
            if (src.indexOf(MARK_GATE) !== -1) { STATE.patched = true; return true; }   // 已打过（幂等）

            var anchorU = 'uniform clipToViewZ: vec4f;';
            var anchorG = 'let cornerUV = vec2f(vertex_position.xy);';
            if (src.indexOf(anchorU) === -1) { STATE.reason = 'anchor-missing:clipToViewZ'; return false; }
            if (src.indexOf(anchorG) === -1) { STATE.reason = 'anchor-missing:cornerUV'; return false; }
            if (src.indexOf(DUST_ANCHOR) === -1) { STATE.reason = 'anchor-missing:cornerClipped'; return false; }
            // ★ 锚点唯一性校验（防引擎升级后出现多处同名片段 ⇒ 半截注入 / 重复声明）
            if (src.split(anchorU).length - 1 !== 1) { STATE.reason = 'anchor-ambiguous:clipToViewZ'; return false; }
            if (src.split(anchorG).length - 1 !== 1) { STATE.reason = 'anchor-ambiguous:cornerUV'; return false; }
            if (src.split(DUST_ANCHOR).length - 1 !== 1) { STATE.reason = 'anchor-ambiguous:cornerClipped'; return false; }
            var mColor = src.match(COLOR_ANCHOR_RE);
            if (!mColor) { STATE.reason = 'anchor-missing:ditherNone'; return false; }
            if (src.split(mColor[0]).length - 1 !== 1) { STATE.reason = 'anchor-ambiguous:ditherNone'; return false; }

            var patched = src.replace(anchorU, anchorU + '\n' + UNIFORM_DECL)
                             .replace(anchorG, GATE_SRC + '\n\t' + anchorG)
                             .replace(DUST_ANCHOR, DUST_REPL)
                             .replace(COLOR_ANCHOR_RE, '\n\t#endif\n' + COLOR_SRC + '\n\t$1');

            if (typeof reg.set === 'function') reg.set('gsplatHybridVS', patched);
            else reg['gsplatHybridVS'] = patched;

            // ★★ 回读校验（验收 C）：写入未生效 / 源串不含闸门或收细 ⇒ 如实报 false
            var verify = null;
            try {
                verify = (typeof reg.get === 'function') ? reg.get('gsplatHybridVS') : reg['gsplatHybridVS'];
            } catch (e5) { verify = null; }
            if (typeof verify !== 'string' || verify.indexOf(MARK_GATE) === -1) {
                STATE.reason = 'patch-not-persisted';
                console.warn(TAG + ' ⚠️ WGSL 注入未落盘（回退引擎原生）');
                return false;
            }
            if (verify.indexOf(MARK_DUST) === -1) {
                STATE.reason = 'patch-partial(no-dust)';
                console.warn(TAG + ' ⚠️ WGSL 注入缺收细通道（回退引擎原生）');
                return false;
            }
            // 保存原始串，供编译失败时回滚
            STATE._origReg = reg;
            STATE._origSrc = src;
            STATE.patched = true;
            console.log(TAG + ' ✅ gsplatHybridVS WGSL 注入完成 v2（uniform ×12 + 闸门 + 尘埃收细 + 色调，pass 宏守卫）');
            return true;
        } catch (e) {
            STATE.reason = 'patch-exception:' + (e && e.message);
            console.warn(TAG + ' ⚠️ WGSL 注入失败（回退引擎原生）: ' + (e && e.message));
            return false;
        }
    }

    function patchWgsl(renderer) {
        return patchWgslMaterial(renderer && renderer._material, renderer && renderer.device);
    }

    // ── 已注入的 hybrid 材质注册表（每帧 uniform 推送目标）──────────────────
    var _fxMats = [];
    function registerMaterial(mat) {
        if (!mat || _fxMats.indexOf(mat) !== -1) return;
        _fxMats.push(mat);
        STATE.renderers = _fxMats.length;
        console.log(TAG + ' ✅ octree 特效已激活：材质 #' + _fxMats.length + '（WGSL v2 注入 + 每帧 uniform 推送就绪）');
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
            var dust = running && isFinite(TL.skelScale) ? TL.skelScale : 1;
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
    function pushUniforms(renderer) {
        // ★ v3（2026-10-13）：WGSL 未注入（WebGL2 quad 回落）不再整体早退——
        //   改走 GLSL 四层通道（见 pushGlslFallback），两条路线互斥且各自完整。
        if (!STATE.patched) { pushGlslFallback(renderer); return; }
        try {
            var mat = renderer && renderer._material;
            if (mat) registerMaterial(mat);
            var mats = mat ? [mat] : _fxMats;
            if (!mats.length) return;
            var m4 = (renderer && computeInvVP(renderer)) || computeInvVPFromApp();
            // ★ 2026-10-13 探针：统计 invVP 推送成功率（radial/block 图案依赖它）
            if (m4) STATE.invVPOk = (STATE.invVPOk || 0) + 1;
            else STATE.invVPNull = (STATE.invVPNull || 0) + 1;
            for (var i = 0; i < mats.length; i++) {
                var m = mats[i];
                // ★ 逐个材质容错：已销毁/异常材质自愈剔除，绝不让一个坏材质中断同帧其余推送
                try {
                    m.setParameter('wbFxOn', 1);
                    m.setParameter('wbRevealK', STATE.progress);
                    // ★★ 2026-10-14 防错：位置类模式(2~8) 依赖 wbInvVP 反投影世界坐标。
                    //   若相机矩阵取不到（m4=null ⇒ wbInvVP 为 0 矩阵 ⇒ 世界坐标全 0 ⇒
                    //   revealKey 集体算错 ⇒ 整屏全隐/全显错乱），就地退化成 hash(0)。
                    //   hash 模式不吃世界坐标，零回归。
                    var effMode = STATE.mode;
                    if (!m4 && effMode >= 2) effMode = 0;
                    m.setParameter('wbFxMode', effMode);
                    m.setParameter('wbFxCenter', STATE.center || _zero3);
                    m.setParameter('wbFxRadius', STATE.radius || 1);
                    m.setParameter('wbFxSeed', STATE.seed);
                    m.setParameter('wbFxCount', STATE.count || 1);
                    // ── v2：尺寸 / 色调通道（★ 与 m14 注入式同参）──
                    m.setParameter('wbSkelScale', TL.skelScale);
                    m.setParameter('wbTone', Math.pow(clamp01(TL.tone), 0.4545));   // 线性→gamma 空间
                    m.setParameter('wbColorMix', clamp01(TL.colorMix));
                    m.setParameter('wbDustPx', DUST_PX);
                    if (m4) m.setParameter('wbInvVP', m4.data);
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
                if (!_hasPoster) replay();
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
            for (var _i2 = 0; _i2 * 6 + 5 < bf.length; _i2++) {
                var _b2 = _i2 * 6;
                var _cx2 = (bf[_b2] + bf[_b2 + 3]) * 0.5, _cy2 = (bf[_b2 + 1] + bf[_b2 + 4]) * 0.5, _cz2 = (bf[_b2 + 2] + bf[_b2 + 5]) * 0.5;
                var _ddx = _cx2 - lcx, _ddy = _cy2 - lcy, _ddz = _cz2 - lcz;
                _ds.push(Math.sqrt(_ddx * _ddx + _ddy * _ddy + _ddz * _ddz));
            }
            _ds.sort(function (a, b) { return a - b; });
            var _p85 = _ds.length ? _ds[Math.min(_ds.length - 1, Math.floor(_ds.length * 0.85))] : 0;
            var localRadius = Math.max(_p85 * 1.15, 0.001);

            // ★ 坐标空间对齐：nodeBoundsMinMax 是八叉树**局部(模型)空间**，而 shader 里
            //   `wbInvVP * proj` 反投影出的是**世界坐标** ⇒ 必须变换到世界空间。
            var wc = _centerArr;
            try {
                var wt = inst.placement && inst.placement.node && inst.placement.node.getWorldTransform();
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
            console.log(TAG + ' ✅ octree 包围盒已捕获(世界空间) center=('
                + wc[0].toFixed(2) + ',' + wc[1].toFixed(2) + ',' + wc[2].toFixed(2)
                + ') radius=' + STATE.radius.toFixed(2));
        } catch (e) { /* 包围盒失败只影响 radial/block 精度，不致命 */ }
    }

    function captureCount(inst) {
        try {
            var res = inst && inst.placement && inst.placement.resource;
            var n = res && res.numSplats;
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
     * 由**整体显形水位** k（0~1）反解出四层相位与三个观感系数。
     *   k ≤ SKEL_RATIO ⇒ L1（微尘：收细 + 灰暖染色，tone=1）
     *   k < 1         ⇒ L2（填充：随水位变密 + tone 0.4→1）
     *   k ≥ 1         ⇒ L4（终态：满量、原色、原尺寸）
     */
    function setPhaseFromProgress(k) {
        var p = clamp01(k);
        TL.p = p;
        if (p >= 1) {
            TL.phase = 'L4'; TL.toneP = 1; TL.tone = 1; TL.skelScale = 1; TL.colorMix = 1;
            return;
        }
        if (p <= SKEL_RATIO) {
            TL.phase = 'L1'; TL.toneP = 0; TL.tone = 1;
            TL.skelScale = SKEL_DUST_SCALE; TL.colorMix = DUST_COLOR_TINT;
            return;
        }
        var f = clamp01((p - SKEL_RATIO) / (1 - SKEL_RATIO));
        TL.phase = 'L2';
        TL.toneP = Math.pow(f, TONE_GAMMA);
        TL.tone = toneMinVal() + (1 - toneMinVal()) * TL.toneP;
        TL.skelScale = SKEL_DUST_SCALE + (1 - SKEL_DUST_SCALE) * revealEase(f);
        TL.colorMix = DUST_COLOR_TINT + (1 - DUST_COLOR_TINT) * TL.toneP;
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

            if (!TL.released) {
                // ── L1 微尘平台：钳在 revealK=0.35，直到「最短观赏时长已满足」
                //    且（数据已沉降 或 触到 hold 上限）⇒ 才放行 L2
                if (el < L1_MIN_WATCH_MS || (!dataSettled(ts, c) && el < HOLD_MAX_MS)) {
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
            if (pf >= 1) {
                TL.running = false;
                STATE.playing = false;
                _tail = 6;              // 补几帧，保证 progress=1 的终态帧真的上屏
            } else {
                STATE.playing = true;
            }
            STATE.elapsed = Math.round(el);
            STATE.l1Ms = Math.round(l1);
            STATE.spanMs = Math.round(span);
        } catch (e) {
            if (!STATE.error) STATE.error = 'advance-exception:' + (e && e.message);
        }
    }

    // ── rAF 驱动（静止态主动释放 ⇒ 零常驻开销）──────────────────────────────
    var _tail = 0;          // 播完后补渲染帧数
    var _rafId = 0;         // rAF 句柄（0 = 已释放/静止）
    var _forceUntil = 0;    // 强制出帧截止时刻（验收脚本手动钉水位时用）
    function tick(ts) {
        try { advance(ts); } catch (e) { /* ignore */ }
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
        if (need) _rafId = requestAnimationFrame(tick);
        else _rafId = 0;
    }
    function wakeTick(ms) {
        if (typeof requestAnimationFrame !== 'function') return;
        _forceUntil = Math.max(_forceUntil, Date.now() + (ms === undefined ? 1500 : ms));
        if (!_rafId) _rafId = requestAnimationFrame(tick);
    }

    function replay() {
        TL.running = true;
        TL.t0 = 0;
        TL.released = false;
        TL.lastCount = 0;
        TL.lastCountAt = 0;
        TL.lastFrameAt = 0;
        STATE.progress = 0;
        STATE.playing = true;
        STATE.phase = 'L1';
        STATE.released = false;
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
    function revealNow(reason) {
        if (_posterRevealed) return;
        _posterRevealed = true;
        try {
            var el = document.getElementById('poster');
            if (el) el.style.display = 'none';
            document.documentElement.style.setProperty('--canvas-opacity', '1');
        } catch (e0) { /* ignore */ }
        // ★ v2：撤海报那一刻 = 四层演出的起点（此时粗层已解析 ⇒ 揭开即为微尘画面，不黑屏）
        try { replay(); } catch (e0) { /* ignore */ }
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
    (function posterTakeover() {
        if (!_hasPoster || !_isLodContent) return;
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

    // ── 一次性诊断（8s 后打印注入/渲染状态）─────────────────────────────────
    setTimeout(function () {
        try {
            console.log(TAG + ' [诊断] patched=' + STATE.patched + ' renderers=' + STATE.renderers
                + ' count=' + STATE.count + ' coarseReady=' + STATE.coarseReady
                + ' center=' + (STATE.center ? 'ok' : 'null') + ' mode=' + STATE.modeKey
                + ' phase=' + TL.phase + ' progress=' + Number(STATE.progress).toFixed(3)
                + ' compiledWithFx=' + STATE.compiledWithFx + ' compiledWithoutFx=' + STATE.compiledWithoutFx
                + ' compileErrors=' + STATE.compileErrors
                + ' dir=' + (STATE.directorHooked ? 'ok' : ('no:' + (STATE.directorMiss || '?')))
                + ' app=' + (_fxApp ? 'ok' : 'null')
                + ' gpu=' + (typeof navigator !== 'undefined' && navigator.gpu ? 'yes' : 'no')
                + ' invVP=' + (STATE.invVPOk || 0) + '/' + ((STATE.invVPOk || 0) + (STATE.invVPNull || 0))
                + ' reason=' + (STATE.reason || '-') + ' err=' + (STATE.error || '-'));
        } catch (e) { /* ignore */ }
    }, 8000);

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
        apply: function (key) {
            try {
                if (!this.active) { STATE.error = 'octree-not-active'; return false; }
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
        state: function () {
            try {
                var s = JSON.parse(JSON.stringify(STATE));
                s.phase = TL.phase;
                s.progress = STATE.progress;
                s.released = TL.released;
                s.tone = TL.tone;
                s.toneP = TL.toneP;
                s.skelScale = TL.skelScale;
                s.colorMix = TL.colorMix;
                s.stalls = TL.stalls;
                s.stalledMs = TL.stalledMs;
                s.speed = _speed;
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
            wakeTick(4000);
            return true;
        },
        /** 释放手动锁，四层从头重播 */
        auto: function () { replay(); return true; },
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
                radius: STATE.radius
            };
        }
    };
    window.__wbOctreeFx = API;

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
    function hookOctreeInstance() {
        try {
            if (typeof GSplatOctreeInstance === 'undefined' || !GSplatOctreeInstance.prototype) return false;
            var orig = GSplatOctreeInstance.prototype.updateLod;
            if (typeof orig !== 'function') return false;
            GSplatOctreeInstance.prototype.updateLod = function () {
                try {
                    // ★ v3：记录 assetLoader 引用（revealNow 的解码节流要用）
                    try { if (this.octree && this.octree.assetLoader) _loaderRef = this.octree.assetLoader; } catch (e0l) { /* ignore */ }
                    if (!STATE.center) captureOctreeBounds(this);
                    if (STATE.count < 2) captureCount(this);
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
                            var _fxSrc = (this.prefetchPending !== undefined) ? this : this.octree;
                            var _fxN = ((_fxSrc.pending && _fxSrc.pending.size) || 0)
                                     + ((_fxSrc.prefetchPending && _fxSrc.prefetchPending.size) || 0);
                            if (_fxN > 0) {
                                if (!STATE._sawQueue) STATE._streamStartAt = Date.now();
                                STATE._sawQueue = true;
                            }
                            var _fxLoaded = 0;
                            try { _fxLoaded = (this.octree && this.octree.fileResources && this.octree.fileResources.size) || 0; } catch (e2) { /* ignore */ }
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
                                STATE.coarseReady = true;
                                console.log(TAG + ' ✅ 粗层早揭闩锁（真完成 ' + _doneN + ' 瓦片 ≥' + _need
                                    + (_exOk ? '，全树 ' + STATE._coarseExpect + ' 节点' : '')
                                    + '，renderers=' + STATE.renderers + '）→ 提前揭幕');
                                if (_hasPoster && _isLodContent) revealNow('早揭');
                            }
                            if (STATE._sawQueue && _fxN === 0 && _fxLoaded > 0) {
                                var _fxOk = false;
                                if (STATE.renderers > 0) _fxOk = true;
                                else if (!STATE._drainedSince) STATE._drainedSince = Date.now();
                                else if (Date.now() - STATE._drainedSince > 3000) _fxOk = true;
                                if (_fxOk) {
                                    STATE.coarseReady = true;
                                    console.log(TAG + ' ✅ 粗层就绪闩锁（已解析瓦片=' + _fxLoaded
                                        + '，renderers=' + STATE.renderers
                                        + '，耗时=' + ((Date.now() - (STATE._t0 || Date.now())) / 1000).toFixed(1) + 's）');
                                    // ★ 2026-10-13 事件驱动揭幕：闩锁点直呼 revealNow（引擎 update
                                    //   钩子内执行，不等被饥饿的 interval）——粗层一就绪立刻衔接。
                                    if (_hasPoster && _isLodContent) revealNow('闩锁直揭');
                                }
                            } else {
                                STATE._drainedSince = 0;
                            }
                            // ★ 2026-10-13 事件驱动兜底：流式开始后 20s 仍未闩锁 ⇒ 在本钩子内
                            //   放行（同样的"兜底放行"语义，但从 update 钩子走，免疫 interval 饥饿）。
                            if (!STATE.coarseReady && STATE._sawQueue && STATE._streamStartAt
                                && Date.now() - STATE._streamStartAt > 20000) {
                                STATE.coarseReady = true;   // 放行闩锁（数据闸判定失败，时序兜底）
                                console.warn(TAG + ' ⚠ 流式 20s 未闩锁 ⇒ 钩子内兜底放行');
                                if (_hasPoster && _isLodContent) revealNow('钩子兜底放行');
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
                setStrategy: function (key) {
                    if (typeof key === 'string' && key) STATE.lastKey = key;
                    return { ok: true, strategy: STATE.lastKey };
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
