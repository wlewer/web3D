/**
 * m31-wb-points.js —— 微尘颗粒点云层（**引擎自带点渲染样式**开关）
 *
 * ══ 为什么要有这个模块 ══════════════════════════════════════════════════
 *   demo（`/test/spark-lod-demo` ← 产品级共享模块 `pointCloudSkeleton.ts`）那种
 *   「微尘颗粒均匀点云 → 逐渐写实」的观感，本质来自**渲染原语**：
 *     点片 = 各自独立的硬点，写深度、彼此不 alpha 混合 ⇒ 点再密也保留暗隙。
 *   引擎侧 L1/L2 现状是「把**真高斯**缩到 wbDepth × 0.0027」+ DUST_CLIP 硬化；
 *   软高斯的**混合叠层**是 primitive 固有行为 ⇒ 高密度模型填充后段仍叠成白膜。
 *
 * ══ 本模块形态（重要）═══════════════════════════════════════════════════
 * ══ 闭环调用链总览（2026-10-21 端到端审查，改任意一环先读规范 §6.6）═════════════
 *   打开模型 → m10 暴露 __wbCenters(+gsplatData) → m15 四层时间轴 __wbPhase
 *     → m31 生长(prim.count) + 显色(uColorMix) + 凝结(prim.base=e·count)
 *     → m14 让位闸 overrideRevealK(base·e) → L4 放行原水位（逐位红线）
 *   图案序唯一生成处 = m22 mixRank()（attach/rebuild 两条路径都必须写回 __wbOrderTexRanks）
 *   切换图案 = m24 → __wbPattern.setStrategy → m22 rebuild → m15 replay(fillFrom=0)
 *     → m31 reorderLayer(新序) → 从 L1 按新图案重演
 *   LOD 路线：m27 也调 _pts.sync，但无 CPU centers ⇒ 本层 fail-soft（有据，非缺陷）
 * ════════════════════════════════════════════════════════════════════════════
 *   ① **solid 槽位 [0] 上写 PRIMITIVE_POINTS 图元**：引擎 `device.draw(mesh.primitive[renderStyle])`
 *      取 renderStyle=0（SOLID）槽（vendor-engine:24505）；`primitive[2]` 只有
 *      `prepareRenderState(RENDERSTYLE_POINTS)` 才创建（vendor-engine:18618）⇒ 本层**自存
 *      primitive 引用逐帧写 count**，禁按槽位号回读（曾致「恒 0 点假绿」，P0-4）。
 *   ② **不复制几何**：centers 一次性入 VertexBuffer（每点 12B）+ 洗牌索引 4B/点，
 *      每帧 O(1) 推进 count ⇒ 零二次解码；L4 后停画（count=0）但显存保留供图案重播。
 *   ③ **单一真源**：读 window.__wbPhase（m15）驱动相位；不自建时钟、不改演出时长（红线）。
 *   ④ **fail-soft**：任一步失败 ⇒ 层停用，回退既有四刀观感；绝不黑屏、绝不抛错到渲染线程。
 *   ⑤ **默认关闭**（安全默认、上线零回归）：`?wbpts=1`（接管）/ `?wbpts=2`（排障：不让位）。
 */
(function () {
    'use strict';

    var TAG = '[wb:points]';

    // ═══════════════════════════════════════════════════════════════════════
    // 1. 运维调参面（唯一入口；安全域 + 坏值自愈）
    // ═══════════════════════════════════════════════════════════════════════
    var TUNING_DEFAULTS = {
        // ★★ 2026-10-20 用户令「颗粒不要比 demo 粗，直接同比例」：2.5 → **1.3**
        //   （= demo 蝴蝶帧面板读数 maxPx=1.3/minPx=1.3，密度收细后的有效值）。
        //   ⚠ demo 存在两个矛盾读数：面板 1.3 vs `__wbCov.dotPx=2.5`（渲染真值待真机裁决）；
        //   先按用户指示取 1.3。回退：`__wbPoints.tune({maxPx:2.5})` 或改回本值。
        maxPx: 1.3,           // 屏幕最大像素（颗粒粗细主控）← demo 蝴蝶帧有效点径
        minPx: 1.3,           // 屏幕最小像素（亚像素兜底）← demo 面板默认 1.3
        gain: 1.0            // 媒体增益（亮度乘子）
        // ★ 2026-10-20 移除 `rate` / `edgeLead`：两者**从未被任何代码消费**
        //   （生长靠 m15/m27 的水位比例驱动，没有"点/秒"通道，也没有轮廓领先通道）。
        //   留着＝假参数，会让 tune() 用户误以为调了有效果。要真实现再连同消费点一起加。
    };
    var TUNING = {
        maxPx: TUNING_DEFAULTS.maxPx,
        minPx: TUNING_DEFAULTS.minPx,
        gain: TUNING_DEFAULTS.gain
    };
    var DOT_SAFE_DOMAIN = {
        maxPx: [1.0, 24],    // ★ 下限 1.5→1.0：默认值改 1.3 后必须能落在安全域内（否则 sanitize 回默认）
        minPx: [0.75, 3],
        gain: [0.75, 3.0]
    };
    /**
     * 薄膜基色 —— **2026-10-20 demo 实跑 + 引擎两轮实测反向校准后的取值**。
     *
     * 取值史（每一步都有截图/像素数据，不靠推算）：
     *   ① 旧值 `[0.45,0.455,0.46]`（估値，非 demo 真源）：引擎 L2dust meanLuma **72.6**（裁剪 canvas 同公式），
     *      观感 = 浅灰铺满、无暗隙（用户说的「白霜」）。
     *   ② 直接抄 demo 的**线性**值 `[0.0685,0.0743,0.0865]`（= srgbToLinear(0x4a4d53)）：
     *      引擎 meanLuma 掉到 **6.6**，截图近乎全黑（点云只剩隐约轮廓）。
     *      ⇒ 结论：demo（three.js，输出走 sRGB 编码）与引擎（PlayCanvas 直出线性）
     *        **色彩空间不同**，线性值不可跨管线直抄 —— 这是本轮最关键的实证教训。
     *   ③ 现值 = demo 色的 **sRGB 归一值** `[74,77,83]/255`：即「视觉等价」而非「数值等价」。
     *      demo 侧同一帧实测（纯 canvas、同公式）meanLuma **34.5**，是本层要对齐的目标量级。
     *
     * 调参依据：改本常量或 DUST_OPACITY 后，必须跑
     *   `node tests/_diag_dust.mjs <模型> 60 --pts` + 同公式量裁剪 canvas 的 meanLuma，
     * 目标区间 20~45（demo 34.5）；**只看截图目视不算证据**。
     */
    var DUST_COLOR_LINEAR = [0.290, 0.302, 0.325];
    /** 微尘不透明度（demo `DUST_OPACITY=0.5`：基准是「暗尘非白霜」，2026-09-27 定稿值） */
    var DUST_OPACITY = 0.5;
    /**
     * 薄膜期最小显形比例（demo 真值 9.3%：`drawnPts 280,395 / count 3,000,000`）。
     * 依据见 syncFromPhase 处 P0-14 注释；只在**本层**生效，不改 m15 的 SKEL_MAX。
     */
    var DUST_MIN_RATIO = 0.093;
    /**
     * ★★ 点数上限护栏（2026-10-20，灰度前置）：超此值**不建层**（fail-soft）。
     *
     * 依据（实测量化，不是拍的）：
     *   · 每点显存 = position 12B + index 4B = 16B ⇒ 300 万点 = 48MB（狮子山实测可跑）。
     *   · 规范 §5.3 性能预算上限 3.5M；此处取 4.0M（= 64MB）留一点余量。
     *   · 反例：贵州路“好八连”500 万点 = 80MB，集成显卡上与 splat 同帧竞争有 context lost 风险。
     * ⇒ 超限时打 warn 并停用本层，回退既有四刀观感（绝不黑屏、绝不 OOM）。
     */
    var MAX_POINTS = 4000000;

    /**
     * ★ 总开关（三态，2026-10-20 放量：缺省 **1 = 开启**）：
     *   1 = 启用本层（接管尘埃态；splat 层让位隐藏）——现在刷新即生效
     *   0 = 关闭（逃生口）：URL 加 `?wbpts=0`，或 sessionStorage `__wbPointsOn='0'`
     *   2 = 排障档（画但**不让位**）——用于区分「本层没出画」与「闸把画面黑掉」
     *   ★ 放量依据：非 LOD 三格式（streaming/sog/spz）+ 换模型 + dead 复活 + L4 逐位
     *     已全部实测通过（见交接文档 §2/§5）；LOD/超大模型由护栏 fail-soft 自动停用。
     */
    var MODE = (function () {
        // ★★ 2026-10-20 改名 `v`→`modeV`：排查「运行时 v 变成 Vec3{x:0,y:0,z:0}、MODE=0」的怪象。
        //   `var modeV` 提升作用域独占后，若仍异常 ⇒ 另有隐藏赋值；若正常 ⇒ 证实存在同名冲突
        //   （某个共享作用域的 `v` 赋值被 var 提升/泄漏到了本 IIFE）。
        var modeV = null;
        try {
            var m = /[?&]wbpts=([0-9.]+)/.exec(location.search || '');
            if (m) { modeV = parseFloat(m[1]); console.warn(TAG + ' [mode-src] URL wbpts=' + m[1]); }
            else {
                var s = sessionStorage.getItem('__wbPointsOn');
                if (s != null && s !== '') { modeV = parseFloat(s); console.warn(TAG + ' [mode-src] sessionStorage=' + s); }
            }
        } catch (e) { /* noop */ }
        // ★★ 真凶（2026-10-20 三步埋点实锤）：`isFinite(null) === true`（null 强转数字 = 0）！
        //   旧 `!isFinite(modeV)` 对 null **永不触发** ⇒ modeV 保持 null ⇒
        //   `Math.round(null)=0 ⇒ MODE=0` —— 「缺省开启」从写下的第一轮起就从未生效过，
        //   这也是用户反复反馈「画面没变化」的直接原因。修复用 `Number.isFinite`（不隐式转换）。
        if (!Number.isFinite(modeV)) modeV = 1;       // ★ 缺省开启（原 0）
        return Math.max(0, Math.min(2, Math.round(modeV)));
    })();

    function sanitize() {
        if (!(MODE > 0)) return;                  // ★ 未启用 ⇒ 层恒不生效，逐位等价旧行为
        for (var k in DOT_SAFE_DOMAIN) {
            if (!Object.prototype.hasOwnProperty.call(DOT_SAFE_DOMAIN, k)) continue;
            var v = TUNING[k], lo = DOT_SAFE_DOMAIN[k][0], hi = DOT_SAFE_DOMAIN[k][1];
            if (typeof v !== 'number' || !isFinite(v) || v < lo || v > hi) {
                console.warn(TAG + ' ⚠️ 旋钮越界（' + k + '=' + v + '，安全域 [' + lo + ',' + hi + ']）⇒ 回默认');
                TUNING[k] = TUNING_DEFAULTS[k];
            }
        }
        if (!(TUNING.minPx <= TUNING.maxPx)) { TUNING.minPx = TUNING_DEFAULTS.minPx; }
    }
    sanitize();

    // ═════════════════════════════════════════════════════════════════════════
    // 2. 引擎访问（与 m25-fit.js:95-108 同源口径）
    // ═════════════════════════════════════════════════════════════════════════════
    function getApp() {
        try {
            var gaf = (typeof getApplication === 'function') ? getApplication
                : (typeof window !== 'undefined' && typeof window.getApplication === 'function' ? window.getApplication : null);
            if (!gaf) return null;
            var app = gaf();
            return (app && app.root) ? app : null;
        } catch (e) { return null; }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 2.5 层状态（★ 必须先声明：active()/state() 被 m14 每帧调用，
 //      未声明会让它们抛 ReferenceError ⇒ 连带停推 m14 其余 11 个 uniform。
    //      2026-10-19 审查 P0-1 实测教训：node --check 只验语法，验不出未定义引用）
    // ═══════════════════════════════════════════════════════════════════════
    var _dbgOnce = false;
    var _dbgSync = false;
    var _tries = 0;
    // ★★ 2026-10-20 审查修复新增的模块级状态：
    //   _lastHost   —— 最近一次见到的 centers 宿主 entity（换模型检测，**不依赖 _layer.ready**，
    //                  否则 dead 层永不自愈：先开 LOD 模型(giveup) 再开非 LOD，第二个模型不接管）
    //   _waitT0     —— centers 等待起始时刻（审查 P1-1：旧「240 帧」计数在按需渲染低帧率下
    //                  墙钟不可控，大模型流式必 giveup；改 30s 时间窗）
    //   _lastSyncAt —— 最近一次 sync 推进时刻（审查 P0-2：让位闸防陈旧闸，见 overrideRevealK）
    var _lastHost = null;
    var _waitT0 = 0;
    var _lastSyncAt = 0;
    var _orderRev = 0;          // ★ 图案序重排次数（取证：切图案是否真的换了生长序）
    var _layer = {
        built: false, ready: false, active: false, dead: false,
        entity: null, mesh: null, material: null, vb: null, ib: null, mi: null,
        // ★★ 2026-10-20 P0-4 修复：**必须持有 primitive 引用**。
        //   病灶（实测 lines：built=true count=3000000 revealed=0）：
        //   构建写 `geom.primitive[0]`，sync 却读 `geom.primitive[RENDERSTYLE_POINTS]`（=2）。
        //   引擎只有 `prepareRenderState(RENDERSTYLE_POINTS)` 才创建 [2]（vendor-engine:18618），
        //   本模块从未调用 ⇒ prim 恒 undefined ⇒ 生长永不推进；而真正被渲染的 [0].count 恒 0
        //   ⇒ 300 万点一颗都画不出（逻辑态 built/ready/count 全绿 = 假绿）。
        prim: null,
        count: 0, revealed: 0, alpha: 0, reason: null,
        colorMode: 0,                     // 0 灰白 / 1 SOG_V2(codebook) / 2 V1(mix)——取证用
        // ★★ 2026-10-20 图案序 + 交接：orderSrc=生长序来源（pattern=图案 / random=洗牌），
        //   orderRef=m22 rank 引用（换引用即图案被切换 ⇒ 重排），
        //   rawCenters=centers 引用（重排时复用，不额外拷贝 36MB），
        //   xfade=交接互补系数（0=本层独占 / 1=完全交给 splat）。
        orderSrc: 'random', orderRef: null, rawCenters: null, xfade: 0
    };

    /**
     * ★ 均匀生长索引（等价 demo 的 idxArr / drawRange 机制）。
     *   固定种子 Fisher–Yates ⇒ 每次刷新观感一致（避免"运气帧"）。
     * @param {number} count
     * @returns {Uint32Array}
     */
    function shuffledIndices(count) {
        var arr = new Uint32Array(count), i;
        for (i = 0; i < count; i += 1) arr[i] = i;
        // ★★ 2026-10-20 审查 P1-3：旧 LCG `(seed*1103515245+12345)&0x7fffffff` 的乘积 ≈2^61
        //   超出双精度 2^53 ⇒ 低位被舍入吞掉，`seed%256` 实测只剩 19 种取值、前 10% 显形点
        //   在文件序 10 等分区间的分布 5536/4088/2962/…（理想各 3000）＝**头部过密 1.8×**。
        //   SPZ/SOG 的文件序常带空间块结构 ⇒ 该偏差直接转成可见结块。
        //   换 32 位安全的 MINSTD（乘积 ≈1.04e14 < 2^53，全程精确）；种子保持固定 ⇒ 观感可复现。
        var seed = 20261019 % 2147483647;
        for (i = count - 1; i > 0; i -= 1) {
            seed = (seed * 48271) % 2147483647;
            var j = seed % (i + 1), t = arr[i];
            arr[i] = arr[j]; arr[j] = t;
        }
        return arr;
    }

    /**
     * ★★ 2026-10-20 图案序（用户实测「每个图案都是这种效果」的根治）：
     *   优先复用 m22 的 `__wbOrderTexRanks`（语义 `rank[splatId] = 第几个显形`，且 m22 已强制
     *   **双射**校验）⇒ 取逆排列即得精确显形顺序：`order[rank[i]] = i`，O(n) 零误差。
     *   这样微尘层的 L1 轮廓 / L2 彩色填充完全跟随所选图案（heart/ring/block/wave…），
     *   与 splat 层的 `uWbOrder` 闸门**同一顺序**（两层不会互相打架）。
     *   无 rank（m22 未就绪 / 点数不符 / 非双射）⇒ 回落固定种子洗牌（均匀但无图案）。
     * @returns {Uint32Array} 顶点序（order[k] = 第 k 个显形的原始 splat 索引）
     */
    function orderedIndices(count) {
        // ★★ 2026-10-21：混合序已**下沉到 m22**（`__wbOrderTexRanks` 本身就是混合后的 rank，
        //   且 splat 的 uWbOrder 纹理用同一份）⇒ 这里只需取逆排列 `order[rank[i]]=i`。
        //   【为什么必须同源】凝结式交接要求「splat 揭示前 e 段 ∪ 颗粒画未凝结尾段 = 全模型」，
        //   ★ 设计契约：规范 §6.5.2-2「同源不变量」（破坏 ⇒ 黑洞/图案失效）。
        //   两段若用不同排列就会出黑洞（一部分点谁都不画）。m22 混合保证了两层严格同序。
        try {
            var r = (typeof window !== 'undefined') ? window.__wbOrderTexRanks : null;
            if (r && r.length === count) {
                var inv = new Uint32Array(count);
                var ok = true;
                for (var i = 0; i < count; i += 1) {
                    var kk = r[i];
                    if (!(kk >= 0 && kk < count)) { ok = false; break; }
                    inv[kk] = i;
                }
                if (ok) {
                    _layer.orderSrc = 'pattern-mixed';
                    return inv;
                }
                _layer.reason = 'pattern-not-bijective';   // m22 已保证双射，这里只是兜底
            }
        } catch (e) { /* fail-soft：任何异常都回落随机 */ }
        _layer.orderSrc = 'random';
        return shuffledIndices(count);
    }

    /**
     * 取当前 gsplat 的中心点数组（真实坐标，局部/物体空间）与宿主实体。
     *  ★ 数据源优先级：
     *    ① `window.__wbCenters`（m10 在模型加载 .then 里直接暴露 —— **唯一可靠出口**，
     *       因为 iframe 内 `getApplication()` 不可达，[wb:path] 已实证）；
     *    ② 兜底：自行 `getApplication()` 找 gsplat（部分环境可用，如探针从父页注入时）。
     */
    function readSources() {
        try {
            var wc = (typeof window !== 'undefined') ? window.__wbCenters : null;
            if (wc && wc.raw && wc.count > 0 && wc.entity) {
                // device：优先 m10 直接给的，其次从 entity 反查
                var dev2 = wc.device || (wc.entity.app && wc.entity.app.graphicsDevice) || null;
                if (dev2) return { raw: wc.raw, count: wc.count, entity: wc.entity, device: dev2, gsplatData: wc.gsplatData || null };
            }
        } catch (e0) { /* 落到兜底 */ }
        try {
            var app = getApp();
            if (!app) return null;
            var comps = app.root.findComponents('gsplat') || [];
            var comp = comps[0];
            if (!comp) return null;
            var res = (comp.gsplat || comp).resource || null;
            var raw = res && (res.centers || res._centers);
            if (!raw || !raw.length) return null;
            var st = (typeof window !== 'undefined' && window.__wbReveal && window.__wbReveal.state) ? window.__wbReveal.state() : null;
            var oct = (typeof window !== 'undefined' && window.__wbOctreeFx && window.__wbOctreeFx.state) ? (function () { try { return window.__wbOctreeFx.state(); } catch (e) { return null; } })() : null;
            var count = (st && st.count) || (oct && oct.count) || 0;
            if (!(count > 0)) return null;
            return { raw, count: Math.min(count, Math.floor(raw.length / 3)), entity: comp.entity, device: app.graphicsDevice, gsplatData: res.gsplatData || null };
        } catch (e) { return null; }
    }

    /**
     * 构建 POINTS 网格层**并真正挂进场景**。
     *
     *  ★★ 关键（2026-10-19 审查 P0-3 修复）：上一版只建了 Mesh，
     *     **没有 MeshInstance / material / render 组件 / addChild** ⇒ 层从未被渲染，
     *     却照样把 splat 闸门关到 0 ⇒ MODE=1 必然全屏黑。本版补齐。
     *
     *  ★★ 材质走 `ShaderMaterial + shaderDesc`（m09-pick.js:1764 既有范式）：
     *     引擎会规范化 desc（注入 enables/defines/预处理）；裸 `new Shader()+new Material()`
     *     缺这一步 ⇒ ForwardRenderer 抛 TypeError 崩渲染循环（2026-10-19 实测）。
     *
     *  ★ 已知边界：`gl_PointSize` 是 **WebGL 专有**，WebGPU(WGSL) 无点原语
     *     ⇒ WebGPU 路线上本层自动 fail-soft 停用（LOD/WebGPU 由 m27 现有 WGSL 尘埃通道负责）。
     *
     * @param {{ raw: Float32Array, count: number, entity: any, device: any }} src
     * @returns {boolean}
     */
    function buildLayer(src) {
        var vb = null, ib = null, geom = null, mat = null;
        // ★ 2026-10-20 性能取证：构建（VB 上传 + 300 万次 Fisher-Yates 洗牌）在**主线程**执行，
        //   会阻塞一帧。>200ms 需优化（换 XOR-shift 洗牌 / 分片构建），否则灰度后用户会感到卡顿。
        var _tb = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
        try {
            var raw = src.raw, count = src.count, device = src.device;
            if (!raw || !(count > 0) || !device) {
                _layer.reason = 'no-centers(raw=' + !!raw + ',count=' + count + ',device=' + !!device + ')';
                console.warn(TAG + ' ⚠️ 构建中止：' + _layer.reason); return false;
            }
            // ★★ 审查（2026-10-21）：显式 WebGPU 守卫（与文件头 §①「WebGPU 无点原语」契约一致）。
            //   WGSL 没有 GL 的点原语，`gl_PointSize` 在 WGSL 着色器非法 ⇒ 不能建 GLSL 点材质；
            //   显式判 isWebGPU ⇒ **干净 fail-soft**（带明确理由），而非依赖「WGSL 编译报错」被动兜底
            //   （被动兜底虽也能停用，但会先打一堆着色器错误噪音，且依赖异常路径不稳定）。
            if (device.isWebGPU) {
                _layer.reason = 'webgpu-no-point-primitive';
                console.warn(TAG + ' ⚠️ 构建中止（WebGPU 无点原语）：' + _layer.reason
                    + ' ⇒ 本层停用，回退 m27 现有 WGSL 尘埃通道（LOD/WebGPU 路线）');
                return false;
            }
            // ★★ 2026-11-24（五莲山实锤「整屏白点噪点」）：引擎路线已由 m27 的 GLSL 径向门控
            //   负责显形（中心扩散 + 颗粒缩小 + L3 渐隐）；本层再做接管 ⇒ 稀疏白点铺满全屏。
            //   m27 注入成功才会置 __wbGateGLSL（缺锚/关闭时不置 ⇒ 本层照旧可接管）。
            if (typeof window !== 'undefined' && window.__wbGateGLSL) {
                _layer.reason = 'engine-gate-active';
                console.log(TAG + ' ⓘ 引擎已有 GLSL 径向门控 ⇒ 微尘层让位（避免整屏白点）');
                return false;
            }
            // ★★ 2026-10-20 P0-5 防御：centers 必须真是 Float32 三通道且容量足够。
            //   compressed(SogBundle/atlas) 路线的 centers 可能是其它类型或量化布局，
            //   直接灌进 VertexBuffer 会画出"错位鬼影"而非报错 ⇒ 必须先验形状，验不过就停用。
            if (!(raw instanceof Float32Array) || raw.length < count * 3) {
                _layer.reason = 'bad-centers(type=' + Object.prototype.toString.call(raw)
                    + ',len=' + (raw && raw.length) + ',need=' + (count * 3) + ')';
                console.warn(TAG + ' ⚠️ 构建中止：' + _layer.reason);
                return false;
            }
            // ★★ 2026-10-20 审查 P0-1：`count`（= numSplats）可能与 centers 实际长度不等
            //   （压缩/LOD 路线常见按纹理页 padding）⇒ `VertexBuffer.setData` 要求 byteLength
            //   **严格相等**（vendor-engine:5629 `!==` 即 return false）⇒ 静默失败 = 全部顶点
            //   坐标 (0,0,0) = 原点一团鬼影，而日志照样打 ✅（假绿）。⇒ 裁剪到严格等长。
            if (raw.length > count * 3) raw = raw.subarray(0, count * 3);
            // ★★ 2026-10-20 灰度护栏：超点数上限直接不建（详见 MAX_POINTS 注释）
            // ★★ 2026-11-23（用户实锤「L1-L4 观赏价值体现不出来」）：旧逻辑超 4M 点**直接不建层**
            //   ⇒ 6.99M 的雅鹿展台 reason=too-large ⇒ 回退“软高斯四刀”=灰糊，只剩调色。
            //   现改为**抽样构建**：微尘是随机云，取显形序前 MAX_POINTS 个点视觉几乎无差，
            //   显存仍封顶 MAX_POINTS（4M=64MB，保留原 context-lost 安全线）。
            // ★★ 2026-11-23 规模预检（车八岭自然保护区实锤）：世界范围 ~9899×4829 的超大场景里，
            //   微尘点在世界系大坐标下不可靠（实测只剩 ~10 个点贴画面上沿，其余被裁/精度丢失），
            //   而 splat 层同机位正常。⇒ 超大范围**不接管**，直接走 splat 揭幕（观感更好、也不黑）。
            try {
                var _mn = [1e18, 1e18, 1e18], _mx = [-1e18, -1e18, -1e18];
                var _strideN = Math.max(1, Math.floor(count / 8000));
                for (var _bi = 0; _bi < count; _bi += _strideN) {
                    var _b3 = _bi * 3;
                    var _bx = raw[_b3], _by = raw[_b3 + 1], _bz = raw[_b3 + 2];
                    if (_bx < _mn[0]) _mn[0] = _bx; if (_by < _mn[1]) _mn[1] = _by; if (_bz < _mn[2]) _mn[2] = _bz;
                    if (_bx > _mx[0]) _mx[0] = _bx; if (_by > _mx[1]) _mx[1] = _by; if (_bz > _mx[2]) _mx[2] = _bz;
                }
                var _ext = Math.max(_mx[0] - _mn[0], _mx[1] - _mn[1], _mx[2] - _mn[2]);
                if (Number.isFinite(_ext) && _ext > 2000) {
                    _layer.reason = 'huge-extent(' + Math.round(_ext) + ')';
                    console.warn(TAG + ' ⚠️ 场景世界范围 ' + Math.round(_ext) + ' 单位（>2000）⇒ 微尘点不可靠，不接管，走 splat 揭幕');
                    return false;
                }
            } catch (eExt) { /* 预检失败不拦构建 */ }
            var useCount = count;
            var _sampled = false;
            if (count > MAX_POINTS) {
                useCount = MAX_POINTS;
                _sampled = true;
                console.warn(TAG + ' ⚠️ 点数超预算，抽样构建微尘：' + count + ' -> ' + useCount
                    + '（显存封顶 ' + Math.round(MAX_POINTS * 16 / 1048576) + 'MB；不再回退四刀）');
            }
            // ★ 引擎类可见性探测（iframe 经典脚本全局作用域；缺失即 fail-soft，不硬依赖）
            if (typeof ShaderMaterial !== 'function') {
                _layer.reason = 'no-ShaderMaterial';
                console.warn(TAG + ' ⚠️ 构建中止：引擎类 ShaderMaterial 不可见（typeof=' + (typeof ShaderMaterial) + '）');
                return false;
            }
            var _cls = {
                Mesh: typeof Mesh, VertexFormat: typeof VertexFormat, VertexBuffer: typeof VertexBuffer,
                IndexBuffer: typeof IndexBuffer, MeshInstance: typeof MeshInstance, Entity: typeof Entity,
                SEMANTIC_POSITION: typeof SEMANTIC_POSITION, SEMANTIC_ATTR1: typeof SEMANTIC_ATTR1,
                TYPE_FLOAT32: typeof TYPE_FLOAT32,
                INDEXFORMAT_UINT32: typeof INDEXFORMAT_UINT32, BUFFER_DYNAMIC: typeof BUFFER_DYNAMIC,
                PRIMITIVE_POINTS: typeof PRIMITIVE_POINTS, CULLFACE_NONE: typeof CULLFACE_NONE,
                BLEND_NORMAL: typeof BLEND_NORMAL
            };
            for (var _k in _cls) {
                if (!Object.prototype.hasOwnProperty.call(_cls, _k)) continue;
                if (_cls[_k] === 'undefined') {
                    _layer.reason = 'no-' + _k;
                    console.warn(TAG + ' ⚠️ 构建中止：引擎类 ' + _k + ' 不可见（' + JSON.stringify(_cls) + '）');
                    return false;
                }
            }

            // ⓪ 彩色可用性判定（2026-10-20 选项 B：sh0 真色，复用引擎权威解码公式）
            //   · SOG_V2（meta.version≥2 或 meta.sh0.codebook 存在）⇒ 三通道各自查 codebook ⇒ 真彩色
            //   · V1（meta.sh0.mins/maxs 存在）⇒ 线性 mix
            //   · 都不满足（如 SPZ 走其它管线/元数据缺失）⇒ colorMode=0 灰白（fail-soft）
            var gd = src.gsplatData || null;
            var meta = (gd && gd.meta) || null;
            var sh0Tex = (gd && gd.sh0) || null;
            var cbTex = (gd && gd.codebookTexture) || null;
            var isV2 = !!(meta && meta.version >= 2 && sh0Tex && cbTex);
            var isV1 = !isV2 && !!(meta && meta.sh0 && meta.sh0.mins && meta.sh0.maxs && sh0Tex);
            var colorMode = isV2 ? 1 : (isV1 ? 2 : 0);
            var sh0W = (sh0Tex && sh0Tex._width) || 0;
            var sh0H = (sh0Tex && sh0Tex._height) || 0;
            if (colorMode > 0 && !(sh0W > 0 && sh0H > 0)) {
                colorMode = 0;                   // 无纹理尺寸 ⇒ 采样不了，回灰白
            }

            // ① interleaved 顶点缓冲：position(3) + aIndex(1)，**按洗牌序重排**。
            //   ★ 生长顺序 = 顶点序 ⇒ 洗牌必须在此完成（旧方案靠 IndexBuffer，现在改非索引 draw）；
            //     aIndex 保存**原始 splat 索引** ⇒ sh0 纹理按行序布局取色（vendor:63056）。
            //   显存 16B/点（12 pos + 4 index），与旧 pos12+IndexBuffer4 相同 ⇒ 总量不变。
            var _shufFull = orderedIndices(count);   // ★ 图案序优先（m22 rank 取逆），否则固定种子洗牌
            // ★★ 2026-11-23 根因修复（车八岭 1499 万点微尘画不出）：旧抽样取「显形序前 useCount 个」，
            //   而该序是**空间序**（spatial-hash）⇒ 前缀只覆盖一块区域，可能整块在镜头外（实测只剩~10点贴画面上沿）。
            //   改为**按整序等步长抽样**：任何揭示比例下都空间均匀覆盖。
            var _step = useCount < count ? (count / useCount) : 1;
            var data = new Float32Array(useCount * 4);
            for (var i = 0; i < useCount; i += 1) {
                var _oi = _shufFull[Math.min(count - 1, Math.floor(i * _step))];
                var si = _oi * 3;
                data[i * 4] = raw[si];
                data[i * 4 + 1] = raw[si + 1];
                data[i * 4 + 2] = raw[si + 2];
                data[i * 4 + 3] = _oi;           // aIndex = 原始索引（非洗牌后位置）
            }
            // ★ 记住本次用的序来源与 centers 引用：
            //   orderRef 用于「图案切换检测」（m22 重建 ⇒ 新数组引用），
            //   rawCenters 用于重排时不必再等 m10 写 __wbCenters（同一份 36MB，不额外拷贝）。
            _layer.rawCenters = raw;
            _layer.orderRef = (typeof window !== 'undefined') ? (window.__wbOrderTexRanks || null) : null;
            var fmt = new VertexFormat(device, [
                { semantic: SEMANTIC_POSITION, components: 3, type: TYPE_FLOAT32 },
                { semantic: SEMANTIC_ATTR1, components: 1, type: TYPE_FLOAT32 }
            ]);
            vb = new VertexBuffer(device, fmt, useCount, { data: data });
            // ★ 审查 P0-1 后半：上传结果必验（storage 为空 = GPU buffer 未建 = 数据没进去）
            if (!vb || !vb.storage) {
                try { if (vb) vb.destroy(); } catch (eVb) { /* 静默 */ }
                vb = null;
                _layer.reason = 'vb-upload-failed(byteLen=' + data.byteLength + ',need=' + (useCount * 16) + ')';
                console.warn(TAG + ' ⚠️ 构建中止：' + _layer.reason);
                return false;
            }

            // ② （IndexBuffer 已删除：非索引 draw，`primitive[0].count` 推进 = 顶点数）

            // ③ 网格：solid 槽位直接用 POINTS 图元（meshInstance.renderStyle 保持 SOLID=0，
            //    引擎 device.draw 取 `mesh.primitive[renderStyle]` ⇒ 必须让 [0] 与引用同源）
            geom = new Mesh(device);
            geom.vertexBuffer = vb;
            var prim = {
                type: PRIMITIVE_POINTS,
                base: 0,
                baseVertex: 0,
                count: 0,                        // ★ 起手 0 颗，逐帧生长
                indexed: false
            };
            geom.primitive[0] = prim;
            _layer.prim = prim;                  // ★ P0-4：sync 只认这份引用，不再猜槽位号

            // ④ 材质：屏幕恒定硬点 + 圆盘 mask（demo 口径直译）
            mat = new ShaderMaterial();
            mat.cull = CULLFACE_NONE;
            mat.depthTest = true;
            mat.depthWrite = true;              // ★ 硬点本质：写深度、不叠层 ⇒ 暗隙天然保留
            mat.blendType = BLEND_NORMAL;       // α=1 时等同不透明；交接期 α<1 才混合（短暂淡出）
            var _sh = buildShaders(colorMode);
            mat.shaderDesc = {
                uniqueName: 'WbDustPoints' + (colorMode ? '_c' + colorMode : ''),
                vertexGLSL: _sh.vs,
                fragmentGLSL: _sh.fs,
                // ★★ 2026-10-20 P0-6 修复：**必须声明 attribute 语义映射**。
                //   缺这一行 ⇒ 引擎不知道 vertex_position 绑到 SEMANTIC_POSITION
                //   ⇒ attribute 读到全 0 ⇒ 所有点挤在原点（画一团也等于没画）。
                //   范式出处：m09-pick.js:1809（引擎内唯一 ShaderMaterial 先例）。
                //   彩色版再映射 aIndex ⇒ ATTR1（sh0 纹理采样坐标源）。
                attributes: (colorMode > 0)
                    ? { vertex_position: SEMANTIC_POSITION, aIndex: SEMANTIC_ATTR1 }
                    : { vertex_position: SEMANTIC_POSITION }
            };
            mat.setParameter('uMinPtPx', TUNING.minPx);
            mat.setParameter('uMaxPtPx', TUNING.maxPx);
            mat.setParameter('uDustColor', DUST_COLOR_LINEAR);
            mat.setParameter('uGain', TUNING.gain);
            mat.setParameter('uAlpha', DUST_OPACITY);   // ★ 对齐 demo：暗尘非白霜（sync 每帧再乘交接系数）
            if (colorMode > 0) {
                mat.setParameter('uSh0', sh0Tex);
                mat.setParameter('uSh0Size', [sh0W, sh0H]);
                // ★ L1 出厂即灰白轮廓（0），随 m15 colorMix 在 L2 渐入真色（sync 每帧更新）
                mat.setParameter('uColorMix', 0);
                if (colorMode === 1) mat.setParameter('uCodebook', cbTex);
                if (colorMode === 2) {
                    mat.setParameter('uSh0Min', meta.sh0.mins.slice(0, 3));
                    mat.setParameter('uSh0Max', meta.sh0.maxs.slice(0, 3));
                }
            }
            mat.update();
            _layer.colorMode = colorMode;

            // ⑤ 挂进场景：作为 gsplat entity 的**子节点**（继承 modelWorld，含翻转/缩放）
            var mi = new MeshInstance(geom, mat);
            var ent = new Entity('wb-dust-points');
            ent.addComponent('render', { meshInstances: [mi] });
            src.entity.addChild(ent);

            _layer.entity = ent; _layer.mi = mi;
            _layer.mesh = geom; _layer.material = mat;
            _layer.vb = vb; _layer.ib = ib;
            _layer.count = useCount;
            _layer.srcCount = count;
            _layer.sampled = _sampled;
            _layer.built = true; _layer.ready = true;
            var _cost = (_tb && (typeof performance !== 'undefined') && performance.now)
                ? Math.round(performance.now() - _tb) : -1;
            console.log(TAG + ' ✅ POINTS 微尘层已挂载（点数=' + count
                + (count ? '，显存≈' + Math.round(count * 16 / 1048576) + 'MB' : '')
                + (_cost >= 0 ? '，构建 ' + _cost + 'ms' + (_cost > 200 ? ' ⚠ 阻塞偏长' : '') : '')
                + '）');
            return true;
        } catch (e) {
            // ★ 分配成功后失败 ⇒ 必须自己 destroy，否则每帧重试会泄漏 36MB×帧（审查 P0-2）
            //   审查 P2-4 补充：mat 独立于 geom（⑤ addChild 抛错时 ④ 已建）⇒ 必须单独回收；
            //   geom.destroy() 会级联销毁 VB/IB（vendor:18266-18283），ib/vb 的重复 destroy 因
            //   `impl.initialized` 幂等（vendor:12309）⇒ 保留作 geom 未创建时的兜底，无害。
            try { if (geom) geom.destroy(); } catch (e1) { /* 静默 */ }
            try { if (ib) ib.destroy(); } catch (e2) { /* 静默 */ }
            try { if (vb) vb.destroy(); } catch (e3) { /* 静默 */ }
            try { if (mat && _layer.material !== mat) mat.destroy(); } catch (e4) { /* 静默 */ }
            _layer.reason = String(e && e.message || e);
            console.warn(TAG + ' ⚠️ POINTS 微尘层构建失败 ⇒ 层停用（已回收显存）: ' + _layer.reason);
            return false;
        }
    }

    // ── 着色器：屏幕恒定硬点（demo 口径直译）+ 2026-10-20 彩色颗粒（sh0 真色）──
    // ★ demo 本质：点径在**屏幕空间**钳到 [minPx, maxPx] ⇒ 任何距离颗粒粗细恒定，
//     远处不掉亚像素灰雾、近处不糊成大团 —— 「均匀颗粒点云」的根本。
    // ★★ 彩色（2026-10-20 选项 B）：**复用引擎权威解码公式**（vendor-engine:63821-63833）——
    //   v2: rgb = lutSh0(c.rgb*255 各自查 sogCodebook(b,0).g) ⇒ 0.5 + rgb*SH_C0（三通道**各自**查表 = 真彩色，
    //       demo 的"三通道同表"是灰度简化，丢了色度）；
    //   v1: rgb = mix(sh0_mins, sh0_maxs, c.rgb)。
    //   sh0 纹理布局（vendor:63056）：`uv = (idx % W, idx / W)` 行序，像素中心采样。
    //   GPU 采样（texture2D + 0.5 偏移）在像素中心恰为原值 ⇒ 无需改引擎纹理过滤参数，零拷贝。
    //   colorMode 用 **#define 编译期拼接**（灰白版不含任何 sampler ⇒ 未绑纹理也无驱动告警）。
    var SH_C0 = 0.28209479177387814;

    function buildShaders(colorMode) {
        var vs = [
            'attribute vec3 vertex_position;',
            // P0-7：matrix_model 必乘（丢它 = 丢宿主变换：翻转/缩放/居中）
            'uniform mat4 matrix_model;',
            'uniform mat4 matrix_viewProjection;',
            'uniform float uMinPtPx;',
            'uniform float uMaxPtPx;'
        ];
        if (colorMode > 0) {
            vs.push(
                'attribute float aIndex;',                        // 原始 splat 索引（sh0 行序布局的行主序坐标源）
                'uniform vec2 uSh0Size;',
                'varying vec2 vSh0Uv;',
                'void main(void) {',
                '    gl_Position = matrix_viewProjection * matrix_model * vec4(vertex_position, 1.0);',
                // vendor:63056 同款布局：uv = (idx % W, idx / W)，+0.5 = 像素中心
                '    vSh0Uv = (vec2(mod(aIndex, uSh0Size.x), floor(aIndex / uSh0Size.x)) + 0.5) / uSh0Size;',
                '    gl_PointSize = clamp(uMaxPtPx, uMinPtPx, 24.0);',
                '}'
            );
        } else {
            vs.push(
                'void main(void) {',
                '    gl_Position = matrix_viewProjection * matrix_model * vec4(vertex_position, 1.0);',
                '    gl_PointSize = clamp(uMaxPtPx, uMinPtPx, 24.0);',
                '}'
            );
        }

        var fs;
        if (colorMode === 1) {
            fs = [
                'precision mediump float;',
                'varying vec2 vSh0Uv;',
                'uniform sampler2D uSh0;',
                'uniform sampler2D uCodebook;',
                'uniform vec3 uDustColor;',
                'uniform float uColorMix;',      // ★ L1 灰白轮廓 → L2 彩色填充（m15 colorMix 驱动）
                'uniform float uGain;',
                'uniform float uAlpha;',
                'void main(void) {',
                '    vec2 d = gl_PointCoord - vec2(0.5);',
                '    if (dot(d, d) > 0.25) discard;',
                // 引擎权威公式（vendor:63822-63832）：三通道**各自**查 codebook(b,0).g ⇒ 真彩色
                '    vec4 c = texture2D(uSh0, vSh0Uv);',
                '    vec3 idx = floor(c.xyz * 255.0 + 0.5);',
                '    float r = texture2D(uCodebook, vec2((idx.x + 0.5) / 256.0, 0.5)).g;',
                '    float g = texture2D(uCodebook, vec2((idx.y + 0.5) / 256.0, 0.5)).g;',
                '    float b = texture2D(uCodebook, vec2((idx.z + 0.5) / 256.0, 0.5)).g;',
                '    vec3 base = vec3(0.5) + vec3(r, g, b) * ' + SH_C0 + ';',
                // ★ 分层语义（用户定稿）：L1 = 微尘颗粒轮廓（灰白）→ L2 = 色彩逐渐填充（真色）
                '    float lum = dot(base, vec3(0.299, 0.587, 0.114));',
                // ★ L1 = 灰白轮廓：取真色**亮度**做灰度（保留明暗层次），而不是混向暗尘基色
                //   （混暗尘实测 L1 luma 掉到 3.2，轮廓几乎不可见）；L2 起随 colorMix 渐入真彩。
                '    vec3 col = mix(vec3(lum), base, uColorMix);',
                '    gl_FragColor = vec4(col * uGain, uAlpha);',
                '}'
            ];
        } else if (colorMode === 2) {
            fs = [
                'precision mediump float;',
                'varying vec2 vSh0Uv;',
                'uniform sampler2D uSh0;',
                'uniform vec3 uSh0Min;',
                'uniform vec3 uSh0Max;',
                'uniform vec3 uDustColor;',
                'uniform float uColorMix;',      // ★ L1 灰白轮廓 → L2 彩色填充（m15 colorMix 驱动）
                'uniform float uGain;',
                'uniform float uAlpha;',
                'void main(void) {',
                '    vec2 d = gl_PointCoord - vec2(0.5);',
                '    if (dot(d, d) > 0.25) discard;',
                // v1 公式（vendor:63828）：rgb = mix(mins, maxs, c.rgb)
                '    vec4 c = texture2D(uSh0, vSh0Uv);',
                '    vec3 rgb = mix(uSh0Min, uSh0Max, c.xyz);',
                '    vec3 base = vec3(0.5) + rgb * ' + SH_C0 + ';',
                '    float lum = dot(base, vec3(0.299, 0.587, 0.114));',
                // ★ L1 = 灰白轮廓：取真色**亮度**做灰度（保留明暗层次），而不是混向暗尘基色
                //   （混暗尘实测 L1 luma 掉到 3.2，轮廓几乎不可见）；L2 起随 colorMix 渐入真彩。
                '    vec3 col = mix(vec3(lum), base, uColorMix);',
                '    gl_FragColor = vec4(col * uGain, uAlpha);',
                '}'
            ];
        } else {
            fs = [
                'precision mediump float;',
                'uniform vec3 uDustColor;',
                'uniform float uGain;',
                'uniform float uAlpha;',
                'void main(void) {',
                '    vec2 d = gl_PointCoord - vec2(0.5);',
                '    if (dot(d, d) > 0.25) discard;',
                '    gl_FragColor = vec4(uDustColor * uGain, uAlpha);',
                '}'
            ];
        }
        return { vs: vs.join('\n'), fs: fs.join('\n') };
    }

    // ★★ 2026-11-23（观赏价值评测发现：车八岭自然保护区 微尘 active/绘制 372k~3.4M 但画布全黑，
    //   而 wbpts=0 时 splat 层正常）⇒ 违反文件头契约④「绝不黑屏」。这里加**看门狗兜底**：
    //   接管期（L1/L2）每 600ms 读回画布中心 128×80；连续 4 次 lit<0.5%（≈2.4s） 且已揭示>10 万点
    //   ⇒ 判定『让位了但没画出来』，立即 dispose 本层（恢复 splat 揭幕），并留 reason 证据。
    var _wd = { t: 0, lit: null, bad: 0, done: false, busy: false };
    function _wdSample() {
        var cv = (typeof document !== 'undefined') ? document.querySelector('canvas') : null;
        if (!cv) return null;
        var gl = cv.getContext('webgl2') || cv.getContext('webgl');
        if (!gl || typeof gl.readPixels !== 'function') return null;
        var w = 128, h = 80;
        var x0 = Math.max(0, (gl.drawingBufferWidth >> 1) - (w >> 1));
        var y0 = Math.max(0, (gl.drawingBufferHeight >> 1) - (h >> 1));
        var buf = new Uint8Array(w * h * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        var lit = 0;
        for (var i = 0; i < buf.length; i += 4) if (buf[i] + buf[i + 1] + buf[i + 2] > 24) lit++;
        return lit / (w * h);
    }
    function watchdog(ph) {
        var _phName = (ph && ph.phase) ? ph.phase : ph;   // sync 收到的是对象
        if (_wd.done || !(MODE === 1) || !_layer.active) return;
        if (!(_phName === 'L1' || _phName === 'L2')) return;
        if (_wd.busy) return;
        var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (now - _wd.t < 600) return;
        _wd.t = now; _wd.busy = true;
        // ★★ 必须用 rAF（排在引擎渲染之后）回读：在 sync 里直接 readPixels 读到的是清空缓冲 ⇒ 恒 0，
        //   实测会把正常模型误杀（雅鹿被误判）。此写法与 m27 scheduleLitSample 同源。
        try {
            requestAnimationFrame(function () {
                try {
                    _wd.lit = _wdSample();
                } catch (e) { _wd.lit = null; }
                _wd.busy = false;
                if (_wd.lit == null) return;
                if (_wd.lit < 0.005 && _layer.revealed > 100000) _wd.bad += 1; else _wd.bad = 0;
                if (_wd.bad >= 4) {
                    _wd.done = true;
                    _layer.reason = 'blank-watchdog(lit=' + _wd.lit.toFixed(4) + ',rev=' + _layer.revealed + ')';
                    console.warn(TAG + ' ⚠️ 看门狗：已揭示 ' + _layer.revealed + ' 点但中心持续不可见 ⇒ 停用微尘层，恢复 splat 揭幕');
                    disposeLayer();
                    _layer.dead = true;
                }
            });
        } catch (e) { _wd.busy = false; }
    }

    function syncFromPhase(ph) {
        try {
            if (!_dbgSync) {
                _dbgSync = true;
                console.log(TAG + ' 🔍 sync 首帧调用：MODE=' + MODE
                    + ' ph=' + (ph ? ('{count:' + ph.count + ',revealK:' + ph.revealK + ',skelScale:' + ph.skelScale + '}') : String(ph)));
            }
            if (!(MODE > 0) || !ph) return;
            // ★ 2026-11-24：引擎 GLSL 门控就绪 ⇒ 本层立即让位（含「先建层后注入」的竞态）
            if (_layer.active && typeof window !== 'undefined' && window.__wbGateGLSL) {
                disposeLayer();
                _layer.dead = true;
                _layer.reason = 'engine-gate-active';
                console.log(TAG + ' ↺ 引擎已有 GLSL 径向门控 ⇒ 释放微尘层，交还 splat');
                return;
            }
            watchdog(ph);
            // ★★ 2026-10-20 P0-15 + 审查 P1-2：**换模型检测（不依赖 _layer.ready）**。
            //   旧实现把检测放在 `if (_layer.ready && _layer.entity)` 里 ⇒ 先开 LOD 模型
            //   （no-centers(giveup) ⇒ dead=true、ready=false）再切非 LOD 模型时，检测分支
            //   永远进不去 ⇒ `dead` 无复位路径 ⇒ **第二个模型完全不接管**。
            //   现在用模块级 `_lastHost` 跟踪宿主变化，两条路径合一：
            //     · 有旧层（ready） ⇒ 回收重建（旧 48MB 显存随 disposeLayer 释放）
            //     · 只有 dead/空层  ⇒ 只复位状态位（dead/tries），等新 centers 进来重建
            //   ★ 保留 __wbCenters（新模型刚由 m10 写入，清了就死锁，见 disposeLayer 注释）。
            try {
                var _wcChk = (typeof window !== 'undefined') ? window.__wbCenters : null;
                var _hostChk = _wcChk && _wcChk.entity;
                if (_hostChk && _hostChk !== _lastHost) {
                    var _hadLayer = _layer.ready || _layer.built;
                    _lastHost = _hostChk;
                    if (_hadLayer) disposeLayer(true);   // 旧层挂在上一个模型上 ⇒ 回收
                    _layer.dead = false;
                    _layer.count = 0;
                    _tries = 0;
                    _waitT0 = 0;
                    if (_hadLayer) console.log(TAG + ' 🔁 换模型（宿主 entity 变化）⇒ 层复位，等待重建');
                }
            } catch (e0chk) { /* fail-soft */ }
            // ★★ 2026-10-20 P0-8 修复 + 审查 P1-1：区分「时机未到」与「真失败」。
            //   旧「240 帧」计数在按需渲染低帧率下墙钟不可控（大模型流式 + skybox 加载
            //   远超 4s，m27 自己就有 20s deadline）⇒ 必过早 giveup 且永不复活。
            //   改为 **30s 墙钟时间窗**（与 LOD 看门狗同量级）；窗口内每次都重查数据源。
            if (!_layer.ready) {
                if (_layer.dead) return;
                var src = readSources();
                if (!src) {
                    // ★ 先认路线（#50）：octree/LOD 路线的数据是分片流式到位的，CPU 侧从来没有
                    //   整份 centers ⇒ 本层在该路线必然起不来，尘埃由 m27 的像素尺寸钳制承担
                    //   （文件头注释第 19 行早已记为「有据，非缺陷」）。既然结论已知，就不该
                    //   再空等 30s、也不该留两条 WARN —— 每次打开 LOD 模型都刷一遍假警报，
                    //   真故障就会被淹掉。这里直接定性收摊，换成一条 ⓘ。
                    var _isOct = false;
                    // ⚠ 不能用 __wbIsOctreeRoute()：它要 renderer 实参，无参调用恒 false
                    //    （第一版就踩在这 ⇒ 三条新分支一条都没进）。路线级真源用全局标记 +
                    //    已创建的 octree 实例（m13/m16 挂 __wbOctreeRouteActive，m27 挂 __wbOctreeInst）。
                    try { _isOct = !!(window.__wbOctreeRouteActive || window.__wbOctreeInst); } catch (e) { }
                    if (_isOct) {
                        _layer.dead = true;
                        _layer.reason = 'no-centers(octree-route)';
                        console.log(TAG + ' ⓘ 本路线（LOD/octree）无 CPU centers 可取：数据分片流式到位，'
                            + '微尘观感由 m27 的像素尺寸钳制承担 ⇒ POINTS 层不启用，属路线属性而非故障。');
                        return;
                    }
                    var _nowMs = (typeof performance !== 'undefined' && performance.now)
                        ? performance.now() : Date.now();
                    if (!_waitT0) {
                        _waitT0 = _nowMs;
                        _layer.reason = 'no-centers(wait)';
                        console.warn(TAG + ' ⏳ centers 尚未就绪（ph.count=' + (ph && ph.count) + '），进入等待重试（窗口 30s）');
                    }
                    if (_nowMs - _waitT0 > 30000) {
                        _layer.dead = true;
                        _layer.reason = 'no-centers(giveup,30s)';
                        console.warn(TAG + ' ⚠️ centers 等待超 30s 仍不可得 ⇒ 层停用（回退四刀观感；换模型会自动复位）');
                    }
                    return;
                }
                _waitT0 = 0;
                if (!buildLayer(src)) { _layer.dead = true; return; }
                _tries = 0;
            }
            var count = Number(ph.count) || _layer.count || 0;
            // ★★ 2026-10-20 P0-10 修复：**单位错配**——m15 的 `revealK` 是 0~1 **比例**
            //   （`revealEase(1) * skelFrac`，见 m15:427/453/475/503），m27 的 `progress` 也是比例。
            //   旧代码把比例当**点数**直接写进 prim.count ⇒ `Math.min(count, 0.0167)` = 0 或
            //   在 fallback 分支被 `progress(=1) × count` 推到**全量 300 万**（实测 L1 帧
            //   lit 0.6454 / grain 0.132 = 密不透风的点墙，与 demo 稀疏薄膜完全相反）。
            //   ⇒ 统一口径：入参一律比例，点数 = ratio × 本层顶点数。
            var ratio = (typeof ph.revealK === 'number' && isFinite(ph.revealK))
                ? ph.revealK
                : (Number(ph.progress) || 0);
            ratio = Math.max(0, Math.min(1, ratio));
            // ★★ 2026-10-20 P0-14：**薄膜期点数下限**（demo 真值标定，2026-10-20 实测）。
            //   病灶：m15 的 `skelK = count × skelRatio` 被封顶 `SKEL_MAX = 5 万`，
            //   对 300 万点的狮子山只占 **1.67%** ⇒ 引擎 L1 覆盖率 9.2%、meanLuma **5.1**（几乎看不见）。
            //   demo 同模型薄膜帧实测 `drawnPts = 280,395`（占 **9.3%**）、`skelCov 32.8%`、
            //   meanLuma **34.5** ⇒ 差 5.6 倍点数，这才是「L1 看不到颗粒」的真因（不是颜色、不是相机）。
            //   ⇒ 本层取 `max(水位, 9%)`：L1 平台 = 9%（与 demo 同量级），L2 起水位超过 9% 后
            //     自然跟随增长 ⇒ 与 demo「薄膜固定密度 → 填充增长」同构。
            //   ★ 只改本层，不动 m15 的 SKEL_MAX（那是全模型共用的用户定稿观感，影响面不同）。
            ratio = Math.max(ratio, DUST_MIN_RATIO);
            var k = ratio * _layer.count;
            // ★★ 2026-10-20 P0-4：只认构建时持有的 primitive 引用（原因见 _layer.prim 注释）
            var prim = _layer.prim;
            if (!prim) return;
            var sk = Number(ph.skelScale);
            if (!isFinite(sk) && _layer.reason !== 'no-skelScale') {
                // ★ 审查 P2-5：调用方漏传 skelScale 时 alpha=0 ⇒ 静默 0 点且不留痕 ⇒ 排障只能猜。
                //   只在已建层后告警一次（m15 未启动的首帧属正常时序，不刷屏）。
                _layer.reason = 'no-skelScale';
                console.warn(TAG + ' ⚠️ ph.skelScale 无效（未传/NaN）⇒ 本帧交接系数按 1（本层完全淡出）');
            }
            var e = isFinite(sk) ? Math.max(0, Math.min(1, (sk - 0.05) / 0.95)) : 1;
            // ★★ 图案切换检测（用户「每个图案都是这种效果」）：m22 每次重建图案序都会生成
            //   **新 rank 数组引用** ⇒ 引用变化即重排顶点序，使本次重播按新图案生长。
            //   放在生长计算之前：重排会把 prim.count 归零，本帧随即按 L1 水位重新推起。
            try {
                var _rk = (typeof window !== 'undefined') ? window.__wbOrderTexRanks : null;
                if (_rk && _rk !== _layer.orderRef && _layer.rawCenters && _layer.vb
                    && _rk.length === _layer.count) {
                    reorderLayer(_rk);
                }
            } catch (eRo) { /* fail-soft：重排失败保持旧序，不中断生长 */ }
            // ★★ 2026-10-21 凝结式交接（用户 demo 猫 6 帧定稿：写实是分区"凝"出来的）：
            //   demo 帧 3→5 实锤——头已凝成真高斯、身体仍是颗粒，凝结前沿沿图案序推进，
            //   **全程没有任何整体变暗**。⇒ 废弃"alpha 交叉淡化"，改为按序分段：
            //     · splat 揭示**前 e 段**（overrideRevealK 返回 e；uWbOrder 同一混合序）
            //     · 颗粒层只画**未凝结尾段**：prim.base = e·count（起点后移跳过已凝区间）
            //   ⇒ 两层并集恒等于全模型（无黑、无变暗、无双层叠影）；
            //     e=1 ⇒ 颗粒 0 颗、splat 全量（L4 逐位红线）。
            //   e 即 m15 交接进度（skelScale 反解 revealEase(skp)），单一真源、无第二时钟。
            //   ★ 设计契约：规范 §6.5.2-1「并集不变量」——改成 alpha 淡出会立刻复现变暗黑屏。
            //   【历史病灶存档】旧 alpha=(1-e)² + splat 恒钉 0 ⇒ 两边都不画 = 黑屏（用户实锤）。
            _layer.xfade = e;                       // 语义 = 凝结进度（state() 取证口径沿用）
            _layer.alpha = 1;                       // 颗粒恒满亮度（凝结用 base 分段，不再淡出）
            if (e <= 0.001) {
                if (prim.base !== 0) prim.base = 0;
                prim.count = Math.max(0, Math.min(count, Math.round(k)));
            } else {
                var _cbase = Math.min(count, Math.round(e * count));
                if (prim.base !== _cbase) prim.base = _cbase;
                prim.count = Math.max(0, count - _cbase);
            }
            _layer.revealed = prim.count;
            _layer.active = count > 0 && prim.count > 0;
            // ★★ 2026-10-20 P0-12 修复：**交接淡化从未真正下发**。
            //   旧代码只算 `_layer.alpha`（内部变量），材质 `uAlpha` 在 build 时定为 1 后再没更新
            //   ⇒ 交接期本层不淡出，L4 与 splat 双层叠影。
            // ★★ P0-13 修复：**alpha≈0 必须停画**，不能只靠透明。
            //   本层 depthWrite=true（硬点暗隙的本质）⇒ alpha=0 的片元照样**写深度**
            //   ⇒ 变成一块「隐形遮挡板」，把后面已接管的 splat 挡住。
            //   实测：L4 帧 litRatio 由基线 0.9999 掉到 0.8676（缺 13% 画面）。
            //   ⇒ L4/交接完成后 `prim.count=0`（不提交绘制），深度不再参与。
            var _a = _layer.alpha * DUST_OPACITY;
            _layer.alphaOut = _a;
            if (_layer.material) _layer.material.setParameter('uAlpha', _a);
            // ★★ 2026-10-20 分层语义（用户定稿）：「L1 = 微尘颗粒轮廓（灰白）→ L2 = 色彩逐渐填充」。
            //   m15 的 colorMix 起点是 DUST_COLOR_TINT（≈0.35，不是 0）⇒ 先归一到 0 再驱动，
            //   否则 L1 一开始就带三成彩色，与「先轮廓后上色」的分层观感不符。
            if (_layer.colorMode > 0 && _layer.material) {
                var _cm = Number(ph.colorMix);
                if (!Number.isFinite(_cm)) _cm = 0.35;
                var _cmN = Math.max(0, Math.min(1, (_cm - 0.35) / 0.65));
                _layer.material.setParameter('uColorMix', _cmN);
                _layer.colorMixIn = Math.round(_cmN * 1000) / 1000;
            }
            if (_a <= 0.001) {
                prim.count = 0;                 // ★ 彻底停画（不是"看不见"，是"不画"）
                _layer.revealed = 0;
            }
            // ★★ 审查 P0-2 的新鲜度锚：只有真正走到这里（推进过 prim.count / alpha）才算
            //   「sync 还活着」。m14 停调 sync（phase='off' / m15 未就绪 / 换模型空窗）时，
            //   让位闸靠这个时间戳自动让位 ⇒ 防 splat 被陈旧 revealed 永久隐藏（黑屏）。
            _lastSyncAt = (typeof performance !== 'undefined' && performance.now)
                ? performance.now() : Date.now();
        } catch (e) { /* fail-soft */ }
    }

    /**
     * 回收本层（幂等）：摘节点 + destroy mesh/material + 清 centers 引用 + 复位全部字段。
     *
     * ★★ 2026-10-20 P0-15：抽成**模块级函数**并接到「换模型」检测上。
     *   此前只有 `API.dispose` 一份实现、且**全库 0 处调用**（规范写的
     *   「L4 后必须 dispose 释放 VB/IB」从未接线）⇒ 换模型后 `_layer` 仍指向
     *   已销毁 entity 的 `prim`，新模型把 count 写进野对象（或永久 0 点）。
     */
    /**
     * ★★ 2026-10-20 图案切换：按新的图案序（m22 rank）**重排顶点缓冲**。
     *   只重排、不重建资源（VB 复用 setData），因此切换时不会掉帧到黑；
     *   重排后 `prim.count` 归零，本帧起按新图案从 L1 水位重新生长（配合 m24 的 L1 重播）。
     * @param {Uint32Array} ranks m22 暴露的 rank（rank[splatId]=第几个显形）
     */
    function reorderLayer(ranks) {
        try {
            var count = _layer.count, raw = _layer.rawCenters;
            if (!raw || !_layer.vb || !(count > 0)) return false;
            if (ranks) _layer.orderRef = ranks;      // ★ 契约：必须与 m22 纹理序同源（规范 §6.5.2-2）
            var _ord = orderedIndices(count);
            var data = new Float32Array(count * 4);
            for (var i = 0; i < count; i += 1) {
                var si = _ord[i] * 3;
                data[i * 4] = raw[si];
                data[i * 4 + 1] = raw[si + 1];
                data[i * 4 + 2] = raw[si + 2];
                data[i * 4 + 3] = _ord[i];
            }
            _layer.vb.setData(data);
            if (_layer.prim) _layer.prim.count = 0;
            _layer.revealed = 0;
            _orderRev += 1;
            console.log(TAG + ' 🔀 图案序已切换（orderSrc=' + (_layer.orderSrc || '?')
                + '，顶点序重排 ' + count + ' 点，将从 L1 按新图案重播）');
            return true;
        } catch (e) {
            console.warn(TAG + ' ⚠️ 图案序重排失败（保持旧序，画面不受影响）: ' + (e && e.message));
            return false;
        }
    }

    function disposeLayer(keepCenters) {
        try {
            if (_layer.entity && _layer.entity.parent) _layer.entity.parent.removeChild(_layer.entity);
            // ★ 审查 P1-6：只 removeChild 会留下 render 组件与 MeshInstance 引用 ⇒ destroy entity
            //   （会级联销毁其组件；mesh/material 已在上面单独 destroy，无双重释放风险）
            try { if (_layer.entity && _layer.entity.destroy) _layer.entity.destroy(); } catch (e0d) { /* 静默 */ }
            if (_layer.mesh) _layer.mesh.destroy();
            if (_layer.material) _layer.material.destroy();
            // ★ 资源卫生：释放 m10 暴露的 centers 出口引用（raw 约 36MB + entity），
            //   避免终态后仍被 window 长期持有（尤其同一 iframe 内重复开关模型时）。
            //   ⚠️ `keepCenters=true`（换模型路径）**必须保留**——新模型刚由 m10 写入，
            //   清了就永远等不到第二次写入（m10 只在加载 .then 里写一次）⇒ 死锁。
            if (!keepCenters) {
                try { if (typeof window !== 'undefined') window.__wbCenters = null; } catch (e1) { /* 静默 */ }
            }
        } catch (e) { /* 静默 */ }
        _layer.built = false;
        _layer.ready = false;
        _layer.active = false;
        _layer.entity = null;
        _layer.mesh = null;
        _layer.material = null;
        _layer.ib = null;
        _layer.vb = null;                    // ★ 审查 P1-6：漏了它 ⇒ state() 报已释放却仍持有引用
        _layer.mi = null;
        _layer.prim = null;                  // ★ 引用随网格一起失效，防下轮读到野对象
        _layer.revealed = 0;
        _layer.alphaOut = 0;
        _layer.count = 0;                    // ★ 审查 P1-6：不同位 ⇒ state() 报 count=3000000 与 built:false 自相矛盾
        // ★ 2026-10-20：图案序/交接状态一并复位，否则重建后 old rank 引用会让重排被误跳过
        _layer.rawCenters = null;
        _layer.orderRef = null;
        _layer.xfade = 0;
        _layer.reason = 'disposed';
    }

    window.__wbPoints = {
        active: function () {
            return !!(_layer.built && _layer.ready && _layer.active);
        },
        /**
         * 让位闸：MODE=1 接管期隐藏 splat 层；MODE=2（排障）恒 null ⇒ 零回归。
         * ★★ 2026-10-20 P0-9 硬闸：必须同时满足 `revealed > 0`（本层**真的画出了点**）。
         *   实测教训：只有 active（逻辑态）为真时就让位 ⇒ 本层 0 点 + splat 被隐藏 =
         *   整屏只剩背景（狮子山实测 L1 帧 luma=2，近乎纯黑）。让位的前提是"有人接班"。
         * ★★ 2026-10-20 审查 P0-2 新鲜度闸：`revealed/active` 只在 syncFromPhase 里更新，
         *   而 m14 的 sync 有 `phase!=='off'` 闸门——一旦 phase 变 'off'（reset/换模型/脚本
         *   复位）或 m15 未就绪，sync **停调**但 pushUniform 每帧仍读本闸 ⇒ 陈旧 revealed>0
         *   会让 splat **永久隐藏**（黑屏）。⇒ sync 停摆超 500ms 立刻让位。
         */
        /**
         * @param {number} [baseRk] splat 层原本要用的 revealK（m14 的 stats.revealK，0~1）
         *   ★★ 2026-10-21 凝结式交接：返回值 = **凝结前沿**（揭示前 e 段），不再是 alpha 互补。
         *   · L1/L2（e≈0）⇒ 0：颗粒独占，splat 全隐藏（双层叠影的根源）
         *   · L3 凝结期 ⇒ base·e：splat 按同一混合图案序揭示前 e 段；颗粒层画未凝结尾段
         *     （prim.base 后移）⇒ 两层并集恒等于全模型，写实"从颗粒里凝出来"
         *   · e≥0.999 ⇒ null：放行 m14 原值（全量，L4 逐位红线）
         *   · sync 停摆 >500ms ⇒ null（新鲜度闸，防陈旧值永久隐藏 splat = 黑屏）
         */
        overrideRevealK: function (baseRk) {
            if (!(MODE === 1 && this.active() && _layer.revealed > 0)) return null;
            var _now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            if (_now - _lastSyncAt > 500) return null;
            var cnd = Number(_layer.xfade) || 0;
            if (cnd <= 0.001) return 0;                   // L1/L2：颗粒独占
            var base = Number(baseRk);
            if (!Number.isFinite(base)) base = 1;         // 调用方漏传 ⇒ 按满水位（宁可多不可黑）
            var v = Math.max(0, Math.min(1, base * cnd));
            return v >= 0.999 ? null : v;                 // 凝结完成 ⇒ 放行原值
        },
        sync: function (ph) { syncFromPhase(ph); },
        /** 显式释放（幂等）：置 dead ⇒ 不再自动重建；换模型路径会用宿主检测自动复位 */
        dispose: function () { disposeLayer(); _layer.dead = true; _layer.reason = 'disposed(manual)'; },
        state: function () {
            return {
                mode: MODE,
                wd: { lit: _wd.lit, bad: _wd.bad, done: _wd.done },
                built: _layer.built,
                ready: _layer.ready,
                active: _layer.active,
                count: _layer.count,
                revealed: _layer.revealed,
                alpha: +_layer.alpha.toFixed(3),
                // ★ 真正下发到材质的 alpha（= 交接系数 × DUST_OPACITY）。
                //   只报 _layer.alpha 会让人误以为「淡化已生效」，实际旧代码从未写材质（P0-12）。
                alphaOut: +((_layer.alphaOut != null ? _layer.alphaOut : 0)).toFixed(3),
                // ★ 取证用：本层实际下发的屏幕点径（px）。裸 state 里没有它时，
                //   "双钳制到底取值多少"只能靠猜 ⇒ 探针无法分辨参数假生效。
                px: TUNING.maxPx,
                // ★ 审查 P2-1：本轮 3 个 P1（giveup/dead 锁死/换模型未检出）都只能靠 reason
                //   一个字符串反推 ⇒ 补齐排障字段。
                dead: _layer.dead,
                tries: _tries,
                host: !!(_layer.entity && _layer.entity.parent),
                vramMB: _layer.count ? Math.round(_layer.count * 16 / 1048576) : 0,
                // ★ 2026-10-20 彩色颗粒：取证字段（0 灰白 / 1 SOG_V2 / 2 V1）
                colorMode: _layer.colorMode || 0,
                // ★ 2026-10-20 图案序/交接取证：orderSrc=pattern 才是「按图案生长」；
                //   xfade=0 本层独占 / 0<x<1 交叉淡化中 / 1 已交给 splat。
                orderSrc: _layer.orderSrc || 'random',
                orderRev: _orderRev,
                xfade: +((_layer.xfade != null ? _layer.xfade : 0)).toFixed(3),
                reason: _layer.reason
            };
        },
        /** 运维调参：tune({ maxPx: 3.2, minPx: 1.3, gain: 1.2 })；越界回默认 */
        tune: function (patch) {
            try {
                for (var k in patch) {
                    if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
                    if (!Object.prototype.hasOwnProperty.call(TUNING, k)) continue;
                    if (!Object.prototype.hasOwnProperty.call(TUNING_DEFAULTS, k)) continue;
                    TUNING[k] = patch[k];
                }
                sanitize();
                // ★★ 2026-10-20 P0-17：**必须写回材质**。
                //   旧实现只改 `TUNING`（模块内变量），而材质参数只在 buildLayer 里设一次，
                //   之后再没人改 ⇒ `tune()` 是**死 API**（探针/运维调参全部静默无效，
                //   与 rate/edgeLead 属同一类「声明了但没实现」的假参数）。
                //   PlayCanvas 的 ShaderMaterial.setParameter 直接改 uniform，无需 update()（update 会重建 shader）。
                var m = _layer.material;
                if (m) {
                    m.setParameter('uMinPtPx', TUNING.minPx);
                    m.setParameter('uMaxPtPx', TUNING.maxPx);
                    m.setParameter('uGain', TUNING.gain);
                }
                return true;
            } catch (e) { return false; }
        },
        get tuning() { return TUNING; },
        get domain() { return DOT_SAFE_DOMAIN; }
    };

    // ★ 2026-10-20 加 build 指纹：曾有「文件已改但运行时仍是旧逻辑」的排查困境
    //   （curl 返回新内容、浏览器却跑旧行为）——指纹一眼判定加载的是新是旧。
    // ★ href 取证：排除「父页透传 wbpts=0」或「URL 缓存副本」类问题——打印本模块真实执行环境
    console.log(TAG + ` 就绪 build=20261020n-modeV（MODE=${MODE}，href=${String(location.href).slice(0, 150)}）`);
})();
