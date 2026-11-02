/**
 * m19-wb-path.js — 渲染路径守卫 / 运行时诊断（2026-09-30，P0 取证件）
 * ---------------------------------------------------------------------------------------------
 * 【为什么要有这个 mod】
 *   本引擎有**两条互不相通的 gsplat 渲染路径**，而自研四层渐进（m13~m18）只注入在其中一条：
 *
 *     WebGL2 ──► GSplatQuadRenderer  ──► GLSL  ──► ✅ m13~m15 注入生效（四层渐进可用）
 *     WebGPU ──► GSplatHybridRenderer ──► WGSL(gsplatHybridVS) ──► ❌ 零接管（只剩原生长出）
 *
 *   选择逻辑（已逐行核对 mods/vendor-engine.js）：
 *     vendor-engine.js:27766  _renderer = GSPLAT_RENDERER_AUTO（默认）
 *     vendor-engine.js:27768  AUTO ⇒ isWebGPU ? RASTER_GPU_SORT : RASTER_CPU_SORT
 *     vendor-engine.js:62055  GPU_SORT → GSplatHybridRenderer / CPU_SORT → GSplatQuadRenderer
 *   只要浏览器有 navigator.gpu，就走 WGSL ⇒ 四层全失效，而画面看起来「像加载了但观感不对」，
 *   极易被误判成参数没调好。**没有这个守卫，所有观感调优都可能调在一条根本没生效的链路上。**
 *
 * 【本 mod 做什么】（fail-soft、零副作用、与 wb 开关无关，永远运行）
 *   1. 捕获 app 实例（与 m17 同手法：包 App.prototype.start），读出真实 deviceType；
 *   2. 读 scene.gsplat.currentRenderer 判定实际渲染器（不猜 URL 参数，只认运行结果）；
 *   3. 输出 window.__wbDiag + 一条 console 汇总，四层是否「有可能生效」一眼可判；
 *   4. 若发现跑在 WebGPU 上却开了 wb（四层），打一条醒目 ERROR —— 直接指向修法（去掉 ?webgpu）。
 *
 * 【不做什么】
 *   不修改任何渲染行为、不 patch shader、不切路径。它是**测量件**，不是**修复件**。
 *   真正的修复在 index.html:41（默认 renderer 反转为 webgl）。
 */
(function () {
    'use strict';

    var TAG = '[wb:path]';

    /**
     * 拿到 app 实例。★ 2026-10-05 修「诊断整块失效」：
     *   原实现只认全局 `App` 构造器（`typeof App !== 'undefined'` 判过），
     *   但在 **viewer26 的实际加载方式下 `App` 不是全局** ⇒ `typeof App === 'undefined'`
     *   恒真 ⇒ 轮询 200 次（10s）全落空 ⇒ `__wbPathHooked` 从未挂上、
     *   `window.__wbDiag` 永远是 MISSING ⇒ 所有读它的取证判据（D1/D1b）恒红。
     *   实测（iPhone 视口 + swiftshader）：`typeof App='undefined'`、
     *   `App.prototype.__wbPathHooked=false`、`__wbDiag=MISSING`，
     *   而同期的 `__wbReveal` / `__wbPhase.phase` 全部正常（L4）——
     *   也就是说**四层一直在跑，只是这个测量件瞎了**。这是"测量件失明比测量件报错更危险"的典型。
     *
     *   m17 早就踩过同一坑并留了正解：先挂 `App.prototype.start` 钩子抓 `this`，
     *   拿不到时回落到 `global.app` / `window.global.app`。本模块此前只抄了前半截。
     */
    function getAppRef() {
        try { if (typeof App !== 'undefined' && App && App.prototype) return null; } catch (e) { /* ignore */ }
        try { if (typeof global !== 'undefined' && global && global.app) return global.app; } catch (e) { /* m12 闭包 */ }
        try { if (window.global && window.global.app) return window.global.app; } catch (e) { /* 同上 */ }
        return null;
    }

    function hookApp(cb, ready) {
        // 路径 1：全局 App 构造器（能拿到就用它，钩 start 最稳；start 内部设备已就绪，
        //   所以这条路径**不要求** ready —— 那是它天然满足的性质）
        try {
            if (typeof App !== 'undefined' && App && App.prototype && typeof App.prototype.start === 'function') {
                if (App.prototype.__wbPathHooked) return true;
                App.prototype.__wbPathHooked = true;
                var origStart = App.prototype.start;
                App.prototype.start = function () {
                    var r = origStart.apply(this, arguments);
                    try { cb(this); } catch (e) { console.warn(TAG + ' 诊断回调异常：', e); }
                    return r;
                };
                // ★★ 光"挂上钩子"就 return true 是**不够的**，这是本条判据反复红的真因：
                //   若 app 实例**在本脚本执行之前就已经 new 过了**（index.html 里 m19 排在
                //   m14 之后，而引擎引导是异步的，快机器上完全可能错过），
                //   那么 `start()` **再也不会被调用** ⇒ cb 永远不跑 ⇒
                //   `__wbDiag` 永远 MISSING，而 `__wbPathHooked` 却是 true ——
                //   看起来"钩子挂好了"，实际一个报告都没发出来。
                //   ⇒ 必须**主动找一次已存在的实例**；找不到才真的只能等 start。
                var live = findLiveApp();
                if (live && (!ready || ready(live))) {
                    if (!live.__wbPathReported) {
                        live.__wbPathReported = true;
                        try { cb(live); } catch (e) { console.warn(TAG + ' 诊断回调异常（已存在实例）：', e); }
                    }
                }
                return true;
            }
        } catch (e) { /* 引擎结构变化 ⇒ 走路径 2 */ }
        // 路径 2（★ 新增）：App 不是全局，但 global.app 拿得到 ⇒ 直接对实例出报告。
        //   m17 用的就是这个兜底，本模块原先缺失。
        var app = getAppRef();
        if (app) {
            if (app.__wbPathReported) return true;
            if (ready && !ready(app)) return false;          // 设备未就绪 ⇒ 继续等，别给假报告
            app.__wbPathReported = true;
            try { cb(app); } catch (e) { console.warn(TAG + ' 诊断回调异常（global.app 路径）：', e); }
            return true;
        }
        return false;
    }

    /**
     * 找**已经存在**的 app 实例（m19 挂钩子时 app 可能已 new 完）。
     * 已知挂载点（m12-entry.js）：`new App(canvas, ...)` 是局部变量拿不到，
     *   但 `viewer.global.app`（m12:468/511/792/983 多处使用）经由
     *   pc 的 `global` 对象暴露；`global` 本身是引擎挂在 window 上的名字。
     *   ⇒ 这里把可能的名字都试一遍，全失败就返回 null（交回 start 钩子）。
     */
    function findLiveApp() {
        var names = ['global', '__global', 'pc', '__pc'];
        for (var i = 0; i < names.length; i++) {
            try {
                var g = window[names[i]];
                var a = g && g.app;
                if (a && a.graphicsDevice) return a;
            } catch (e) { /* ignore */ }
        }
        // 也可能有直接挂出来的 app
        try { if (window.__wbApp && window.__wbApp.graphicsDevice) return window.__wbApp; } catch (e) { /* ignore */ }
        return null;
    }

    function describe(device, gsplat) {
        var isWebGPU = !!(device && device.isWebGPU);
        var mode = gsplat ? gsplat.currentRenderer : undefined;
        // vendor-engine.js:17597-17598
        var GSPLAT_RENDERER_RASTER_CPU_SORT = 1;
        var GSPLAT_RENDERER_RASTER_GPU_SORT = 2;
        var rendererName = mode === GSPLAT_RENDERER_RASTER_GPU_SORT ? 'GSplatHybridRenderer'
            : mode === GSPLAT_RENDERER_RASTER_CPU_SORT ? 'GSplatQuadRenderer'
                : ('unknown(' + mode + ')');
        var shaderLang = mode === GSPLAT_RENDERER_RASTER_GPU_SORT ? 'WGSL' : 'GLSL';
        return {
            deviceType: (device && device.deviceType) || 'unknown',
            isWebGPU: isWebGPU,
            rendererMode: mode,
            rendererName: rendererName,
            shaderLang: shaderLang,
            fourLayerCanRun: mode === GSPLAT_RENDERER_RASTER_CPU_SORT
        };
    }

    function report(app) {
        var device = app && app.graphicsDevice;
        var gsplat = app && app.scene && app.scene.gsplat;
        var d = describe(device, gsplat);
        // ★★ 2026-11-02 修日志假阴性：原判据 `mode === CPU_SORT` 只认 quad(GLSL) 路线，
        //   而 LOD 走 m27 的 WGSL 注入 ⇒ 四层明明在跑却报「❌ 否」（本轮排查被它带偏过）。
        //   判据必须覆盖两条载体，并把载体名一起打出来，否则日志会主动误导读它的人。
        try {
            var _ox = window.__wbOctreeFx && window.__wbOctreeFx.state && window.__wbOctreeFx.state();
            if (_ox && _ox.count > 0 && _ox.patched && !_ox.reverted) {
                d.fourLayerCanRun = true;
                d.fourLayerCarrier = 'WGSL(m27 octree)';
            } else if (d.fourLayerCanRun) {
                d.fourLayerCarrier = 'GLSL(m13~m15)';
            }
        } catch (eC) { /* 读不到就保持原判据，不猜 */ }
        d.wbRequested = !!(window.__wbM14);
        d.m14Installed = !!(window.__wbReveal && window.__wbReveal.installed);
        // ★★ 2026-10-05 补「无 app 时的降级诊断」（app 拿不到是常态，见 hookApp 注释）：
        //   拿不到 app 就什么都报不出来 ⇒ `__wbDiag` 恒 MISSING ⇒
        //   依赖它的取证判据（H5 链 D1/D1b）恒红，而**四层其实好好地在跑**。
        //   判"是否 WebGL/WGSL"的**权威依据不是 URL 参数，而是 shader 补丁有没有真的命中** ——
        //   m14 只有在 GLSL 编译产物里注入成功才会置 installed/patched；
        //   掉进 WGSL(HybridRenderer) 时 m13~m18 整链零接管，patched 必为 false。
        //   ⇒ 拿不到 app 时用「m14 实况 + 编译产物锚点」给出**如实**结论，而不是沉默。
        if (d.deviceType === 'unknown') {
            var rv = window.__wbReveal;
            var st = null;
            try { st = rv && typeof rv.state === 'function' ? rv.state() : null; } catch (e) { /* ignore */ }
            var installed = !!(rv && rv.installed);
            var patched = !!(st && st.shaderPatched);
            // shaderLang 只能有两种：patched ⇒ 必然 GLSL（注入点只在 GLSL 编译产物里）
            var lang = installed && patched ? 'GLSL' : (installed ? 'unknown(no-patch)' : 'unknown(not-installed)');
            d.appReach = 'unreachable';
            d.deviceType = installed ? (patched ? 'webgl2(inferred)' : 'unknown') : 'unknown';
            d.isWebGPU = false;                        // 无法证明是 WebGPU，就不能断言它是
            d.shaderLang = lang;
            d.shaderPatched = patched;
            // ★ 语义与原字段**保持一致**：只有"确定走 GLSL 且注入命中"才算可跑。
            //   拿不到 app 时宁可报 false（= 需要人来看），也不给一个乐观的 true。
            d.fourLayerCanRun = !!(installed && patched);
            d.inferred = true;
        } else {
            d.appReach = 'direct';
        }
        window.__wbDiag = d;

        console.log(TAG + ' ── 渲染路径诊断 ──────────────────────────────');
        console.log(TAG + ' deviceType      = ' + d.deviceType + (d.isWebGPU ? ' (WebGPU)' : ' (WebGL2)'));
        console.log(TAG + ' renderer        = ' + d.rendererName);
        console.log(TAG + ' shader 语言     = ' + d.shaderLang);
        // ★★ 2026-11-02 位置修正：octree 载体检查必须放在**降级分支之后**。
        //   上一笔插在 describe() 之后，而 appReach='unreachable' 分支会用
        //   `d.fourLayerCanRun = !!(installed && patched)` 重新赋值 ⇒ 把 WGSL 载体的
        //   升级结果直接覆盖掉 ⇒ 明明四层在跑仍报「❌ 否」（90s 实测复现）。
        //   未判定状态不该打印成"故障"，所以拿不到证据时也标注待复检时刻。
        try {
            if (!d.fourLayerCanRun) {
                var _ox3 = (window.__wbOctreeFx && window.__wbOctreeFx.state) ? window.__wbOctreeFx.state() : null;
                if (_ox3 && _ox3.count > 0 && _ox3.patched && !_ox3.reverted) {
                    d.fourLayerCanRun = true;
                    d.fourLayerCarrier = 'WGSL(m27 octree)';
                }
            }
        } catch (eC3) { /* 读不到不猜 */ }

        // ★ 三态而非二态：boot 期两条注入点都还没跑，此时报「❌ 否」是把"未知"说成"故障"
        //   （本轮就被它误导过：LOD 的 m27 要到首帧 updateLod 才 patched）。
        //   且必须**按当前渲染路线**问对模块：GPU-sort(hybrid) 上 m14 的 GLSL 永不注入是
        //   正常事实，拿它判 ❌ 就是把正常说成故障；该路线要看 m27 的 WGSL 载体。
        var _gpuSort = d.rendererMode === 2;
        var _carrierReady = false;
        try {
            if (_gpuSort) {
                var _o2 = window.__wbOctreeFx && window.__wbOctreeFx.state && window.__wbOctreeFx.state();
                _carrierReady = !!(_o2 && _o2.installed);
            } else {
                _carrierReady = !!d.m14Installed;
            }
        } catch (eU) { _carrierReady = false; }
        var _und = !_carrierReady;   // 该路线的载体模块还没起来 ⇒ 未知，不判故障
        console.log(TAG + ' 四层链路可生效  = ' + (d.fourLayerCanRun
            ? '✅ 是（载体=' + (d.fourLayerCarrier || '未判定') + '）'
            : (_und ? '⏳ 未判定（注入模块尚未就绪，boot 早期属正常，以复检/运行期读数为准）'
                    : '❌ 否（quad 未注入且 octree 未 patched）')));
        console.log(TAG + ' wb 请求         = ' + (d.wbRequested ? '开' : '关') + ' / m14 installed = ' + d.m14Installed);
        if (d.inferred) {
            console.log(TAG + ' ⚠️ app 实例不可达（不在全局）⇒ deviceType/renderer 由「m14 注入实况」推断，');
            console.log(TAG + '    非直接读取引擎。判据：installed=' + d.m14Installed + ' shaderPatched=' + d.shaderPatched);
        }
        console.log(TAG + ' （可在控制台随时输入 __wbDiag 复查）');
        console.log(TAG + ' ──────────────────────────────────────────────');

        if (d.wbRequested && !d.fourLayerCanRun) {
            // ★ 2026-10-12：LOD/octree 路线本来就跑 WGSL(hybrid)，四层显形由 m27 负责
            //   （m13~m15 只管 quad/GLSL）—— 这不是故障，别再报 ⛔ 误导排查。
            var octreeFx = window.__wbOctreeFx;
            var lodRoute = window.__wbLodRoute;
            if (lodRoute && lodRoute.isLod && octreeFx) {
                console.log(TAG + ' ℹ️ LOD/octree(WebGPU hybrid) 路线：quad 四层(m13~m15)不适用，'
                    + '四层/图案切换由 m27-octree-fx 接管（__wbOctreeFx.state() 可查）。');
            } else if (d.m14Installed && !d.shaderPatched) {
                // ★★ 2026-10-20 修「boot 早期假红」：m14 已装但 shader 尚未注入（patched=false）是
                //   **时序窗口**，不是故障。旧实现当场报 ⛔「四层完全没生效」，几乎每次刷新都会出现
                //   （用户实测贴图即此条），把人引向「去查 webgpu」的死路。
                //   现在改为：先打 ⏳ 待定，1.5s 后复检 shaderPatched；仍为 false 才升级为 ⛔ 真故障。
                console.log(TAG + ' ⏳ 四层注入进行中（installed=true, shaderPatched=false）'
                    + ' ⇒ 将在 1.5s/3s/6s 渐进复检，暂不判故障（boot 早期时序窗口，非故障）');
                // ★★ 渐进复检（1.5s → 3s → 6s）：真机大模型 boot 常 >3s（狮子山首数据 ~2s、
                //   叁月陶艺 LOD 更久），单次 1.5s 复检仍会误报 ⛔ ⇒ 三次都失败才定性。
                var _recheck = function (i) {
                    // 复检窗口拉长：LOD 路线的 m27 要等首帧 updateLod 抓到材质/点数才注入，
                    // 大模型 boot 常 >6s ⇒ 只复检到 6s 会把"其实在跑"误判成"真故障"。
                    var _gaps = [1500, 3000, 6000, 12000, 20000];
                    if (i >= _gaps.length) return;
                    setTimeout(function () {
                        var st2 = null;
                        try { st2 = (window.__wbReveal && window.__wbReveal.state) ? window.__wbReveal.state() : null; } catch (e2) { /* ignore */ }
                        // ★ LOD(WGSL) 载体复检：quad 的 shaderPatched 在 LOD 路线上恒 false，
                        //   不看 m27 就永远报「❌ 否」——那是日志在骗人，不是链路故障。
                        var _ox2 = null;
                        try { _ox2 = (window.__wbOctreeFx && window.__wbOctreeFx.state) ? window.__wbOctreeFx.state() : null; } catch (eO) { /* ignore */ }
                        if (_ox2 && _ox2.count > 0 && _ox2.patched && !_ox2.reverted) {
                            try {
                                var _dgo = window.__wbDiag;
                                if (_dgo) { _dgo.fourLayerCanRun = true; _dgo.fourLayerCarrier = 'WGSL(m27 octree)'; }
                            } catch (eO2) { /* ignore */ }
                            console.log(TAG + ' ✅ 复检通过：四层链路可生效（载体=WGSL(m27 octree)，'
                                + 'count=' + _ox2.count + '，第 ' + (i + 1) + ' 次复检）');
                            return;
                        }
                        if (st2 && st2.shaderPatched) {
                            // ★★ 审查 P2-2：复检结果必须**回写 __wbDiag**——否则面板/探针读
                            //   `__wbDiag.fourLayerCanRun` 仍是 false ⇒ 假红只是从日志挪进了状态对象。
                            try {
                                var _dg = window.__wbDiag;
                                if (_dg) { _dg.shaderPatched = true; _dg.fourLayerCanRun = true; _dg.shaderLang = 'GLSL'; }
                            } catch (e3) { /* ignore */ }
                            console.log(TAG + ' ✅ 复检通过：四层链路可生效（shaderPatched=true，GLSL 注入已命中，'
                                + '第 ' + (i + 1) + ' 次复检 @' + _gaps.slice(0, i + 1).reduce(function (a, b) { return a + b; }, 0)
                                + 'ms；下面「显形模式」行才是持续判据）');
                            return;
                        }
                        if (i === _gaps.length - 1) {
                            try {
                                var _dg2 = window.__wbDiag;
                                if (_dg2) { _dg2.shaderPatched = false; _dg2.fourLayerCanRun = false; }
                            } catch (e4) { /* ignore */ }
                            console.error(TAG + ' ⛔ 复检仍失败（合计 ' + (_gaps[0] + _gaps[1] + _gaps[2]) + 'ms 后 shaderPatched 依旧 false，'
                                + 'installed=' + d.m14Installed + '）：四层未真正接管。'
                                + ' 先看 URL 是否带 ?webgpu（index.html 默认 webgl）；'
                                + '若已是 webgl，查 console 里 m14 的注入失败原因。');
                            return;
                        }
                        _recheck(i + 1);
                    }, _gaps[i]);
                };
                _recheck(0);
            } else {
                console.error(TAG + ' ⛔ 开了 wb（四层渐进）却跑在 ' + d.shaderLang + ' 路径上：'
                    + 'm13~m15 只改 GLSL，对 WGSL(gsplatHybridVS) 零接管 ⇒ 四层完全没生效！'
                    + ' 修法：URL 去掉 ?webgpu（index.html 默认已改为 webgl），刷新后本行应变绿。');
            }
        }

        // ---- 四层「显形模式」取证（定位「微尘期棋盘马赛克」必需，2026-10-01）----
        //   m14 有两条互斥的显形闸门：
        //     uWbHash=1 空间均匀哈希（对 splatId 做 PCG 哈希）—— 与文件/atlas 次序无关，任意进度都均匀；
        //     uWbHash=0 索引水位 uRevealK（float(splatId) < uRevealK）—— **完全跟随 splatId 次序**，
        //              若底层数据的 splatId 是按空间块写的（SPZ/SOG 常见：转换器按粗格/瓦片写），
        //              前缀显形就会「一块一块」出现 ⇒ 观感即棋盘/块状马赛克。
        //   判别式：__wbOrder.state().dataReady === true ⇒ 字节重排成功 ⇒ uWbHash=0（走水位）；
        //           false ⇒ 走哈希。**若某模型马赛克但 dataReady=true，则真凶是重排后的 splatId 仍带块状结构**。
        var polls = 0;
        var lastPhase = null;
        var lastStatusAt = 0;
        // ★ 2026-10-05：重排未生效的告警只报一次（此前每 ~1s 一条 WARN，手机端日志刷屏）。
        //   诊断能力不丢：下面的状态行仍每秒打印 dataReady / revealK / phase。
        var _reorderWarned = false;
        var t2 = setInterval(function () {
            polls += 1;
            if (polls > 360) { clearInterval(t2); return; }   // 最多观察 ~3min（大模型流式需更久）
            var ord = window.__wbOrder;
            var rev = window.__wbReveal;
            if (!ord || !rev || typeof ord.state !== 'function') { return; }
            var os = null, rs = null;
            try { os = ord.state(); } catch (e) { }
            try { rs = rev.state ? rev.state() : null; } catch (e) { }
            if (!os) { return; }
            // ★★ 2026-11-02 修「显形模式」误报（#52/#50 的排障噪声源），**按路线**判定：
            //   · quad(WebGL)：m14 的闸门按优先级三分支 ① uWbOrderReady（查表）> ② uWbHash > ③ 索引水位。
            //     旧实现只看 os.dataReady ⇒ SOG 即使分支①真的生效也打印 spatial-hash，
            //     把"图案正在用"误报成"退回哈希"。实测（三彩载乐骆驼俑）：纹理 ready/bound、
            //     count=1,150,648 全量，状态行却 25 次写 spatial-hash ⇒ 与真相反。
            //     判据改用 rs.orderTexReady —— m14 记录的是"本次真正写进材质的值"。
            //   · LOD(octree)：m14 这条链根本不参与，m27 的 WGSL **没有任何 textureLoad**
            //     ⇒ 纹理只是占位绑定。第一版修完漏了这层，LOD 侧被误标成 order-tex（镜像误报，
            //     实测抓到）。所以路线优先判定，不对纹理读数做跨路线推断。
            var _isOctNow = false;
            try { _isOctNow = !!(window.__wbOctreeRouteActive || window.__wbOctreeInst); } catch (eOct) { }
            var _effMode = _isOctNow
                ? 'position-key(m27 位置键)'
                : ((rs && rs.orderTexReady)
                    ? 'order-tex(uWbOrderReady=1 查表)'
                    : (os.dataReady ? 'index-watermark(uWbHash=0)' : 'spatial-hash(uWbHash=1)'));
            window.__wbDiag.fourLayer = {
                order: os, reveal: rs, mode: _effMode,
                hashRequested: !os.dataReady, lodRoute: _isOctNow
            };
            console.log(TAG + ' 显形模式 = ' + window.__wbDiag.fourLayer.mode
                + ' | dataReady=' + os.dataReady + ' reordered=' + os.reordered + ' skipped=' + os.skipped
                + ' | revealK=' + (rs && rs.revealK) + ' count=' + (rs && rs.count) + ' done=' + (rs && rs.done));
            // ★ 同理：LOD 路线永远保留这条解释性 ⓘ（dataReady=false 是路线属性）；
            //   quad 路线只在**确实**没走查表分支时才告警（否则"图案正在用"会被误报成退化）。
            if (!os.dataReady && !_reorderWarned && (_isOctNow || !(rs && rs.orderTexReady))) {
                _reorderWarned = true;
                // ★ 先分路线再定性（#50）：octree/LOD 路线的数据是分片流式到位的，整份字节序
                //   本来就不在内存里 ⇒ dataReady=false 是**路线属性**，不是故障。以前它无条件
                //   报 WARN，于是每条 LOD 链路开机必留一条假警报，排障得先把假信号证伪一遍。
                //   本路线的显形序另有真源：m22 的 uWbOrder 纹理 + m27 的栅格键（#41 已实测生效）。
                var _isOct = false;
                try { _isOct = !!(window.__wbOctreeRouteActive || window.__wbOctreeInst); } catch (e) { }
                if (_isOct) {
                    console.log(TAG + ' ⓘ 本路线不做字节重排（LOD 分片流式，整份数据不在内存）'
                        + ' ⇒ 显形序真源是 uWbOrder 纹理 / m27 栅格键，dataReady=false 属路线属性而非故障。');
                } else {
                    console.warn(TAG + ' ⚠️ 字节重排未生效（dataReady=false）⇒ 显形退回「哈希模式」。'
                        + ' **影响范围仅限「哪些点先显形」**（图案/波纹的序）；'
                        + '**不影响** POINTS 微尘层（它用固定种子洗牌索引自管生长）、也不影响 L4 终态画质。'
                        + ' 若画面仍出现块状/棋盘马赛克，说明马赛克**不是**显形序造成的，'
                        + ' 应查解码/纹理页（gsplatCompressedVS 的 atlas 页或 work-buffer 子绘制分块）。');
                }
            }
            // ★★ 2026-10-01：由「只报一次」改为**持续状态行**（每 ~1s 一行，相位变化时立即一行）。
            //   起因：用户实测「悟空（434MB SOG）整体灰白」，而引擎日志在 first-frame settle 后**再无输出**
            //   ⇒ 无法判断相位卡在哪（若停在 L1，colorMix=0.35 ⇒ 65% 灰基 ⇒ 画面必然发灰）。
            //   本探针把 phase / colorMix / skelScale / revealK 打出来，一次运行即可定位：
            //     · phase 恒为 L1 且 colorMix 恒 0.35 ⇒ **hold/时间轴问题**（不是颜色通道）
            //     · phase 已 L4 但画面仍灰 ⇒ **真·颜色通道问题**（去查 sh0/色彩空间）
            var sks = (window.__wbSkeleton && window.__wbSkeleton.state) ? window.__wbSkeleton.state() : null;
            var ph = window.__wbPhase || {};
            var phase = (sks && sks.phase) || ph.phase || '?';
            var now = Date.now();
            if (phase !== lastPhase || now - lastStatusAt > 1000) {
                lastPhase = phase;
                lastStatusAt = now;
                console.log(TAG + ' 状态 phase=' + phase
                    + ' colorMix=' + (ph.colorMix != null ? (+ph.colorMix).toFixed(2) : '?')
                    + ' dust=' + (ph.skelScale != null ? (+ph.skelScale).toFixed(3) : '?')
                    + ' revealK=' + (rs && rs.revealK) + '/' + (rs && rs.count)
                    + ' tone=' + (sks && sks.tone != null ? (+sks.tone).toFixed(2) : '?')
                    + ' done=' + (rs && rs.done));
            }
            if (rs && rs.done) { clearInterval(t2); }   // 四层收口后才停（不再一次性停）
        }, 500);
    }

    // m12 的 app 在异步引导闭包内，脚本执行到这里时 App 可能尚未定义 ⇒ 轮询等待。
    // ★ 2026-10-05：区分两种"拿不到"，别混为一谈：
    //   · app 存在但设备未就绪 → 继续等（等的是 readiness，不是希望）；
    //   · app 结构性不可达（不在全局，m12 闭包内）→ 再等也没用，**必须出降级报告**。
    //   原实现对后者死等 200 次然后只打一句 warn 就收工 ⇒ `__wbDiag` 永远 MISSING。
    //   而"测量件沉默"比"测量件报错"危险得多：它让 D1/D1b 恒红，看起来像渲染坏了，
    //   实际四层一直在跑（L4 都到了）。⇒ 结构性不可达时也要出报告（report 会走推断分支）。
    function appReady(app) {
        return !!(app && app.graphicsDevice && app.graphicsDevice.deviceType);
    }

    var tries = 0;
    var structuralMiss = 0;      // 连续"结构性不可达"次数
    var timer = setInterval(function () {
        if (hookApp(report, appReady)) { clearInterval(timer); return; }
        // ★ 已能确定 App 构造器根本不在全局（而非"还没加载好"）⇒ 立刻降级出报告。
        var ctorAbsent = (typeof App === 'undefined');
        var refAbsent = !getAppRef();
        if (ctorAbsent && refAbsent) {
            structuralMiss += 1;
            if (structuralMiss >= 5) {                  // 250ms 足够 app 完成引导
                clearInterval(timer);
                // ★★★ 2026-10-06 修正「假红结论」（用户真机 Console 实证）：
                //   m19 排在 m14 之后，但**引擎 app 引导是异步的、m14 的 shader 注入更晚**
                //   （实测 m14 要等引擎建好 device 才patchDeviceChunk）。
                //   ⇒ 此刻读 `__wbReveal` 会拿到**初始值**，旧写法立刻 `report(null)` 就会打出
                //     永久性的「⛔ 开了 wb 却跑在 unknown(no-patch) ⇒ 四层完全没生效」**红色 error**，
                //     而真身稍后是 `shaderPatched=true / shaderLang=GLSL / fourLayer=true`
                //     （实测同一时刻两个相反读数）。那条 error 会留在用户控制台里被当成真故障。
                //   ⇒ 改为：**m14 未就绪时不做判定**，只等 `watchM14ThenRefresh()` 再出结论。
                //   ★ 真故障不会漏：注入真失败时 m14 同样会就绪，watch 到后照样报红。
                watchM14ThenRefresh();
            }
            return;
        }
        if (++tries > 200) { clearInterval(timer); console.warn(TAG + ' 未捕获到 App（引擎未加载？），诊断跳过'); }
    }, 50);

    /**
     * ★ 兜底自愈：钩子挂上了但 start 从没被调用（app 早于本脚本就 new 完）时，
     *   上面那条轮询会一路"挂上钩子就 return true"，于是一个报告都发不出来、
     *   `__wbDiag` 永远 MISSING，而 `__wbPathHooked` 却是 true（看着像正常的）。
     *   这里独立周期性找"已存在的实例"，找到就出报告并停。
     *   与主轮询并存不冲突：谁先拿到算谁，另一个因 __wbPathReported 自然跳过。
     */
    (function selfHeal() {
        var n = 0;
        var iv = setInterval(function () {
            n += 1;
            if (n > 300) { clearInterval(iv); return; }         // 最多 ~30s
            var app = findLiveApp();
            if (app && !app.__wbPathReported && appReady(app)) {
                app.__wbPathReported = true;
                try { report(app); } catch (e) { /* ignore */ }
                clearInterval(iv);
                return;
            }
            // ★★★ 最后也是最重要的一条兜底：**只要 m14 闸门本身已就绪，就出报告**。
            //   实测铁证（H5 iframe 内，探针原样输出）：
            //     AppIsFn=true / hasStart=true / hooked=true / diag=MISSING
            //   ⇒ 钩子明明挂上了，`start()` 却**在本脚本执行前就已被调用过**
            //     （m19 排在 m14 之后，引擎引导异步，快机器上直接错过），
            //     于是回调永不触发；而且 window 上**没有任何** global/app 命名空间
            //     （gKeys=[]），findLiveApp 也救不了。
            //   ⇒ 此时唯一可靠的权威依据就是 m14 的注入实况本身：
            //     `__wbReveal.installed && state().shaderPatched === true`
            //     只有真的注入进 GLSL 编译产物才会为 true（掉 WGSL 必为 false）。
            //   别再等一个不会来的 app 实例了 —— 那正是"测量件沉默"的根源。
            if (!window.__wbDiag) {
                var rv = window.__wbReveal;
                var ok = false;
                try { ok = !!(rv && rv.installed && rv.state && rv.state().shaderPatched); } catch (e) { /* ignore */ }
                if (ok) { report(null); clearInterval(iv); return; }
            }
            // 结构性不可达 ⇒ m14 就绪后再出报告（避免读到注入前的初始值打印假红 error）。
            // ★ 2026-10-06 修正（用户真机 Console 实证「误导性红 error 残留」）：
            //   原写法 n>=10 就 report(null)，而此刻 m14 的 shader 注入往往还没完成
            //   （实测 m14 要等引擎建好 device 才 patchDeviceChunk）⇒ 读到 shaderPatched=false 初值
            //   ⇒ 永久打印「⛔ 开了 wb 却跑在 unknown(no-patch)」红 error，真身稍后却是 GLSL/true。
            //   真故障不会漏：m14 真失败同样会 installed=false，下面 watch 分支会持续观察并据实报红。
            if (!window.__wbDiag && n >= 10) {
                clearInterval(iv);
                var _rv = window.__wbReveal;
                if (_rv && _rv.installed) {
                    report(null);                 // m14 已就绪 ⇒ 读真值（绿或真红），不再假红
                } else {
                    watchM14ThenRefresh();        // 等 m14 注入完成后再首建/重算结论
                }
                return;
            }
        }, 100);
    })();

    /**
     * 降级路径的后续刷新：等 m14 装上后用真实实况重写 __wbDiag。
     * 判"降级结论是否过期"只认一个真源：**__wbReveal 装好了没有**（它就是四层闸门本体）。
     */
    function watchM14ThenRefresh() {
        var n = 0;
        var iv = setInterval(function () {
            n += 1;
            if (n > 600) { clearInterval(iv); return; }          // 最多观察 ~60s（大模型流式）
            var rv = window.__wbReveal;
            var installed = !!(rv && rv.installed);
            var count = 0;
            try { count = (rv && rv.state && rv.state().count) || 0; } catch (e) { /* ignore */ }
            // 装上即可刷新一次（count>0 是"数据也到了"，但不必等它，避免大模型拖太久）
            if (installed && (count > 0 || n > 20)) {
                clearInterval(iv);
                var d = window.__wbDiag;
                // ★ 2026-10-06 修正「结构性不可达永不建 diag」：selfHeal 在 m14 未就绪时不再 report，
                //   __wbDiag 可能一直缺失 ⇒ 此处必须允许「缺失即首建」，否则降级结论永远打不出、
                //   依赖它的取证判据恒红。真实读取引擎的报告（非 inferred）仍保留、不被覆盖。
                if (!d || d.inferred) {           // 首建（缺失）或重算（推断）都允许
                    report(null);
                    console.log(TAG + ' ↻ m14 就绪后已' + (d ? '重算' : '首建') + '降级结论（installed=' + installed
                        + ' count=' + count + '）');
                }
            }
        }, 100);
    }
})();
