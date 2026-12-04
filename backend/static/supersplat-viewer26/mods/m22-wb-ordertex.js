/**
 * m22-wb-ordertex.js —— P2：引擎侧「独立 uWbOrder 显形序纹理通道」
 *
 * ── 为什么需要它（方案 docs/04-开发文档/L1-L4可插拔特效架构设计方案-v1.0.md §9.2 / §9.4）──
 * 现状显形闸门有两个分支：
 *   · uWbHash=0：闸门判 `float(splatId) >= uRevealK` —— **依赖字节重排**把「数据行号」
 *     变成显形槽位（m14-wb-order）。只有 `.splat` 能重排：`.spz`(gzip+NGSP 量化)/`.ksplat`
 *     (JSON 头+分段)/SOG(ZIP) 一律走不成 ⇒ 回落到哈希分支。
 *   · uWbHash=1（SOG/meta.json）：对 splatId 做 PCG 哈希散布。**只有一种固定序**
 *     （均匀随机），表达不了「条纹 / 分块 / 花形 / 径向」等任意显形序。
 *
 * ★ 而 `splatOrder` **绝不能拿来当显形序**（源码级陷阱，方案 §9.2 明写）：
 *   1) 它是 front-to-back **排序纹理**，随相机每帧变 ⇒ 已显形的点会变回未显形（闪烁）；
 *   2) 它同时承担 3DGS 的 **alpha 混合排序**，覆盖它 = 透明混合错乱。
 *
 * ⇒ 正解：新增**独立通道** `uWbOrder`（CPU 生成的 Uint32 置换纹理），
 *   沿用 splatOrder 完全相同的生成/上传方式，但 splatOrder 一个字节都不动。
 *
 * ── 本模块做了什么 ────────────────────────────────────────────────────
 *  · 在 `GSplatQuadRenderer.prototype.update(count, textureSize)` 钩子拿到真·点数/纹理尺寸
 *    （m13 已用同一钩子，见 m13-progressive.js:100），避免任何「猜点数的」行为；
 *  · CPU 生成 `rankBySlot`：slot → 显形序水位（**严格双射**，终态全量的唯一保证）；
 *  · 上传为 `PIXELFORMAT_R16U` 纹理（走 `Texture.createDataTexture2D`，与引擎
 *    `resource.streams.createTexture` 同一条路），`uWbOrderSize` = 纹理宽；
 *  · shader 闸门（由 m14-wb-reveal 注入）改为优先查表：
 *        rank = texelFetch(uWbOrder, ivec2(source.order % uWbOrderSize, …)).r;
 *        if (float(rank) >= uRevealK) return false;
 *    ⇒ **所有格式**、**任意策略**都能用同一套闸门，且数据本体一个字节都不动。
 *
 * ── 默认关闭 ⇒ 零回归 ──────────────────────────────────────────────────
 *  `?wfbo=1`（或 `window.__wbOrderTexOn = true`）才启用；未启用时
 *  `uWbOrderReady` 恒为 0 ⇒ shader 走原分支，与改动前**逐帧一致**。
 *  任何异常（纹理建不出来 / 置换非双射 / WebGPU 路径）⇒ 直接 `ready=false` 降级。
 *
 * ── 为什么默认序用「随机置换」而不是 m14-wb-order 那套空间序 ──────────────
 *  随机置换对任意前缀给出的都是**数据下标上的均匀随机子集**；
 *  而数据下标本身在点集里与空间强相关（.splat 是 Morton 序、SOG 是行主序）
 *  ⇒ 随机子集 ⇒ 空间上均匀铺开，与「空间 stripe」观感等价，却**零位置读取、零排序**。
 *  好处：不碰数据、不限格式、O(N) 无位置读取。
 *  ★ 实测 7M 点仍需约 2s（洗牌 + 全域混合 + 量化）；若叠加 radial 策略键则约 6.5s
 *    ⇒ 2026-11-21 起改为「海报撤下后异步分帧构建」，不再阻塞首帧（详见 attach 注释）。
 *  ★ 未来 P3 策略（radial/noise/heart…）只需注册 `window.__wbOrderTexGen`，
 *    返回同口径的 rankBySlot，本模块与 shader 一行都不用改（可插拔底座的落点）。
 */
(function () {
    'use strict';

    var TAG = '[wb:ordertex]';
    if (!window.__wbOrderTexProbe) window.__wbOrderTexProbe = true; // re-apply 探针

    var stats = {
        installed: false, ready: false, building: false,
        count: 0, texW: 0, texH: 0, bytes: 0, seed: 0, reason: '',
        // ★★ samplerBound：m14 **只有看到它为 true 才声明 uWbOrder 这个 usampler2D**。
        //    WebGL 铁律：sampler 一旦声明，整条 draw 期间它必须绑着**同类型**（unsigned）的纹理；
        //    没绑 ⇒ GL_INVALID_OPERATION「Mismatch between texture format and sampler type」
        //    ⇒ 每次 glDrawElementsInstanced 报错 ⇒ 整屏黑（2026-10-02 对照组实测坐实：
        //    开关两组一起黑，极易被误判成「P2 弄坏了画面」，实际是「声明了却没绑」）。
        //    ⇒ 绑定与声明绑死成对：声明前必先占位绑好 1×1 R32U。
        samplerBound: false, texObj: null
    };

    /** 只暴露只读状态（验收脚本只认 installed/ready/count/texW/texH） */
    window.__wbOrderTex = {
        installed: false,
        state: function () {
            return {
                installed: stats.installed, ready: stats.ready, building: stats.building,
                samplerBound: stats.samplerBound,
                count: stats.count, texW: stats.texW, texH: stats.texH, bytes: stats.bytes,
                seed: stats.seed, reason: stats.reason
            };
        }
    };

    // ── 开关（★ 2026-10-04 转正：默认开启）────────────────────────────────
    //   为什么转正（用户需求驱动）：字节重排（m14-wb-order）只覆盖 `.splat` 一种格式，
    //   .ply/.spz/.ksplat/SOG(meta.json) 全部落哈希分支 ⇒ 形状策略（block/ring/disc/wedge…）
    //   对它们**结构性无效**。而本通道按 splatId 查表、与字节布局无关 ⇒ 是「所有格式
    //   都能选特效」的唯一实现。P2 期默认关是为零回归；其后的 paired bind/declare
    //   （ensureBound 早于编译 + 非双射/超限/建纹理失败三重降级）已经过 verify-wb-fx-panel /
    //   verify-wb-strategies / _check-inject 全绿验证 ⇒ 转正风险可控。
    //   逃生口：`?wfbo=0`（或 window.__wbOrderTexOn=false）可关，回落哈希/索引原分支。
    var on = !(window.__wbOrderTexOn === false) && !/[?&]wfbo=0\b/.test(location.search);
    if (!on) {
        window.__wbOrderTex = {
            installed: false,
            // ★ 未启用 ⇒ samplerBound 恒 false ⇒ m14 **根本不声明 uWbOrder sampler**
            //   （此时与原引擎逐帧一致，零回归）
            state: function () { return { installed: false, ready: false, samplerBound: false, count: 0, texW: 0, texH: 0, bytes: 0, seed: 0, reason: 'disabled' }; }
        };
        console.log(TAG + ' ⏸ 未启用（默认开；?wfbo=0 或 __wbOrderTexOn=false 可关）');
        return;
    }

    var core = window.__wbCore;
    if (!core) {
        stats.reason = 'missing-core';
        console.warn(TAG + ' ❌ 未找到 __wbCore，uWbOrder 通道不启用（画面正常，涨幅走原哈希/索引闸门）');
        return;
    }
    if (!core.enabled) {
        stats.reason = 'core-disabled';
        console.log(TAG + ' ⏸ 未启用（core 总开关关闭，桌面端不受影响）');
        return;
    }
    // ★ 纹理通道只在 WebGL 侧有意义：闸门是 GLSL 注入，WGSL 分支（m19 已实锤零接管）
    //   拿不到 uWbOrder ⇒ 建了也是白建，还会白占 count×4 显存。
    if (typeof Texture === 'undefined' || typeof Texture.createDataTexture2D !== 'function') {
        stats.reason = 'no-texture-factory';
        console.warn(TAG + ' ❌ Texture.createDataTexture2D 不可用，uWbOrder 通道不启用');
        return;
    }

    /** 纹理上限：count×4 字节；超过则降级（内存安全，与 m14-wb-order 的 MAX_REORDER_POINTS 同思路） */
    var MAX_ORDER_POINTS = 24e6;         // 24M × 2B(R16U) ⇒ 显存 48MB（旧 R32U 时代 8M 就顶到 32MB）

    /**
     * 取 `PIXELFORMAT_R16U`（vendor-engine.js:3770 `const PIXELFORMAT_R16U = 35`，
     * 与 :3877 的 `{ name:'R16U', size:2, isUint:true }` 同一条真源；经典 script 的顶层
     * const 在全局词法环境里，跨 script 直接按裸名可见）。
     * ★ 拿不到就**不猜数字**（本项目铁律：格式能力必须按容器真身判定，禁想当然）⇒ 直接降级。
     * ★★ 2026-11-01 序纹理由 R32U 改 R16U：rank 存成 0~65535 的**归一化码**，
     *    每点省 2 字节 ⇒ 同样 48MB 能装 24M 点（旧口径 8M 就到顶，哈美术馆 10.59M、
     *    刘祠 17.09M 因此整条图案通道被关掉，显形退回哈希序，19 个图案看起来一模一样）。
     *    量化粒度 = count/65535（17M 点 ⇒ 261 个点同批显形），肉眼不可分辨。
     */
    var FMT_R16U = (typeof PIXELFORMAT_R16U !== 'undefined') ? PIXELFORMAT_R16U : null;
    if (FMT_R16U === null) {
        stats.reason = 'no-r16u-constant';
        console.warn(TAG + ' ❌ 取不到 PIXELFORMAT_R16U 常量，uWbOrder 通道不启用（宁可没渐进）');
        return;
    }

    // ★★ 2026-11-21 分帧切片底座（与 m23 同一套驱动）：7M 点构建在首帧前同步跑会阻塞 7.3s。
    //    SLICE_POINTS=128K ⇒ 每片约 70~120ms；让出用 MessageChannel（无 setTimeout 4ms 钳制，
    //    64K+setTimeout 实测把墙钟从 6.5s 拉到 30s）。
    var SLICE_POINTS = 131072;
    function driveSync(gen) { var r; for (;;) { r = gen.next(); if (r.done) return r.value; } }
    async function driveAsync(gen, yieldFn) {
        var r = gen.next();
        while (!r.done) { await yieldFn(); r = gen.next(); }
        return r.value;
    }
    var _mc = (typeof MessageChannel !== 'undefined') ? new MessageChannel() : null;
    var _mcQ = [];
    if (_mc) _mc.port1.onmessage = function () { var f = _mcQ.shift(); if (f) f(); };
    function nextTick() {
        return new Promise(function (res) {
            if (_mc) { _mcQ.push(res); _mc.port2.postMessage(0); }
            else setTimeout(res, 0);
        });
    }
    function atSlice(i) { return (i & (SLICE_POINTS - 1)) === (SLICE_POINTS - 1); }

    /** rank(0..count-1) → 16 位归一化码；多出来的槽位保持 0（shader 先按 splatId<count 过滤，不会渲染） */
    function* quantize16Steps(rank, count, w, h) {
        var buf = new Uint16Array(w * h);
        var scale = count > 1 ? 65535 / (count - 1) : 0;
        for (var i = 0; i < count; i++) {
            buf[i] = Math.round(rank[i] * scale);
            if (atSlice(i)) yield 0;
        }
        return buf;
    }
    function quantize16(rank, count, w, h) { return driveSync(quantize16Steps(rank, count, w, h)); }
    /** 默认随机种子（可 ?wfbo=seed=123 覆盖 ⇒ 同种子同序，便于 A/B 复现） */
    var DEFAULT_SEED = 0x9e3779b9;

    function seedFromQuery() {
        var m = /[?&]wfbo=seed=(\d+)/.exec(location.search);
        return m ? (Number(m[1]) % 4294967296) >>> 0 : DEFAULT_SEED;
    }

    /**
     * 生成**降级用的随机置换**：`rank[splatId]` = 该点的显形序（∈[0,count)）。
     * ★ 契约（与桌面 fxStrategies 同口径、与 m23.buildRankFromKeys 同形）：
     *   必须是 **[0,count) 上的严格双射**。非双射 ⇒ 某些点永远轮不到 ⇒ 终态非全量（红线）。
     *
     * ★★ 下标口径（2026-10-02 P1-2 修正）：这里**必须在 splatId（数据下标）空间 shuffle**。
     *   第一版是「draw slot 空间」—— 把 `perm[slot] = slot` 洗牌 ⇒ 得到 `rank[slot]`，
     *   而 m23 的策略路径产出的是 `rank[splatId]`。两条路径都走 `buf.set(rank)` 上传，
     *   下游 m14 又按 **splatId** 索引 ⇒ **降级路径与策略路径的 rank 含义不同**。
     *   随机二者在观感上等价（所以从没暴露成 bug），但口径不统一就是定时炸弹：
     *   一旦有人改回 slot 索引或换判据，降级路径会静默变成「只亮随机槽位」。
     *   现改为：shuffle 只作用在 `order[]`（待揭示的 splatId 序列）的值上，
     *   再反推 `rank[order[p]] = p` ⇒ 索引空间与 m23 完全一致、seed 可复现。
     */
    function* buildRankByIdSteps(count, seed) {
        if (!(count > 0)) return null;
        var order = new Uint32Array(count);
        var i;
        for (i = 0; i < count; i += 1) {
            order[i] = i >>> 0;
            if (atSlice(i)) yield 0;
        }
        // ★ Xorshift32 + Fisher-Yates（纯整数、可复现、不碰 Math.random ⇒ 同种子同序）
        var s = seed >>> 0 || 1;
        for (i = count - 1; i > 0; i -= 1) {
            s ^= s << 13; s >>>= 0;
            s ^= s >>> 17;
            s ^= s << 5; s >>>= 0;
            var j = s % (i + 1);
            var t = order[i]; order[i] = order[j]; order[j] = t;
            if (((count - i) & (SLICE_POINTS - 1)) === (SLICE_POINTS - 1)) yield 0;
        }
        // order[p] = 第 p 个显形的 splatId ⇒ rank[order[p]] = p
        var rank = new Uint32Array(count);
        for (i = 0; i < count; i += 1) {
            var v = order[i];
            if (v >= count) return null;                // 越界（Fisher-Yates 结构上不会，防御式）
            rank[v] = i;
            if (atSlice(i)) yield 0;
        }
        for (i = 0; i < count; i += 1) {               // ★ 非双射 ⇒ 绝不启用
            if (rank[i] >= count || order[rank[i]] !== i) return null;
            if (atSlice(i)) yield 0;
        }
        return rank;
    }
    function buildRankById(count, seed) { return driveSync(buildRankByIdSteps(count, seed)); }

    /**
     * 外部策略（P3 接入点）：返回同口径 rankBySlot，不返回则用上面的随机置换。
     * ★ 契约（两个 mod 必须同形，否则纹理按错空间解读）：
     *   返回 `Uint32Array(count)`，其中 **`out[x]` = 下标 x 这个东西的显形序 ∈[0,count)**。
     *   至于「x 是 draw slot 还是 splatId」由**下游解读方**决定：
     *   · m14 闸门以 **splatId** 为索引（P2 定案）⇒ 语义 = 该 splat 第几个显形；
     *   · m22 自己的 buildRankById（降级随机置换，2026-10-02 已从「按 slot shuffle」改为
     *     **按 splatId shuffle**）与 m23 同口径 ⇒ 两条路径的 rank 都是 `rank[splatId]`。
     *   m23 的策略走 splatId 口径（空间显式序的前提），所以 m14 必须继续用 splatId 索引。
     *   一旦 m14 换回 slot 索引：m22 的随机置换照旧能跑（掩盖问题），m23 的 radial/noise/
     *   shape:* 会**静默退化成随机** ⇒ 别动，_check-inject.mjs 已锁死这条红线。
     */
    function buildFromStrategy(count) {
        var gen = window.__wbOrderTexGen;
        if (typeof gen !== 'function') return null;
        try {
            var out = gen(count);
            if (!out || out.length !== count) {
                console.warn(TAG + ' ⚠️ __wbOrderTexGen 返回的数组长度不等于 count，忽略（降级随机置换）');
                return null;
            }
            return out;
        } catch (e) {
            console.warn(TAG + ' ⚠️ __wbOrderTexGen 抛错，降级随机置换: ' + (e && e.message));
            return null;
        }
    }

    /**
     * ★★ 2026-10-21 全域渐密混合（用户 demo 猫 6 帧定稿：填充必须全域渐密，不得区域黑块）。
     *   `key = 0.65·rankNorm + 0.35·randNorm`，计数排序（O(n)，1024 桶）⇒ 仍是严格双射：
     *   宏观跟随图案（图案区先密、先完成，凝结波也沿图案推进），微观全域铺开。
     *   ★★ 调用纪律（血泪教训）：**attach（首次建）与 rebuild（切图案）两条路径都必须调用**，
     *   且两条路径都要写回 `window.__wbOrderTexRanks`。
     *   【不遵守的后果】rebuild 只换纹理不换导出 ⇒ ① m31 检测不到引用变化 ⇒ 从不重排
     *   （用户实测「每个图案都一样」）；② 颗粒层（旧混合序）与纹理（新纯图案序）**不同源**
     *   ⇒ 凝结式交接的两段不再互补 ⇒ **黑洞**。
     *   ★ 设计契约：规范 §6.5.2-2「同源不变量」（本函数是唯一允许生成显形序的地方）。
     * @param {Uint32Array} rank 纯图案序（rank[splatId] = 第几个显形）
     * @returns {Uint32Array|null} 混合后的 rank；null = 失败（调用方应保留原 rank）
     */
    function* mixRankSteps(rank, count) {
        if (!rank || rank.length !== count) return null;
        try {
            var _rnd = yield* buildRankByIdSteps(count, stats.seed);   // 随机排列（固定种子，观感可复现）
            if (!_rnd) return null;
            var _rndPos = new Uint32Array(count);
            var _i, _j;
            for (_i = 0; _i < count; _i += 1) {
                _rndPos[_rnd[_i]] = _i;
                if (atSlice(_i)) yield 0;
            }
            var _B = 1024, _cnt = new Uint32Array(_B), _key = new Uint16Array(count);
            for (_j = 0; _j < count; _j += 1) {
                var _kb = Math.floor((0.65 * (rank[_j] / count) + 0.35 * (_rndPos[_j] / count)) * _B);
                if (_kb >= _B) _kb = _B - 1;
                _key[_j] = _kb;
                _cnt[_kb] += 1;
                if (atSlice(_j)) yield 0;
            }
            var _start = new Uint32Array(_B), _acc = 0;
            for (_i = 0; _i < _B; _i += 1) { _start[_i] = _acc; _acc += _cnt[_i]; }
            var _ord = new Uint32Array(count), _fill = _start.slice();
            for (_j = 0; _j < count; _j += 1) {
                _ord[_fill[_key[_j]]++] = _j;
                if (atSlice(_j)) yield 0;
            }
            var _rank2 = new Uint32Array(count);                  // 转回 rank 语义
            for (_i = 0; _i < count; _i += 1) {
                _rank2[_ord[_i]] = _i;
                if (atSlice(_i)) yield 0;
            }
            return _rank2;
        } catch (eMx) {
            console.warn(TAG + ' ⚠️ 混合序失败（用纯图案序，可能出现区域黑块）: ' + (eMx && eMx.message));
            return null;
        }
    }
    function mixRank(rank, count) { return driveSync(mixRankSteps(rank, count)); }

    /**
     * ★ 绑定 tex 到材质 —— **与 shader 声明成对的关键一步**。
     *   m14 只有看到 `__wbOrderTex.state().samplerBound === true` 才声明 `usampler2D uWbOrder`；
     *   反过来这里的绑定一旦失败就把 samplerBound 复位 ⇒ m14 下次注入不会再声明（双保险）。
     */
    function bindTex(rend, tex, w, h) {
        stats.texObj = tex; stats.texW = w; stats.texH = h;
        stats.samplerBound = true;
        window.__wbOrderTex.samplerBound = true;
        window.__wbOrderTexTex = tex;      // ★ 让 m14 每帧能就地替换（占位 → 真序纹理），sampler 永不断绑
        try {
            rend._material.setParameter('uWbOrder', tex);
            rend._material.setParameter('uWbOrderSize', w);
        } catch (e) {
            console.warn(TAG + ' ⚠️ uWbOrder 参数写入失败，降级: ' + (e && e.message));
            stats.samplerBound = false;
            window.__wbOrderTexTex = null;
            window.__wbOrderTex.samplerBound = false;
            return false;
        }
        return true;
    }

    /**
     * 建纹理并挂到材质上。
     * @param {object} renderer GSplatQuadRenderer（有 _material / device）
     * @param {number} count    真·点数
     * @param {*} size          引擎给的 textureSize —— ★ 引擎里它是**单个数字（纹理宽）**不是 Vec2！
     *     实证：vendor-engine.js:58174 `this.textureSize = cap > 0 ? Math.ceil(Math.sqrt(cap)) : 1`，
     *     且 :59254 直接 `setParameter("splatTextureSize", textureSize)`；
     *     行主序布局由 :63019 `ivec2(idx % splatTextureSize, idx / splatTextureSize)` 定死。
     *     （第一版按 Vec2 取 size.x ⇒ w=0 ⇒ bad-texture-size，真实浏览器实测坐实）
     */
    var lastRenderer = null;      // ★ attach 里记下 renderer，供运行时重建（__wbOrderTexRebuild）用
    var buildSeq = 0;             // ★ 2026-11-21 竞态守卫：模型切换/重新构建时，旧异步结果不得绑定
    /**
     * ★★ 2026-11-21 attach 改为**异步分帧**（返回 Promise<boolean>）：
     *   旧实现把 gen(4.3s)+mix(2.1s)+quant 全塞在首帧的 update() 里 ⇒ 7M 点模型首帧被推迟 7.3s
     *   （海报要多盖 7s）。现在生成/混合/量化都经 generator 分片，每 64K 点让出一次主线程；
     *   构建期间 uWbOrderReady=0（m14 走哈希/原分支），纹理就绪后再绑定。
     *   ★ 质量不变：算法与顺序完全同前，只是把长任务切开。
     */
    async function attach(renderer, count, size) {
        if (!renderer || !renderer._material || !renderer.device) { stats.reason = 'no-material'; return false; }
        var mySeq = ++buildSeq;
        lastRenderer = renderer;
        var w = Number(size);
        if (!(w > 0)) w = Math.ceil(Math.sqrt(count));   // 兜底走引擎同公式（vendor:4509 calcTextureSize）
        var h = Math.ceil(count / w);
        if (!(h > 0) || w * h < count) { stats.reason = 'bad-texture-size'; return false; }

        // ★ 2026-11-21 分段计时（永久诊断）：7M 点曾在这段同步代码里阻塞首帧 7.3s，
        //   必须能一眼看出是「策略生成 / 混合 / 量化上传」哪一段，而不是再靠猜。
        var _tGen = performance.now();
        // ★ 降级路径用**按数据下标**的随机置换（与 m23 策略路径同口径，见 buildRankById 注释）
        var rank = null;
        try {
            rank = (typeof window.__wbOrderTexGenAsync === 'function')
                ? await window.__wbOrderTexGenAsync(count, nextTick)
                : (buildFromStrategy(count) || buildRankById(count, stats.seed));
        } catch (eG) {
            console.warn(TAG + ' ⚠️ 策略异步生成异常，回落随机置换: ' + (eG && eG.message));
            rank = null;
        }
        if (mySeq !== buildSeq) return false;
        if (!rank) rank = await driveAsync(buildRankByIdSteps(count, stats.seed), nextTick);
        var _tMix = performance.now();
        // ★★ 2026-10-21 全域渐密混合（详见 mixRank 注释：attach 与 rebuild 两条路径**都必须**走）
        var mixed = await driveAsync(mixRankSteps(rank, count), nextTick);
        rank = (mixed && mixed.length === count) ? mixed : rank;
        var _tQuant = performance.now();
        if (mySeq !== buildSeq) return false;
        // ★★ 2026-10-20 图案序复用出口：把 CPU 侧 rank 暴露给 m31 POINTS 微尘层。
        //   rank 语义 = `rank[splatId] = 第几个显形`（已混合），m31 取逆排列即得显形顺序；
        //   ★ 每次重建都会生成**新数组引用** ⇒ m31 以引用比较即可感知「图案被切换」。
        try { window.__wbOrderTexRanks = rank; } catch (eR) { /* 静默：不影响纹理通道 */ }
        if (!rank) {                                   // 双射校验失败 ⇒ 绝不启用（红线）
            console.warn(TAG + ' ⛔ 置换非双射，uWbOrder 通道不启用（宁可没渐进，也不能终态漏点）');
            stats.reason = 'not-bijective';
            return false;
        }
        /** 建纹理 + 立刻绑定（占位与真纹理同一条路） */
        function makeTex(rend, w_, h_, buf_, tag) {
            var tex = null;
            try {
                tex = Texture.createDataTexture2D(rend.device, tag, w_, h_, FMT_R16U, [buf_]);
            } catch (e) {
                console.warn(TAG + ' ⚠️ uWbOrder 纹理创建失败(' + tag + ')，降级: ' + (e && e.message));
                return false;
            }
            if (!tex) { stats.reason = 'texture-null'; return false; }
            if (!bindTex(rend, tex, w_, h_)) { stats.reason = 'set-parameter-failed'; return false; }
            return true;
        }
        // 补零到纹理整幅（引擎可能按 2 的幂/块对齐给出比 count 大的纹理；
        // 多出来的位置 slot ≥ count 永远不会渲染，因为 shader 先判 `source.order >= numSplats`）
        var buf = await driveAsync(quantize16Steps(rank, count, w, h), nextTick);
        if (mySeq !== buildSeq) return false;
        if (!makeTex(renderer, w, h, buf, 'uWbOrder')) {
            stats.reason = 'texture-create-failed';
            return false;
        }
        var _tTex = performance.now();
        stats.ready = true;
        stats.reason = '';           // ★ 成功即清空历史失败原因，state() 不再误导排障
        stats.count = count;
        stats.texW = w;
        stats.texH = h;
        stats.bytes = buf.byteLength;
        console.log(TAG + ' ✅ uWbOrder 纹理就绪 count=' + count + ' 尺寸=' + w + '×' + h +
            ' 显存≈' + Math.round(stats.bytes / 1048576) + 'MB（显形闸门改走查表，splatOrder 未动）');
        console.log(TAG + ' ⏱ 序纹理构建（分帧墙钟）gen=' + Math.round(_tMix - _tGen) + 'ms mix=' +
            Math.round(_tQuant - _tMix) + 'ms quant=' + Math.round(_tTex - _tQuant) + 'ms');
        return true;
    }

    // ── 钩子：update(count, textureSize) —— 与 m13 同源，只拿真值不猜 ──────
    var proto = (typeof GSplatQuadRenderer !== 'undefined') ? GSplatQuadRenderer.prototype : null;
    if (!proto || typeof proto.update !== 'function') {
        stats.reason = 'no-update-hook';
        console.warn(TAG + ' ⚠️ GSplatQuadRenderer.prototype.update 缺失，uWbOrder 通道不启用');
        return;
    }

    stats.seed = seedFromQuery();
    stats.installed = true;
    window.__wbOrderTex.installed = true;

    // ── 向通用图案切换调度门面注册 quad(GLSL) 路线 handler（2026-10-12 插件化重构）────
    //   面板(m24)今后只调 window.__wbPattern.setStrategy(key)，不再直接踩本模块全局；
    //   新增渲染路线(Spark/未来内核)只需各自 register，面板与 m22/m27 均无需改动。
    //   非 LOD 模型本就走 quad 路线 ⇒ 行为不变；门面缺失时不致命（m24 回落 legacy 全局）。
    try {
        if (window.__wbPattern && typeof window.__wbPattern.register === 'function') {
            window.__wbPattern.register('quad', {
                priority: 10,
                isActive: function () { return !!(stats && stats.ready) && !!lastRenderer; },
                setStrategy: function (key, payload) {
                    // ★ 2026-11-21：用户主动切图案 ⇒ 不再等海报，立刻催建（构建仍分帧）
                    try { startPendingBuild(); } catch (eK) { /* ignore */ }
                    return (typeof window.__wbStrategiesSetStrategy === 'function')
                        ? window.__wbStrategiesSetStrategy(key, payload)
                        : { ok: false, reason: 'legacy-strategy-missing' };
                },
                rebuild: function () {
                    return (typeof window.__wbOrderTexRebuild === 'function')
                        ? window.__wbOrderTexRebuild()
                        : { ok: false, reason: 'legacy-rebuild-missing' };
                }
            });
            console.log('[wb:ordertex] ✅ 已向 __wbPattern 注册 quad 路线 handler');
        }
    } catch (e) { /* 门面缺失不致命，m24 会回落 legacy globals */ }

    /**
     * ★★ 把 sampler 的「占位绑定」提到**渲染器构造期**（早于首帧 shader 编译）。
     *    为什么非提不可（2026-10-02 实测，两次踩坑）：
     *      · 原本只在 update 钩子里绑定 ⇒ 但 m14 的 shader 注入在**首帧编译**就发生了，
     *        比首次 update **更早** ⇒ 注入时 samplerBound=false ⇒ 一个字都不注入
     *        ⇒ 编译产物里 0 处 texelFetch(uWbOrder)（验收 ③ 直接判红）。
     *      · 而反过来（声明了却不绑）又会 GL_INVALID_OPERATION 全黑。
     *    ⇒ 唯一解：绑得比编译更早。`configureMaterial` 在 GSplatQuadRenderer 构造函数里调用
     *      （:59172 `this.configureMaterial()`），是能拿到 renderer 的**最早**时机。
     */
    function ensureBound(rend) {
        if (!rend || stats.samplerBound) return true;
        var ph = null;
        try {
            ph = Texture.createDataTexture2D(rend.device, 'uWbOrder', 1, 1, FMT_R16U, [new Uint16Array([0])]);
        } catch (e) {
            console.warn(TAG + ' ⚠️ 占位纹理创建失败 ⇒ 不声明 uWbOrder sampler（保持原闸门）: ' + (e && e.message));
            stats.reason = 'placeholder-failed';
            return false;
        }
        // ★ bindTex 第一个参数是 renderer（签名 bindTex(rend, tex, w, h)）—— 漏传会把
        //   纹理当 renderer 用 ⇒ `Cannot read properties of undefined (reading 'setParameter')`
        if (!ph || !bindTex(rend, ph, 1, 1)) {
            stats.reason = 'placeholder-failed';
            return false;
        }
        console.log(TAG + ' 🔗 uWbOrder sampler 已占位绑定（1×1 R32U=0 ⇒ 声明与绑定成对；真序纹理建立后自动替换）');
        return true;
    }

    // ── 运行时重建纹理（2026-10-02 新增，供引擎页特效面板用）─────────────────
    //   背景：attach() 只在 renderer 首次 update 时跑一次，策略也只在 m23 模块加载时
    //   从 URL 解析并冻结 ⇒ 不加这个 API，UI 切策略**必须重载页面**才能看到。
    //   ★ 为什么**就地换纹理数据**而不是新建纹理对象：
    //     shader 侧的 `usampler2D uWbOrder` 已在首帧编译完成并绑定在材质上，
    //     换材质参数虽可行（m14 每帧重推 `window.__wbOrderTexTex`），
    //     但**新建纹理对象**在部分驱动上会触发重编译/黑屏；只改数据最安全。
    //   ★ 红线：rank 必须是严格双射（m23 已过校验，这里再兜一层），
    //     否则**保留旧纹理**（而不是降级随机）——「切了个非法策略」不该把正在放的特效弄坏。
    window.__wbOrderTexRebuild = function () {
        if (!lastRenderer || !stats.ready) {
            // ★ 2026-11-21 首建尚未完成：排队到完成后再跑一次（否则切图案静默失效）
            if (stats.building || pendingBuild) {
                pendingRebuild = true;
                startPendingBuild();
                return { ok: false, reason: 'building' };
            }
            return { ok: false, reason: 'not-ready' };
        }
        var count = stats.count;
        if (!(count > 0)) return { ok: false, reason: 'no-count' };
        // m23 的单例已在 __wbStrategiesSetStrategy 里被清掉 ⇒ 这里会按新 cfg 重跑
        var rank = buildFromStrategy(count);
        if (!rank || rank.length !== count) {
            return { ok: false, reason: 'strategy-null' };
        }
        // ★★ 2026-10-21 切图案：混合 + 写回导出（与 attach 同口径，详见 mixRank 注释）
        rank = mixRank(rank, count) || rank;
        try { window.__wbOrderTexRanks = rank; } catch (eR2) { /* 静默 */ }
        // ★ 双射兜底校验（与 m23 的构造性互异不同层：防将来有人绕过 m23 直传 rank）
        var seen = new Uint32Array(count);
        for (var i = 0; i < count; i++) {
            var r = rank[i];
            if (!(r >= 0) || r >= count || seen[r] !== 0) {
                return { ok: false, reason: 'not-bijective' };
            }
            seen[r] = 1;
        }
        var w = stats.texW, h = stats.texH;
        var buf = quantize16(rank, count, w, h);
        var tex = null;
        try {
            tex = Texture.createDataTexture2D(lastRenderer.device, 'uWbOrder', w, h, FMT_R16U, [buf]);
        } catch (e) {
            return { ok: false, reason: 'texture-create-failed', detail: String(e && e.message).slice(0, 120) };
        }
        if (!tex) return { ok: false, reason: 'texture-null' };
        if (!bindTex(lastRenderer, tex, w, h)) return { ok: false, reason: 'bind-failed' };
        console.log(TAG + ' 🔁 运行时已按新策略重建 uWbOrder 纹理 count=' + count);
        return { ok: true, count: count, texW: w, texH: h };
    };

    var origCfg = proto.configureMaterial;
    if (typeof origCfg === 'function') {
        proto.configureMaterial = function () {
            var r = origCfg.call(this);
            try { ensureBound(this); } catch (e) { /* 静默降级，绝不打断引擎构造 */ }
            return r;
        };
    }

    // ★★ 2026-11-21 构建调度（冷启动优化）：不在首帧 update() 里同步建（7M 点阻塞 7.3s），
    //    改为「待建」→ 等父页海报撤下（'wb:poster-lifted'）再后台分帧构建；无海报/direct
    //    模式用 8s 兜底。用户切图案（setStrategy）会立刻催建，重建请求排队到构建完成后补跑。
    var pendingBuild = null;
    var pendingRebuild = false;
    var posterLifted = false;     // 海报已撤（消息可能早于 pendingBuild）
    var fallbackArmed = false;    // 8s 兜底从「登记待建」起算（不是模块加载）
    var lastBuildFailAt = 0;      // ★ 失败冷却：避免「每帧重试 + 每帧告警」刷屏（旧行为已存在）
    function startPendingBuild() {
        if (!pendingBuild || stats.ready || stats.building) return;
        var p = pendingBuild;
        pendingBuild = null;
        if (!p.renderer || !p.renderer._material) return;
        stats.building = true;
        attach(p.renderer, p.count, p.size).then(function (ok) {
            stats.building = false;
            if (!ok) {
                lastBuildFailAt = performance.now();
                console.warn(TAG + ' ⚠️ attach 失败，显形闸门回落原分支（uWbOrderReady=0；5s 内不重试）');
                return;
            }
            if (pendingRebuild) {
                // ★ 2026-11-21 排队重建改异步：旧路径在这里同步跑 __wbOrderTexRebuild()，
                //   7M 点会再卡 ~6.5s。旧纹理在构建期间保持绑定，无需先摘掉。
                pendingRebuild = false;
                stats.building = true;
                attach(p.renderer, p.count, p.size).then(function (ok2) {
                    stats.building = false;
                    if (!ok2) console.warn(TAG + ' ⚠️ 排队重建失败（保留旧纹理）');
                }, function (eRb) {
                    stats.building = false;
                    console.warn(TAG + ' ⚠️ 排队重建异常（保留旧纹理）: ' + (eRb && eRb.message));
                });
            }
        }, function (eA) {
            stats.building = false;
            lastBuildFailAt = performance.now();
            stats.reason = 'attach-error';
            console.warn(TAG + ' ⚠️ 异步 attach 异常，uWbOrder 通道不启用: ' + (eA && eA.message));
        });
    }
    try {
        window.addEventListener('message', function (ev) {
            try {
                if (ev && ev.data === 'wb:poster-lifted') { posterLifted = true; startPendingBuild(); }
            } catch (e) { /* ignore */ }
        });
    } catch (e) { /* ignore */ }

    var origUpdate = proto.update;
    proto.update = function (count, textureSize) {
        // ★ 先让原钩子跑（m13 靠它写 numSplats/instancingCount，顺序不能反）
        var ret = origUpdate.call(this, count, textureSize);
        try {
            if (!ensureBound(this)) return ret;
            var c = Number(count) || 0;
            if (!stats.ready && !stats.building && c > 0) {
                if (c > MAX_ORDER_POINTS) {
                    console.warn(TAG + ' ⚠️ count=' + c + ' 超过上限 ' + MAX_ORDER_POINTS +
                        '，uWbOrder 通道不启用（内存保护，画面正常）');
                    stats.reason = 'over-limit';
                    return ret;
                }
                // ★ 2026-11-21 只登记待建，不在本帧同步建（旧实现在这里卡 7.3s）。
                //   等海报撤下后由 startPendingBuild() 分帧构建；期间 uWbOrderReady=0。
                // ★ 冷却只对「真正失败过」生效：lastBuildFailAt=0 时首次登记必须立刻放行，
                //   否则小模型数据到得早（<5s）、之后按需渲染不再调 update ⇒ 永远不建（实测踩中）。
                if (!pendingBuild && (!lastBuildFailAt || (performance.now() - lastBuildFailAt) > 5000)) {
                    pendingBuild = { renderer: this, count: c, size: textureSize };
                    if (posterLifted) startPendingBuild();
                    else if (!fallbackArmed) { fallbackArmed = true; setTimeout(startPendingBuild, 8000); }
                }
            }
        } catch (e) {
            console.warn(TAG + ' ⚠️ update 钩子异常，uWbOrder 通道不启用: ' + (e && e.message));
            stats.reason = 'hook-error';
        }
        return ret;
    };

    console.log(TAG + ' ✅ 已激活（默认开：uWbOrder 独立显形序纹理通道，全格式形状策略）seed=' + stats.seed);
})();
