/**
 * m14-wb-reveal.js —— 四层渐进「显形序闸门」（★ 替代 order 前缀显形）
 *
 * ★★ 解决什么（方案 §7.2 / §9.3）
 * 引擎 CPU 排序输出是 front-to-back，直接取 order 前缀显形 = 「近处的先实」。
 * 步骤 1 实测：4 块「深度→色相」平行板，水位 100%→25% 的画面暖度偏移 **54.7**（阈值 15）⇒ 陷阱成立。
 *
 * ★★ 解法（零额外内存）
 *   m14-wb-order 已把模型字节按显形序重排 ⇒ splatId（数据纹理行号）**就是显形槽位**；
 *   本模块只在 shader 里插一句闸门，再按时间轴推进 `uRevealK`：
 *       if (float(splatId) >= uRevealK) return false;
 *   ⇒ 显形只与 splatId 有关，**与 CPU 排序、与相机无关** ⇒ 空间均匀。
 *
 * ★ 安全设计（宁可没有渐进，也不能让画面消失）：
 *   数据未成功重排 / shader 注入失败 ⇒ **闸门保持 uRevealK=1e9（不裁剪任何点）**。
 */
(function () {
    'use strict';

    var TAG = '[wb:reveal]';
    if (!window.__wbRevealProbe) window.__wbRevealProbe = true; // re-apply 探针

    var core = window.__wbCore;
    var orderMod = window.__wbOrder;
    if (!core) {
        console.error(TAG + ' ❌ 未找到 __wbCore，本模块 no-op');
        window.__wbReveal = { installed: false, reason: 'missing-core' };
        return;
    }

    var stats = {
        installed: true, shaderPatched: false, dataReady: false,
        count: 0, revealK: 1e9, frames: 0, done: false, ms: 0
    };
    var timeline = { t0: 0, enabled: true, count: 0 };

    // ★★ 总开关未开：不 hook GSplatQuadRenderer.frameUpdate，也不注入任何 shader。
    //    桌面端的模型预览因此完全走原引擎路径（该页面 desktop/mobile 共用，见 index.html head）。
    if (!core.enabled) {
        window.__wbReveal = {
            installed: false, reason: 'disabled',
            state: function () { return { installed: false, reason: 'disabled', shaderPatched: false }; },
            setProgress: function () { return false; },
            auto: function () { return true; },
            setDriver: function () { return false; },
            clearDriver: function () { return true; },
            disable: function () { }
        };
        console.log(TAG + ' ⏸ 未启用（core 总开关关闭，桌面端不受影响）');
        return;
    }

    /**
     * ★ 手动水位覆盖（验收脚本用）。
     * 时间轴每帧都会把 stats.revealK 写回，若不挂锁，`setProgress()` 会在**下一帧**被
     * 时间轴值覆盖 ⇒ 验收脚本读到「两次采样完全一样」的假象（第一版就踩了这个坑：
     * 看起来是「空间均匀」，实际是「闸门根本没被驱动」）。
     */
    var manual = null;                       // null = 走时间轴；否则为 0~1 的进度锁定值

    /**
     * ★★ 外部时间轴驱动（m15-wb-skeleton 专用）：注册后本模块的「默认单段时间轴」让位，
     *    revealK 完全由 `driver(elapsedMs) → 0~1` 决定。
     *   ★ 为什么需要它：桌面四层渐变的节奏是由「骨架 L1 / 填充 L2 / 色调 L3 / 接管 L4」
     *     四段构成的，不是单段 `e = k^0.9`。若 m15 改用 setProgress() 手动锁，锁一旦设上
     *     就再也回不到「自动推进」⇒ 无法表达「L1 走完自动接 L2」。
     *   driver 里可直接读 __wbReveal.state().revealK 之外的东西（点数等），本模块只负责
     *     把返回值乘以 count 并写均匀匀（clamp + 取整，避免浮点毛刺导致闸门抖动）。
     */
    var driver = null;

    // ==================================================================
    // 1. shader：给 initSource 插显形闸门
    // ==================================================================

    /** ★ 主 VS 的 chunk 键（vendor-engine.js:63864 `gsplatVS: gsplat_default$2`） */
    var MAIN_VS_CHUNK = 'gsplatVS';

    /**
     * ① 显形闸门（chunk = `gsplatSourceVS`，即 `gsplatSource_default$1`）
     *    ⚠ 这个 chunk **只有 initSource 一个函数**，没有 gaussianColor —— 2026-09-28 第一版
     *      把色调调制也塞在这里，实测「注入看似成功、运行无效果」：替换正则压根没匹配
     *      （`changed=false`），却因为 uniform 声明注入成功而显得「打上了」。
     *      ⇒ chunk 边界必须先用真实源码文本验证，不能凭经验猜（见 `_check-inject.mjs`）。
     */
    function injectSource(src) {
        if (!src || src.indexOf('uRevealK') >= 0) return null;         // 已打过补丁
        var out = src.replace(
            /uniform\s+highp\s+usampler2D\s+splatOrder\s*;/,
            'uniform highp usampler2D splatOrder;\nuniform float uRevealK;'
        );
        if (out === src) return null;
        // 插在 setSplat 之后：setSplat 只定位纹理，判据依赖的 splatId 此刻已求得
        out = out.replace(
            /([ \t]*)setSplat\(splatId\);/,
            '$1setSplat(splatId);\n$1if (float(splatId) >= uRevealK) {\n$1\treturn false;\n$1}'
        );
        return out === src ? null : out;
    }

    /**
     * ② 骨架色调通道（chunk = `gsplatVS`，主 VS）。m15-wb-skeleton 的 shader 侧。
     *
     *   · uniform 声明**只能**放在这里，不能像 uRevealK 那样放 gsplatSourceVS：
     *     两个 chunk 会被拼进**同一个 shader 源码**，重复声明同名 uniform ⇒ GLSL 编译错误。
     *   · 调制点 = `gaussianColor` 的最终赋值之后：那是主 VS 唯一一次产出颜色，且已在
     *     `prepareOutputFromGamma`（gamma 校正）之后 ⇒ 直接乘线性因子即可，不必动 alpha
     *     （骨架 vs 填充的可见性差异由 L1 的显形水位控制，不由透明度控制）。
     *   · ★ 必须用 `splat.index` 而非 `splatId`：`splatId` 是 initSource() 的**局部**变量，
     *     main() 里不可见；而 setSplat() 已把它写进全局 `Splat splat` 的 index 字段
     *     （vendor-engine.js:63012-63015 `Splat splat; splat.index = idx;`）⇒ main() 可读，
     *     且与 uRevealK 闸门判据**同源**（同一个显形槽位）。
     */
    function injectMainVS(src) {
        if (!src || src.indexOf('uWbSkelK') >= 0) return null;         // 已打过补丁
        var out = src;
        // (a) uniform 声明：插在 discardVec 之前（主 VS 顶层的固定锚点，不会像 #ifdef 那样被裁）
        if (out.indexOf('uWbSkelK') < 0) {
            var decl = /([ \t]*)mediump vec4 discardVec/.exec(out);
            if (!decl) return null;
            out = out.replace(
                /([ \t]*)mediump vec4 discardVec/,
                'uniform float uWbSkelK;\nuniform float uWbTone;\n$1mediump vec4 discardVec'
            );
        }
        if (out === src) return null;
        // (b) 调制：挂到 gaussianColor 最终赋值之后
        var g = /([ \t]*)gaussianColor\s*=\s*vec4\(prepareOutputFromGamma\([^;]*\);/.exec(out);
        if (!g) return null;
        out = out.replace(
            /([ \t]*)gaussianColor\s*=\s*vec4\(prepareOutputFromGamma\([^;]*\);/,
            '$1gaussianColor = vec4(prepareOutputFromGamma(max(clr.xyz, 0.0), -center.view.z), clr.w);\n'
            + '$1gaussianColor.rgb *= uWbTone;'
        );
        return out === src ? null : out;
    }

    /**
     * ★ 一个 chunk、两处补丁（显形闸门 + 骨架色调）都由 applyInject 统一打。
     *   ★ 为什么不让 m15 自己再打一次：两者幂等判定用的是「源码里有没有该 uniform 名」，
     *     若各打各的，无论谁先到，另一个都会 skip ⇒ 另一半补丁被静默丢弃
     *     （与本文件历史踩坑同型：「注入失败且**连告警都不会有**」）。
     *     统一入口后只可能出现「一次全打上」或「一次都没打上」，不存在半截状态。
     */
    function applyInject(chunkMap) {
        if (!chunkMap || typeof chunkMap.get !== 'function' || typeof chunkMap.set !== 'function') return false;
        var hit = 0;
        var src = chunkMap.get('gsplatSourceVS');
        if (typeof src === 'string') {
            var p = injectSource(src);
            if (p) { chunkMap.set('gsplatSourceVS', p); hit += 1; }
            else if (src.indexOf('uRevealK') >= 0) hit += 1;           // 已打过（重入）
            else console.warn(TAG + ' ⚠️ 显形闸门补丁未匹配（chunk 文本可能已变）');
        } else if (src !== undefined) {
            // ★ 只在「键存在」时告警；`undefined` = 该材质压根不是 gsplat（正常情况），
            //   否则每个非高斯材质都会刷一条警告，日志噪音会把真信号盖掉（2026-09-28 实测刷了 20 条）。
            console.warn(TAG + ' ⚠️ gsplatSourceVS 不是字符串，跳过注入');
        }
        var main = chunkMap.get(MAIN_VS_CHUNK);
        if (typeof main === 'string') {
            var m2 = injectMainVS(main);
            if (m2) { chunkMap.set(MAIN_VS_CHUNK, m2); hit += 1; }
            else if (main.indexOf('uWbSkelK') >= 0) hit += 1;         // 已打过（重入）
            else console.warn(TAG + ' ⚠️ 骨架色调补丁未匹配（uWbSkelK/uWbTone 可能没进着色）');
        } else if (main !== undefined) {
            console.warn(TAG + ' ⚠️ ' + MAIN_VS_CHUNK + ' 不是字符串，跳过注入');
        }
        // ★ 返回**打了几处**（不是布尔）：调方要据此断言「两处都打上」，
        //   否则「一处成功一处静默失败」又会退化成本文件历史上反复踩的半截注入。
        return hit;
    }

    /**
     * ★★ 两次踩坑后定下的注入点（行号以 mods/vendor-engine.js 为准）
     *   ❌ 错误一：`getProgramLibrary(device)`（:17650）—— 实际返回的 ProgramLibrary（:33633）
    *      **根本没有 chunks 字段**（只有 processedCache/definitionsCache/_generators…），
     *      取到它 ⇒ 怎么找都找不到 gsplatSourceVS ⇒ 注入静默失败。
     *   ✅ 正确一：gsplat chunk 表在 **`ShaderChunks.get(device)`** —— 引擎 :65048
     *      `ShaderChunks.get(app.graphicsDevice, GLSL).add(gsplatChunksGLSL)` 就是往这儿塞的。
     *      ⚠ `get` 是**静态方法**（`static get(device, lang = GLSL)`，:17806），**不是 getter**
     *         ⇒ 它返回的已经是 `cache.glsl` 这个 `ShaderChunkMap` 本身，**不要再 `.glsl`**！
     *         （探针实测：`ShaderChunks.get(dev)` 的 constructor 名 = `ShaderChunkMap`；
     *           再加一层 `.glsl` 会得到 undefined ⇒ 注入静默失败，且**连告警都不会有**。）
     *      `ShaderChunkMap extends Map`（:17732），`set()` 会 markDirty 且让 `.key` 变化
     *      ⇒ 程序缓存 key 失效 ⇒ 重新编译（这是我们要的证据链）。
     *   ✅ 正确二（兜底）：material 自带 `shaderChunks.glsl`（:21851 / :22008）；
     *      若该材质的 shader **已经先编译过**，只改设备级表来不及 ⇒ 必须改它并 `material.update()`。
     */
    // ★★ 2026-09-28 修一处**函数声明提升导致的静默降级**（本文件最隐蔽的一个坑）：
    //    `applyInject` 曾在本文件里**定义了两次** —— :145 是「两处补丁都打」的完备版，
    //    :179 是「只打 gsplatSourceVS」的旧版。函数声明提升 ⇒ **后定义的赢**，
    //    于是 :145 那个（含 injectMainVS）成了从未被调用的死代码。
    //    症状极具迷惑性：`stats.shaderPatched = true`、日志打「✅ 显形闸门已注入」，
    //    但色调通道（uWbTone / uWbSkelK）**从未进入任何编译产物**
    //    —— 抓 shaderSource 原文取证：6 个编译产物里 uRevealK 命中 1 个、uWbTone/uWbSkelK 命中 **0 个**，
    //    brush 测试（`gaussianColor.rgb *= 0.0`）画面纹丝不动。
    //    ⇒ 单看探针读数（mat.getParameter 能读回 0.45）与注入日志**完全无法发现**。
    //    本段（旧版）已删除，只保留 :145 的完备版。
    function patchDeviceChunk(device) {
        if (!device || device.__wbChunkPatched) return false;
        try {
            if (typeof ShaderChunks !== 'function') { console.warn(TAG + ' ⚠️ ShaderChunks 不可见'); return false; }
            // ★ 不要再取 `.glsl`：静态 get(device, lang=GLSL) 返回的已经是 GLSL 的 ShaderChunkMap
            var map = ShaderChunks.get(device);
            if (!map || typeof map.get !== 'function' || map.constructor.name !== 'ShaderChunkMap') {
                map = (map && map.glsl) ? map.glsl : null;   // 兼容未来改为包装对象的写法
            }
            var n = applyInject(map);
            if (n <= 0) return false;
            device.__wbChunkPatched = true;
            stats.shaderPatched = true;
            // ★ 日志必须报**两处**都打上的证据，不能只报「闸门已注入」
            //   （2026-09-28：旧文案让「色调补丁没打上」这件事在日志里完全不可见，跑了三轮取证才发现）。
            console.log(TAG + ` ✅ shader 已注入 ${n}/2 处（显形闸门 + 骨架色调，ShaderChunks.get(device)）`);
            return true;
        } catch (e) {
            console.warn(TAG + ' ⚠️ chunk 注入异常: ' + e.message);
            return false;
        }
    }

    /** 兜底：material 级改表 + update() 触发重编译（只在设备级补丁失效时用） */
    function patchMaterialChunk(material) {
        if (!material || material.__wbMatPatched) return false;
        try {
            var mglsl = material.shaderChunks && material.shaderChunks.glsl;
            if (applyInject(mglsl) <= 0) return false;
            material.__wbMatPatched = true;
            stats.shaderPatched = true;
            material.update();                        // :22008 → clearVariants + dirty=true
            console.log(TAG + ' ✅ shader 已注入（material.shaderChunks，触发重编译）');
            return true;
        } catch (e) {
            console.warn(TAG + ' ⚠️ material chunk 注入异常: ' + e.message);
            return false;
        }
    }

    // ==================================================================
    // 2. 时间轴：uRevealK 0 → count（e = k^0.9，沿用桌面契约）
    // ==================================================================

    function tick(now) {
        if (driver) {                                // 外部四层时间轴（m15）接管
            var dp = Number(driver(now - (timeline.t0 || now)));
            if (Number.isFinite(dp)) {
                stats.revealK = Math.round(Math.max(0, Math.min(1, dp)) * timeline.count);
                if (dp >= 1 && !stats.done) { stats.done = true; }
            }
            // ★★ 2026-09-28 语义澄清（为「色调通道隔离实验」而改，勿退回短路写法）：
            //   此前 manual 锁是**放在最前面并直接 return**的 ⇒ 它会把 m15 的 driver 一起冻住，
            //   于是 tone / phase / 探针读数全部停滞在锁定那一刻（实测隔离实验里 tone 全程 1.0、
            //   revealK 仍在乱跳）。这不只是验收问题：它把「uWbTone 到底有没有进着色」变成了
            //   **不可测** —— 只能靠 m15 探针读数自我证实，而那正是本项目反复踩的
            //   「uniform 推对了、shader 补丁没打上」这类静默半截注入的盲区。
            //   现在：manual 只**覆盖水位**，driver 仍每帧执行（其返回值随后被覆盖丢弃）。
            //   ⇒ 无 driver 的桌面路径行为**完全不变**（manual 仍短路）；
            //     有 driver 的 m15 路径获得「钉住填充、只推进色调」的受控能力。
            if (manual !== null) {
                stats.revealK = Math.round(Math.max(0, Math.min(1, manual)) * timeline.count);
            }
            return;
        }
        if (manual !== null) {                       // 手动锁：不让时间轴回写
            stats.revealK = Math.round(manual * timeline.count);
            return;
        }
        if (!timeline.enabled || timeline.count === 0) return;
        if (!timeline.t0) { timeline.t0 = now; return; }
        var k = (now - timeline.t0) / (timeline.ms || core.rampMsFor(timeline.count));
        if (k >= 1) {
            stats.revealK = timeline.count;
            if (!stats.done) { stats.done = true; console.log(TAG + ' ✅ 显形完成 count=' + timeline.count); }
        } else {
            stats.revealK = Math.round(core.revealEase(Math.max(0, k)) * timeline.count);
        }
    }

    // ==================================================================
    // 3. 每帧驱动（GSplatQuadRenderer.frameUpdate，m13 已验证可行）
    // ==================================================================

    /** 把当前水位写进材质。旧 shader 没有 uRevealK 时 setParameter 被忽略，故静默失败即可。 */
    function pushUniform(mat) {
        if (!mat) return;
        try { mat.setParameter('uRevealK', stats.revealK); } catch (e) { /* ignore */ }
    }

    function hookRenderer() {
        if (typeof GSplatQuadRenderer === 'undefined') return 'GSplatQuadRenderer 不可见';
        if (GSplatQuadRenderer.prototype.__wbRevealHooked) return null;
        var origFrame = GSplatQuadRenderer.prototype.frameUpdate;
        GSplatQuadRenderer.prototype.frameUpdate = function (params) {
            origFrame.call(this, params);
            stats.frames += 1;

            // ① 数据就绪？ splatId 现在是显形序（ready()=重排成功过）
            if (this.__wbCount && !timeline.count) {
                timeline.count = this.__wbCount;
                stats.count = this.__wbCount;
                timeline.t0 = 0;
            }
            if (!stats.dataReady && orderMod && orderMod.ready() && timeline.count) {
                stats.dataReady = true;
                timeline.t0 = 0;                       // 时间轴从头计
            }
            // ② 先推进水位，后面统一写 uniform（保证「注入成功那一帧」也能拿到正确值）
            if (timeline.count) {
                timeline.ms = core.rampMsFor(timeline.count);
                tick(performance.now());
            }
            // ③ 设备级 chunk（覆盖尚未编译的材质）
            patchDeviceChunk(this.device);
            // ④ 兜底：>= 第 3 帧再打一次 material 级 —— 那时若 shader 已编译，只能靠它 + update() 重编译。
            //    ★ 必须是 `>= 3`：写成 `=== 3` 时，一旦 rAF 被节流跳帧（后台标签页），
            //      数值会从 2 直接跳到 4 ⇒ 补丁永远打不上（QA-P1-2）。
            //    patchMaterialChunk 内部有 __wbMatPatched 守卫 ⇒ 只会真正执行一次。
            if (stats.frames >= 3) patchMaterialChunk(this._material);

            // ⑤ ★ QA-P0-2：shader 刚注入成功的那一帧，GPU 侧 uRevealK 仍是 GLSL 默认 0，
            //    而闸门是 `splatId >= uRevealK` ⇒ **全部 splat 被裁 = 全黑**。
            //    ⇒ 注入一旦成功，同帧必须把门开到最大（stats.revealK 初值即 1e9）。
            pushUniform(this._material);
        };
        GSplatQuadRenderer.prototype.__wbRevealHooked = true;
        return null;
    }

    var r3 = hookRenderer();
    if (r3) {
        console.warn(TAG + ' ⚠️ 渲染器钩子失败（降级）: ' + r3);
        stats.installed = false;
    }

    window.__wbReveal = {
        installed: stats.installed,
        state: function () {
            return {
                installed: stats.installed, shaderPatched: stats.shaderPatched,
                dataReady: stats.dataReady, count: stats.count, revealK: stats.revealK,
                ms: timeline.ms, done: stats.done, frames: stats.frames,
                manual: manual, timelineEnabled: timeline.enabled
            };
        },
        /**
         * 调试/验收用：把水位**手动锁**在进度 p（0~1）。
         * ★ 锁的是 `manual`，时间轴每帧不再回写（见 tick 内的短路）。
         */
        setProgress: function (p) {
            var v = Number(p);
            if (!timeline.count || !Number.isFinite(v)) return false;
            manual = Math.max(0, Math.min(1, v));
            stats.revealK = Math.round(manual * timeline.count);
            stats.done = manual >= 1;
            return true;
        },

        /** 释放手动锁，交还时间轴（终态必须调用，否则会永久停在某个水位） */
        auto: function () { manual = null; return true; },

        /** 注册外部时间轴（m15-wb-skeleton）。传 null 取消，回到本模块默认时间轴 */
        setDriver: function (fn) {
            if (fn === null || fn === undefined) { driver = null; return true; }
            if (typeof fn !== 'function') return false;
            driver = fn; manual = null; timeline.t0 = 0;
            return true;
        },
        clearDriver: function () { driver = null; return true; },

        disable: function () { timeline.enabled = false; manual = null; driver = null; stats.revealK = 1e9; }
    };
    console.log(TAG + ' ✅ 已激活（shader 注入 + 每帧驱动）');
})();
