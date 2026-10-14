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
    /** ★ P2：最近一次 pushUniform 真正写进去的 uWbOrderReady 取值（0/1），只用于留痕与验收取证 */
    var lastOrderTexReady = 0;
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
    /**
     * ① 显形闸门（chunk = `gsplatSourceVS`）。
     *   ⚠ 此 chunk 仅声明 vertex_position/numSplats/splatOrder，**不含 splatScale**（splatScale 是主 VS
     *     `gsplatContainerDeclarationsVS` 的全局 vec3，作用域不在本 chunk）—— 故「微尘尺寸收细」必须放在
     *     主 VS（见 injectMainVS）。此处只声明 uRevealK + 闸门，确保编译通过。
     */
    function injectSource(src) {
        if (!src || src.indexOf('uRevealK') >= 0) return null;         // 已打过补丁
        // ★★ 声明 `usampler2D uWbOrder` 的前提（成对铁律，m22 侧同向）：
        //    WebGL 里 sampler 一旦进入 program，**整条 draw 期间必须绑着同类型(unsigned)纹理**，
        //    否则每次 glDrawElementsInstanced 都报
        //    GL_INVALID_OPERATION「Mismatch between texture format and sampler type」⇒ 整屏黑
        //    （2026-10-02 实测：对照组（wfbo=0）就是这么黑的，而 pageerror 为 0 ⇒ 极难察觉）。
        //    ⇒ 只有 m22 报告"sampler 已绑定（占位或真纹理）"才声明，否则**一个字都不注入**。
        var ot = (typeof window !== 'undefined' && window.__wbOrderTex) ? window.__wbOrderTex.state() : null;
        var otBind = !!(ot && ot.samplerBound);
        if (!otBind) {                                                  // 未绑定 ⇒ 完全走原路径（零回归）
            console.log('[wb:reveal] uWbOrder 未绑定 ⇒ 不声明 sampler，闸门保持原路径');
            return null;
        }
        var out = src.replace(
            /uniform\s+highp\s+usampler2D\s+splatOrder\s*;/,
            'uniform highp usampler2D splatOrder;\nuniform float uRevealK;\n'
            + 'uniform float uRevealP;\nuniform float uWbHash;\n'
            // ★ P2（m22-wb-ordertex）：**独立**显形序纹理通道。
            //   uWbOrder 索引的是 **splatId（数据下标）**，不是 draw slot —— 所以显形序
            //   **与字节重排、与相机/CPU 排序全都解耦**（sorter 只改 slot↔splat 映射，
            //   动不了 splatId），且 splatOrder 一个字节都不动
            //   （它还得干 3DGS 的 alpha 混合排序，动了就画面错乱）。
            //   ★ 索引空间换回 splatId 的原因见下方分支① 注释里的推导（slot 空间 ⇒ 恒随机）。
            // ★★ uWbOrderSize 必须是 **uint**：闸门里 `source.order % uWbOrderSize` 左值 source.order
            //    <arg_value:6124c78e>highp uint，`uint % int` 在 GLSL ES 里**没有合法重载** ⇒ 声明成 int 会直接
            //    「Failed to compile vertex shader」（2026-09-30 实测：整屏全黑，且开关两组一起黑，
            //    极易被误判成「P2  territorial 破坏了画面」）。
            + 'uniform highp usampler2D uWbOrder;\nuniform highp uint uWbOrderSize;\nuniform float uWbOrderReady;'
        );
        if (out === src) return null;
        // 闸门（插在 setSplat 之后），**三分支按优先级**：
        //   ① uWbOrderReady=1（m22 建好独立序纹理）：查表水位——rank = uWbOrder[slot]；
        //      任意格式、任意策略（条纹/分块/花形…）都能表达，且不碰数据本体。
        //   ② uWbHash=1（SOG meta.json 无法重排字节）：**空间均匀哈希闸门**——uint 哈希把 splatId
        //      映射成 0~1 均匀散布，uRevealP 0→1 推进 ⇒ 任意进度下全模型均匀显形（轮廓先全场成型，
        //      不会出现「一角写实、一角全黑」的簇状偏斜——2026-09-30 西红柿首富用户截图实证）。
        //   ③ 否则（.splat/.ply 已字节重排）：索引水位——索引即显形槽位（位反转均匀序）。
        out = out.replace(
            /([ \t]*)setSplat\(splatId\);/,
            '$1setSplat(splatId);\n'
            + '$1if (uWbOrderReady > 0.5) {\n'
            // ★★ 索引空间必须是 **splatId（数据下标）**，不能是 `source.order`（draw slot）。
            //    `source.order = gl_InstanceID * INSTANCE + corner`（vendor:63436），
            //    slot → splatId 由 `splatOrder` 查表映射（vendor:63441），而 splatOrder 是
            //    **CPU 前到后排序纹理，随相机每帧变**（GSplatSorter worker，radialSorting）。
            //    ⇒ 若 uWbOrder 按 slot 索引：`{s : rank[s] < X}` 对任意**双射** rank 都恰好是
            //      「任意 X 个槽位」（集合只由 X 决定，与权重无关），再经 slot→splat 映射后
            //      ⇒ 显形集合恒为「X 个**随机** splat」——radial / noise / shape:heart 这类
            //      **空间显式序在结构上不可能实现**（2026-10-02 P2 实现时的空间误判，
            //      当时只验了「均匀」这一条判据 ⇒ 假绿；P3 必须先把索引空间纠正到 splatId）。
            //    ⇒ 分支① 与文档 §9.2 原意「查 uWbOrder 得到**该实例**的显形序」对齐。
            //      换到 splatId 后相机仍完全解耦（sorter 只改 slot↔splat 映射，不改 splatId）。
            + '$1\tuint wbRank = texelFetch(uWbOrder, ivec2(splatId % uWbOrderSize, splatId / uWbOrderSize), 0).r;\n'
            + '$1\tif (float(wbRank) >= uRevealK) { return false; }\n'
            + '$1} else if (uWbHash > 0.5) {\n'
            + '$1\tuint wbH = splatId * 747796405u + 2891336453u;\n'
            + '$1\twbH = ((wbH >> ((wbH >> 28u) + 4u)) ^ wbH) * 277803737u;\n'
            + '$1\twbH = (wbH >> 22u) ^ wbH;\n'
            + '$1\tif (float(wbH) * (1.0 / 4294967295.0) >= uRevealP) { return false; }\n'
            + '$1} else if (float(splatId) >= uRevealK) {\n'
            + '$1\treturn false;\n'
            + '$1}'
        );
        return out === src ? null : out;
    }

    /**
     * ② 主 VS（chunk = `gsplatVS`）：仅骨架色调调制。
     *   · uWbSkelK/uWbTone **只在此 chunk 声明一次**；gsplatSourceVS 只声明 uRevealK；
     *     微尘 uWbSkelScale 在各**格式 read chunk**（gsplatCompressedVS / gsplatSogVS /
     *     gsplatUncompressedVS）声明 —— 它们与主 VS 拼进同一 shader（经 gsplatReadVS），
     *     同名 uniform 只能在一处声明，否则 GLSL 编译错。
     *   · 色调子补丁 fail-soft：锚点变了只跳过、不破编译。
     */
    function injectMainVS(src) {
        if (!src || src.indexOf('uWbSkelK') >= 0) return null;         // 已打过补丁
        var out = src;
        // (a) uniform 声明：插在 discardVec 之前（主 VS 顶层固定锚点）
        var decl = /([ \t]*)mediump vec4 discardVec/.exec(out);
        if (!decl) { console.warn(TAG + ' ⚠️ 主 VS 缺 discardVec 锚点，跳过色调声明'); return null; }
        out = out.replace(
            /([ \t]*)mediump vec4 discardVec/,
            'uniform float uWbSkelK;\nuniform float uWbTone;\nuniform float uWbAlpha;\nuniform float uWbColorMix;\n$1mediump vec4 discardVec'
        );
        if (out === src) return null;
        // (b) 色调调制：挂到 gaussianColor 最终赋值之后（prepareOutputFromGamma 之后）
        var g = /([ \t]*)gaussianColor\s*=\s*vec4\(prepareOutputFromGamma\([^;]*\);/.exec(out);
        if (g) {
            out = out.replace(
                /([ \t]*)gaussianColor\s*=\s*vec4\(prepareOutputFromGamma\([^;]*\);/,
                '$1gaussianColor = vec4(prepareOutputFromGamma(max(clr.xyz, 0.0), -center.view.z), clr.w);\n'
                // ★★ 色彩空间修复（2026-09-30 量化取证定案）：此处 gaussianColor 在
                //     prepareOutputFromGamma 之后 = **gamma/sRGB 输出空间**（m10 覆写版
                //     prepareOutputFromGamma 是直通 return gammaColor），而 demo 侧
                //     DUST_COLOR_LINEAR（线性常量）是 three.js **线性工作空间**常量——
                //     把线性常量注进 gamma 空间输出 = 微尘 4.3× 过暗（sRGB ~17 vs 应 ~74），
                //     实测 cov=0（低于 lum12 阈值）= 微尘期完全不可见。
                // ★★ 灰基 mix + 暖调掺色（2026-09-30 三点出帧标定，dust-metrics 同口径）：
                //     demo 微尘观感 = 亮暖灰（膜均亮 115 / sat 31.6 / 彩% 28.2，色相来自场景真实色）。
                //     引擎三点实测（butterfly 同模型）：L1 colorMix=0 纯灰 ⇒ lum91/sat2.3（冷灰死板）；
                //     real×0.45 纯乘法 ⇒ lum51/sat42.5（过暗——真实色偏暗乘 0.45 更暗，innerCov 崩到 11.5）；
                //     mix 掺 k≈0.35 ⇒ 插值命中 lum≈0.66×115灰底+0.34×真实色≈114 / sat≈32（对齐 demo）。
                //     ∴ L1 colorMix=DUST_COLOR_TINT(0.35，m15 下发)，L2→L4 回升 1.0 = 渐染上色。
                // ★★ 亮度标定：灰基 0.45/0.455/0.46（=sRGB 115，对齐 demo 实测膜 115）；
                //     α 地板 0.60 实测膜均亮 91（α0.50 时 59）、innerCov 38.8 对齐 demo 37.6。
                //     ★ 改此常量或 TINT 必须重跑 verify-engine-dust.mjs + dust-metrics 同口径复测
                //       （grain≥0.32 / 均亮向 115 靠拢 / sat 向 31 靠拢）。
                + '$1gaussianColor.rgb = mix(vec3(0.45, 0.455, 0.46), gaussianColor.rgb, uWbColorMix);\n' + '$1gaussianColor.rgb *= uWbTone;\n'
                // ★★ alpha 调制（2026-09-30 校准：0.85→0.50→0.60，出帧量化取证迭代）：
                //   demo 观感要素 = 半透明叠层成膜：`dotTuning.ts DUST_OPACITY=0.5` ⇒ 单层 50%
                //   alpha，2~3 层才接近不透明，**间隙保持暗** ⇒ 实测 grain 0.545 / 均亮 115。
                //   0.85 地板实测（σ0.0016 时代 dust-engine-film.png）把 ~14× 叠层完全饱和 ⇒ grain 0.03 /
                //   均亮 158.8 = 平涂亮面（「大片白色」用户反馈同型）。0.60 恢复叠层渐进：
                //   单层 ~0.6×软边 ≈ 90，两层 ~0.84×147 ≈ 123 ⇒ 膜区均亮落回 100~130 窗口。
                //   ★ 只动 alpha，高斯本体（颜色/纹理/形状）一毫米不动 ⇒ 与「改几何伪造圆点」
                //     彻底划清界限（后者是此前「假/脏/糊」的根因）。
                //   ★ smoothstep 交接窗（2026-10-01 用户裁决：0.05→0.7 ⇒ **0.60→0.95**）：
                //     旧窗从 L2 中段就开始放大/提亮 ⇒ 大半个填充期都是「半大不小」的中间态
                //     （用户截图：茶馆 L2 满屏又脏又暗的碎块）。demo 的做法是薄膜**一直保持
                //     均匀尘埃、到末期快速转写实** ⇒ 交接窗后移到 L2 末段。
                //     L1（skelScale=0.05）与 L4（=1.0）两端完全不受影响；尺寸与透明度仍**同窗
                //     同步**交还（0.60→0.95），不产生「尺寸已写实但仍半透」的割裂态。
                + '$1gaussianColor.a *= mix(0.60, 1.0, smoothstep(0.60, 0.95, uWbAlpha));'
            );
        } else {
            console.warn(TAG + ' ⚠️ 色调锚点缺失，跳过色调调制（仅影响 L3 色调）');
        }
        return out === src ? null : out;
    }

    /**
     * ③ 微尘尺寸收细（getScale() 返回值 × uWbSkelScale）。
     *
     * ★★★★ 2026-09-30 P0 修复：注入点从 `gsplatContainerReadVS` 改到**各格式 read chunk**。
     *   【原实现为什么是死的】（编译产物探针实锤：TOK_GETSCALE ❌ 不在编译产物）
     *     vendor-engine.js 中 `gsplatContainerReadVS` **只注册，从不被任何 shader `#include`**：
     *       · grep 'gsplatContainerReadVS' → 仅 63874(GLSL chunk 表) / 65023(WGSL chunk 表) 两处
     *       · grep '#include "gsplatContainerReadVS"' → **0 处**
     *     ⇒ 补丁打在一个永远不会被编译的孤儿 chunk 上，补丁文本永远进不了 GPU。
     *     ⇒ 更危险的是 `_check-inject.mjs` 当时是**绿**的：它用合成 fixture 直接调
     *       injectContainerReadVS，只验「函数能把 A 改成 B」，从不验「A 是否真被 include」
     *       ⇒ 与 MEMORY §0.7 铁律同型（注入日志/标志全绿是假象），已把「chunk 被 include」
     *       补进守卫断言。
     *   【真正的活路】
     *     vendor-engine.js:34791 / 59249 / 61870  configureMaterial 时
     *       `chunks.set('gsplatReadVS', this.format.getReadCode())`
     *     而各格式 readGLSL =
     *       '#include "gsplatUncompressedVS"'(35640) / '"gsplatSogVS"'(36237) / '"gsplatCompressedVS"'(68325)
     *     主 VS `gsplatCommon_default$1`(62987) 中 `#include "gsplatReadVS"`(62989) 排在
     *     `#include "gsplatSourceVS"`(62990) **之前** ⇒ 在此声明 uniform、改 getScale 返回，
     *     作用域与顺序都成立。消费方 gsplatCornerVS(63321 `vec3 scale = getScale();`) 自动拿到收缩值。
     *
     *   · fail-soft：任一格式锚点变了只跳过该格式、不破编译（模型照常渲染，仅缺 L1 微尘）。
     */
    // ★ 收细总开关（2026-09-30 隔离纪律 + A/B 用）：
    //   本补丁此前打在孤儿 chunk 上从未生效，而 L1 尘埃尺寸实际由**角落 chunk** 的
    //   `scale = mix(vec3(wbDepth*0.0009), scale, smoothstep(0.05,0.7,wbD))` 独立实现
    //   （wbD 与本补丁同取 skelScale）。故二者在 **L2 段会叠加**：同一系数被用两次
    //   ⇒ L2 比历史上（无收细时）偏小偏稀。L1（smoothstep=0，角落尘埃优先）与
    //   L4（skelScale=1 ⇒ ×1）两端完全不受影响 ⇒ 终态全量原画质红线安全。
    //   ★★ 2026-10-01 最终裁决：**默认关闭**（false）。
    //     理由（静态可判定，无需出帧）：`gsplatCornerVS` 里已有尘埃坡道
    //       `scale = mix(vec3(wbDepth*0.0009), getScale(), smoothstep(0.05,0.7,sk))`
    //     而 `getScale()` 在整个 GLSL 里只有**两个**消费点：
    //       · gsplatCornerVS:63321  `vec3 scale = getScale();`   ← 尘埃坡道（已含 sk）
    //       · gsplatCopyToWorkbufferVS:33904（WebGL CPU-sort 路径不走）
    //     ⇒ 再让 getScale() 乘 uWbSkelScale = **同一系数 (sk) 用两次**：
    //       sk=0.4 时新值 = 0.443·dust + 0.223·raw，旧值 = 0.443·dust + 0.557·raw
    //       ⇒ L2 中段"往写实走"的分量只剩 40% ⇒ 静默改变用户已标定的 L2 观感（grain/均亮基线作废）。
    //     而 L1（smoothstep=0，角落尘埃优先）与 L4（sk=1，×1）两端本就完全不受影响，
    //     即**这个补丁从来不是 L1 尘埃尺寸的决定因素**——角落坡道才是。
    //   ⇒ 纪律：「注入点修好」≠「必须开启」。机制已验证可用 + 断言留在守卫里（②.5），
    //     但默认不改变已标定行为；需要 A/B 时把此开关置 true 再跑 verify-engine-dust 复测。
    var SCALE_SHRINK_ENABLED = false;
    var FORMAT_READ_CHUNKS = ['gsplatCompressedVS', 'gsplatSogVS', 'gsplatUncompressedVS'];
    // 三格式 getScale() 的真实 return（vendor-engine.js 行号：uncompressed 63601 / compressed 63695 / sog 63781）
    var SCALE_RETURN_PATCHES = [
        {
            name: 'uncompressed',
            re: /return tBcached\.xyz;/,
            to: 'return tBcached.xyz * uWbSkelScale;'
        },
        {
            name: 'compressed',
            re: /return exp\(mix\(vec3\(chunkDataB\.zw, chunkDataC\.x\), chunkDataC\.yzw, unpack111011\(packedData\.z\)\)\);/,
            to: 'return exp(mix(vec3(chunkDataB.zw, chunkDataC.x), chunkDataC.yzw, unpack111011(packedData.z))) * uWbSkelScale;'
        },
        {
            name: 'sog',
            re: /return exp\(logS\);/,
            to: 'return exp(logS) * uWbSkelScale;'
        }
    ];

    /**
     * @param {string} src 某个格式 read chunk 的 GLSL 源码
     * @param {string} which 格式名（用于告警定位）
     * @returns {string|null} null = 未改动（已打过 / 锚点缺失）
     */
    function injectFormatReadVS(src, which) {
        if (!SCALE_SHRINK_ENABLED) return null;
        if (!src || src.indexOf('uWbSkelScale') >= 0) return null;     // 已打过补丁
        var out = src;
        var matched = null;
        for (var i = 0; i < SCALE_RETURN_PATCHES.length; i++) {
            var p = SCALE_RETURN_PATCHES[i];
            if (p.re.test(out)) { out = out.replace(p.re, p.to); matched = p.name; break; }
        }
        if (!matched) {
            console.warn(TAG + ' ⚠️ 微尘收细锚点缺失（' + which + '），跳过该格式（仅影响 L1 微尘观感）');
            return null;
        }
        // ★ 2026-09-30 用户裁决：各向同性化被否——SOG 规则采样网格下各向同性微点呈现
        //   **摩尔纹格子**（假），必须保持**真实高斯形状**。纯净感来自均匀显形序 + 均匀
        //   尘埃系数，不伪造形状。真·点云纯净感若仍不足，走真 POINTS 层方案。
        // ★ 顶部声明 uniform（chunk 顶层即全局作用域；每 shader 仅一个格式 read chunk，不会重复声明）
        return out.replace(/^/, 'uniform float uWbSkelScale;\n');
    }

    /**
     * ④ 中心优先径向闸门（chunk = `gsplatCornerVS`，`initCorner` 内）。
     *   ★ 用户需求（2026-09-30）：写实从「镜头/模型核心中心区域」先出，别从偏远边角先实。
     *   ★ 为什么在 initCorner：`SplatSource` 只有 order/cornerUV（无中心），但 initCorner 的
     *     第二参 `SplatCenter center` 带 `modelCenterModified`（模型空间中心）——这是**已验证
     *     安全**的、同时拿得到「中心 + scale」的唯一注入点（uWbSkelScale 同款 chunk 顶部
     *     uniform 声明模式）。scale *= 0 ⇒ 协方差零面积 ⇒ 该高斯不产生任何像素（引擎级隐藏）。
     *   ★ 语义：可见 = 索引闸门(splatId<uRevealK) && 径向(dist≤uWbRadius)。半径随四层时间线
     *     从 6% → 160% 相机距离扩张 ⇒ 中心球先写实、外围按索引序跟上；JS 侧拿不到相机时
     *     radius=1e9（闸门失效=完全无回归）。
     */
    function injectCornerVS(src) {
        if (!src || src.indexOf('uWbRadius') >= 0) return null;        // 已打过补丁
        // ★ P1-2（2026-09-30 审查）：除 scale 锚点外，必须校验 initCorner 签名第二参仍叫
        //   `center`——引擎升级改名 ⇒ center undeclared ⇒ GLSL 编译失败=黑屏（本文件连踩
        //   两次 splatScale 的同型坑，注入前必须验证符号在作用域内）。
        if (!/initCorner\(SplatSource source, SplatCenter center/.test(src)) {
            console.warn(TAG + ' ⚠️ initCorner 签名不匹配（SplatCenter center），跳过中心优先闸门');
            return null;
        }
        var anchor = /([ \t]*)vec3 scale = getScale\(\);/;
        if (!anchor.test(src)) { console.warn(TAG + ' ⚠️ initCorner scale 锚点缺失，跳过中心优先闸门（仅影响显形顺序）'); return null; }
        var out = src.replace(anchor,
            '$1vec3 scale = getScale();\n'
            // ★ 球外降级不隐藏：球内=全尺寸写实(1.0)，球外=uWbDust（当前尘埃系数）。
            //   ⚠ 不可引用 uWbSkelScale（声明在格式 read chunk，而 gsplatCornerVS 也会被
            //     work-buffer 变体等不含该 read chunk 的 shader 引用 ⇒ undeclared ⇒ 编译
            //     失败全黑——2026-09-30 千岛湖实测踩坑）。故在本 chunk 自声明 uWbDust
            //     （pushUniform 下发同值），自给自足、全变体可编译。
            // ★ 2026-09-30 用户反馈「薄膜轮廓立不起来」：缩小高斯在远深度=亚像素，只剩零星闪光。
            //   demo 点云均匀可见的本质是**屏幕恒定点径** ⇒ 尘埃相改为按深度补偿的恒定屏幕尺寸
            //   （真实高斯纹理，非伪造形状）：wbDepth×0.0055 ≈ 全深度统一可视圆点；随 uWbDust→1
            //   smoothstep 平滑交还真实高斯尺度（每层无缝衔接）。中心球仍 dust×1.6 先转写实。
            + '$1float wbDepth = max(0.1, -center.view.z);\n'
            + '$1float wbD = uWbDust;\n'
            + '$1wbD = min(1.0, wbD * mix(1.0, 1.6, (distance(center.modelCenterModified, uWbFocus) <= uWbRadius) ? 1.0 : 0.0));\n'
            + '$1scale = mix(vec3(wbDepth * 0.0009), scale, smoothstep(0.60, 0.95, wbD));'
            // ★ 0.0009 实测标定（2026-09-30 · 真实出帧量化定案，非推断）：
            //   根因纠正——前几轮把「实心平涂」误判为「深度比例尺寸→远机位巨点」，
            //   但 `screen_px = scale_world×focalPx/wbDepth = 0.0016×focalPx` 与深度
            //   **无关**（depth 抵消）= 屏幕恒定点径。真因是**软高斯 σ 过大**：
            //   0.0016≈σ1.6px ⇒ 投影足迹 ~12-20px²，48k 点 ÷ 剪影 65k px² ≈ 14× 叠层
            //   ⇒ 邻域被填平（grain 0.064 / 均亮 147 = 平滑灰幕）。demo 硬边点径
            //   1.3~2.5px（足迹~5px²）叠层仅 ~5× ⇒ 留暗隙 = 颗粒感（grain 0.545）。
            //   ⇒ 0.0009≈σ0.9px（足迹~5-8px²）把叠层压到 ~6× ⇒ 暗隙重现、grain 回升。
            //   配合灰基色 0.45（=sRGB~115，对齐 demo 实测膜 115 而非规格 63）+ alpha 0.50
            //   （对齐 demo DUST_OPACITY=0.5）→ 均亮 100~120、grain≥0.4。
            //   0.0055→肥皂泡铺满（用户截图实证）勿回；0.0025/0.0016 叠层仍饱和勿回。
            // ★ 分幕纯粹性（2026-09-30 用户审查：无层级感）：球内不再无条件 1.0（那会让 L1 期
            //   中心写实+外围尘埃三态混一幅=脏糊），改为「球内加速恢复」——dust×1.6 封顶 1.0：
            //   L1 期全场同为尘埃（中心仅 1.6× 微强调，分幕干净）；L2 中段起中心先到写实、
            //   外围仍按幕推进（中心先写实 ✓）；L4 全场 1.0。
        );
        out = out.replace(/^/, 'uniform vec3 uWbFocus;\nuniform float uWbRadius;\nuniform float uWbDust;\n');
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
        try {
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
                else console.warn(TAG + ' ⚠️ 骨架色调/微尘补丁未匹配（uWbSkelK/uWbTone/uWbSkelScale 可能没进着色）');
            } else if (main !== undefined) {
                console.warn(TAG + ' ⚠️ ' + MAIN_VS_CHUNK + ' 不是字符串，跳过注入');
            }
            // ③ 微尘收细（★ 活 chunk = 各格式 read chunk，不再打孤儿 gsplatContainerReadVS；
            //    取证见 injectFormatReadVS 注释）—— 独立子补丁，fail-soft。
            //    ★ 一个 shader 只会 include 一个格式的 read chunk，故命中即止、且 uniform 不会重复声明。
            var scaled = 0;
            for (var fi = 0; fi < FORMAT_READ_CHUNKS.length; fi++) {
                var fkey = FORMAT_READ_CHUNKS[fi];
                var rd = chunkMap.get(fkey);
                if (typeof rd !== 'string') { continue; }
                var m3 = injectFormatReadVS(rd, fkey);
                if (m3) { chunkMap.set(fkey, m3); scaled += 1; }
                else if (rd.indexOf('uWbSkelScale') >= 0) { scaled += 1; }   // 已打过（重入）
            }
            if (scaled > 0) hit += 1;
            // ★ 2026-10-01 日志纪律修正：SCALE_SHRINK_ENABLED=false（默认）时三格式**必然**全部不匹配，
            //   此处若告警，每次注入都会刷一条 ⇒ 常态路径刷噪音 = 盖真信号（本项目铁律）。
            //   仅在「开关已开却仍不匹配」这一真正异常路径才告警。
            else if (SCALE_SHRINK_ENABLED) {
                console.warn(TAG + ' ⚠️ 收细开关已开但三格式均未匹配（getScale return 可能已改）');
            }
            // ④ 中心优先径向闸门（gsplatCornerVS / initCorner）—— 独立子补丁，fail-soft
            var corner = chunkMap.get('gsplatCornerVS');
            if (typeof corner === 'string') {
                var m4 = injectCornerVS(corner);
                if (m4) { chunkMap.set('gsplatCornerVS', m4); hit += 1; }
                else if (corner.indexOf('uWbRadius') >= 0) hit += 1;     // 已打过（重入）
                else console.warn(TAG + ' ⚠️ 中心优先闸门补丁未匹配（initCorner 可能已改）');
            } else if (corner !== undefined) {
                console.warn(TAG + ' ⚠️ gsplatCornerVS 不是字符串，跳过注入');
            }
        } catch (e) {
            // ★ 任何注入异常都降级为「不注入」：宁可没四层渐进，也绝不能让 shader 编译失败 / 黑屏。
            console.warn(TAG + ' ⚠️ applyInject 异常（降级：跳过注入，画面正常）: ' + (e && e.message));
            return 0;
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
            // ★ 日志必须报**所有处**都打上的证据，不能只报「闸门已注入」
            //   （2026-09-28：旧文案让「色调补丁没打上」这件事在日志里完全不可见，跑了三轮取证才发现）。
            console.log(TAG + ` ✅ shader 已注入 ${n} 处（显形闸门 + 骨架色调 + 微尘收细，ShaderChunks.get(device)）`);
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
                // ★★ 2026-10-02 修：`done` 必须与**最终生效的**水位一致。
                //   原实现先按 driver 的 dp 置 done=true，随后 manual 覆盖 revealK 却**不管 done**
                //   ⇒ 一旦「时间轴已跑完」再 `setProgress(0.35)`，state() 会报
                //     `{revealK: 0.35·count, done: true}` —— 自相矛盾。
                //   危害不是观感而是**判据污染**：6 个验收脚本都用 `while(!done)` 等「终态到齐」，
                //   done 假真会让它们在 35% 的画面上做「终态全量」判定（本项目反复踩的假绿形态）。
                if (manual === null) {
                    stats.revealK = Math.round(Math.max(0, Math.min(1, dp)) * timeline.count);
                    if (dp >= 1 && !stats.done) { stats.done = true; }
                } else {
                    stats.revealK = Math.round(Math.max(0, Math.min(1, manual)) * timeline.count);
                    stats.done = manual >= 1;        // ★ 手动锁自己决定 done（不再让 driver 抢答）
                }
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
            return;
        }
        if (manual !== null) {                       // 手动锁：不让时间轴回写
            stats.revealK = Math.round(Math.max(0, Math.min(1, manual)) * timeline.count);
            // ★ 同一不变式：手动锁下 done 必须由锁值推出（否则它停在上一轮的 true 上）
            stats.done = manual >= 1;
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

    /** 把当前水位写进材质。旧 shader 没有 uRevealK / uWbSkelScale 时 setParameter 被忽略，故静默失败即可。 */
    function pushUniform(mat) {
        if (!mat) return;
        try {
            mat.setParameter('uRevealK', stats.revealK);
            // ★ P2（m22-wb-ordertex）：独立序纹理通道就绪 ⇒ 闸门改走查表。
            //   未就绪（默认开关关着 / 建纹理失败 / 超内存上限）恒为 0 ⇒ 闸门分支 ②③ 照旧，
            //   与本次改动前**逐帧一致**（零回归）。
            var ot = (typeof window !== 'undefined' && window.__wbOrderTex) ? window.__wbOrderTex.state() : null;
            var otReady = !!(ot && ot.ready);
            lastOrderTexReady = otReady ? 1 : 0;
            mat.setParameter('uWbOrderReady', otReady ? 1 : 0);
            // ★ 每帧重推纹理：占位纹理换真纹理后就地替换，sampler 永远有合法	unsigned 纹理绑着，
            //   既避免「声明了没绑 ⇒ 全黑」，也让 m22 的绑定失败能在下一帧自然回落。
            if (ot && ot.samplerBound && window.__wbOrderTexTex) {
                try { mat.setParameter('uWbOrder', window.__wbOrderTexTex); } catch (e) { /* 静默：setParameter 失败不致命 */ }
            }
            mat.setParameter('uWbOrderSize', (otReady && ot.texW) ? ot.texW : 0);
            // ★ 双模式闸门参数：SOG（无字节重排）⇒ 哈希均匀散布模式（uRevealP=进度 0~1）；
            //   已重排模型 ⇒ 索引水位模式（uWbHash=0，原语义不变）。
            //   ★ 注意：uWbOrderReady 高优先级 ⇒ 此时 uWbHash/uRevealP 即使置位也不生效（分支 ① 先走）。
            var useHash = !stats.dataReady;
            mat.setParameter('uWbHash', useHash ? 1 : 0);
            mat.setParameter('uRevealP', timeline.count ? Math.max(0, Math.min(1, stats.revealK / timeline.count)) : 0);
            // ★ 微尘剪影尺寸：默认 1.0（不收细）；仅引擎四层渐进期由 m15 经 window.__wbPhase
            //   下发 <1 的尘埃系数。安全默认 1.0 ⇒ 即便 m15 未就绪/已退场也不会把高斯缩成 0（黑屏）。
            var ph = (typeof window !== 'undefined' && window.__wbPhase) || null;
            var sk = ph && ph.skelScale;
            mat.setParameter('uWbSkelScale', (sk && sk > 0.001) ? sk : 1.0);
            // ★ 角落 chunk 径向降级用的尘埃系数（与 uWbSkelScale 同值；独立 uniform 防跨 chunk 编译失败）
            mat.setParameter('uWbDust', (sk && sk > 0.001) ? sk : 1.0);
            // ★ 尘埃期半透明成膜系数（与 uWbDust 同值；独立 uniform 防跨 chunk 编译失败）：
            //   shader 内 `a *= mix(0.60, 1.0, smoothstep(0.05, 0.7, uWbAlpha))`（0.85→0.50→0.60 出帧标定）。
            //   默认 1.0 ⇒ 完全不调 alpha ⇒ 非四层路径零影响（安全默认，与 uWbSkelScale 同款）。
            mat.setParameter('uWbAlpha', (sk && sk > 0.001) ? sk : 1.0);
            // ★ 微尘期灰白基色混合（对应 demo L1/L2 薄膜 DUST_COLOR_LINEAR 固定灰白）：
            //   colorMix=0 → 纯灰白微尘（非真实色），colorMix=1 → 真实色。
            //   安全默认 1.0 ⇒ 非四层路径（m15 未激活/未就绪）= 真实色，零影响（防全灰白）。
            var cm = ph && typeof ph.colorMix === 'number' ? ph.colorMix : 1.0;
            mat.setParameter('uWbColorMix', cm);
            // ★ 中心优先径向闸门：radius=1e9 表示「失效=不裁剪任何点」（与 uRevealK 初值同款安全设计）
            mat.setParameter('uWbFocus', radial.focus);
            mat.setParameter('uWbRadius', radial.radius);
        } catch (e) { /* ignore */ }
    }

    /**
     * ★ 中心优先径向参数（每帧在 frameUpdate 钩子里重算）：
     *   ★ P0-3（2026-09-30 审查）：`center.modelCenterModified` 是**物体空间**，相机
     *     getPosition() 是**世界空间**——模型带 modelTransform（平移/缩放/180°翻转）或未归一
     *     （中心在 1e3 量级）时，两空间距离可差数量级 ⇒ 空场或闸门失效。修复：把相机位置
     *     **逆变换到物体空间**（focus = camPos_object），距离/半径全程同空间，任何
     *     平移/缩放/旋转自洽；语义也更贴用户诉求（「从镜头近处先写实」）。
     *   ★ P0-1：count=0（数据未就绪）⇒ radius=1e9 闸门失效（与 uRevealK=1e9 同款安全语义，
     *     否则首个拿到相机的帧会被 6% 半径裁成空场）。
     *   ★ P2-1/P2-2：组件查询缓存（30 帧刷新一次），不再每帧递归遍历场景图。
     *   拿不到相机/逆变换失败 ⇒ radius=1e9（闸门失效，零回归）。
     */
    var radial = { focus: [0, 0, 0], radius: 1e9 };
    var _radCache = { app: null, cam: null, ent: null, tick: -99 };
    var _radMat = null;              // 惰性 scratch（避免每帧分配 Mat4/Vec3）
    var _radVec = null;
    function updateRadial() {
        try {
            if (!timeline.count) { radial.radius = 1e9; return; }       // ★ P0-1：数据未就绪 ⇒ 不裁剪
            var gaf = (typeof getApplication === 'function') ? getApplication
                    : (typeof window !== 'undefined' && typeof window.getApplication === 'function' ? window.getApplication : null);
            if (!gaf) return;                                           // 拿不到 app ⇒ 保持 1e9
            _radCache.tick += 1;
            if (!_radCache.app || _radCache.tick % 30 === 0) {          // ★ P2-1：30 帧刷新一次组件缓存
                var app = gaf();
                if (!app || !app.root) return;
                var cams = app.root.findComponents('camera');
                var gcomps = app.root.findComponents('gsplat');
                var cam = null, i;
                for (i = 0; i < cams.length; i += 1) {                  // ★ P2-2：优先取启用中的相机
                    if (cams[i].enabled !== false && cams[i].entity && cams[i].entity.enabled !== false) { cam = cams[i]; break; }
                }
                if (!cam || !gcomps || !gcomps.length) return;
                _radCache.app = app; _radCache.cam = cam; _radCache.ent = gcomps[0].entity;
            }
            var cam2 = _radCache.cam, ent = _radCache.ent;
            if (!cam2 || !ent) return;
            var wp = cam2.entity.getPosition();
            var world = ent.getWorldTransform ? ent.getWorldTransform() : null;
            if (world) {
                // 物体空间相机位置：world⁻¹ · camPos —— 只用于推算**物体空间**的 maxR
                //（与 modelCenterModified 同空间，P0-3 同空间原则）；focus 固定取物体空间原点
                //（=模型中心，见下方 radial.focus 赋值）。
                if (!_radMat && typeof Mat4 === 'function' && typeof Vec3 === 'function') {
                    _radMat = new Mat4(); _radVec = new Vec3();
                }
                if (_radMat && _radVec && typeof _radMat.copy === 'function'
                    && typeof _radMat.invert === 'function' && typeof _radMat.transformPoint === 'function') {
                    _radMat.copy(world);
                    if (!_radMat.invert()) { radial.radius = 1e9; return; }   // 奇异矩阵 ⇒ 闸门失效
                    _radMat.transformPoint(wp, _radVec);
                    wp = _radVec;
                }
            }
            // ★★★ 黑屏根因修复（2026-09-30 用户截图实证）：focus 曾取**相机位置**——相机在
            // 模型包围球外，波从相机内部向外扩，半径长到够到模型面（≈36% 进度）前**所有高斯
            // 被裁 = 长时间黑屏**。focus 必须是**模型中心**（物体空间原点，轨道 pivot≈原点）：
            // 波从模型中心向外长，首帧即有中心小球（prog=0.06 ⇒ 6% 半径），永不黑屏。
            var dx = wp.x, dy = wp.y, dz = wp.z;
            if (!isFinite(dx) || !isFinite(dy) || !isFinite(dz)) { radial.radius = 1e9; return; }
            var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (!(d > 0)) { radial.radius = 1e9; return; }
            var maxR = d * 1.6;                                         // ≥ 模型包围半径（物体空间）
            var prog = Math.max(0, Math.min(1, stats.revealK / timeline.count));
            radial.radius = maxR * (0.06 + 0.94 * core.revealEase(prog));
            radial.focus = [0, 0, 0];   // ★ 波源=模型中心（物体空间原点），首帧即有中心小球、不黑屏
        } catch (e) { radial.radius = 1e9; }                            // 任何异常 ⇒ 闸门失效
    }

    function hookRenderer() {
        if (typeof GSplatQuadRenderer === 'undefined') return 'GSplatQuadRenderer 不可见';
        if (GSplatQuadRenderer.prototype.__wbRevealHooked) return null;
        var origFrame = GSplatQuadRenderer.prototype.frameUpdate;
        GSplatQuadRenderer.prototype.frameUpdate = function (params) {
            origFrame.call(this, params);
            stats.frames += 1;

            // ★★ 2026-10-13 octree(LOD) 路线守卫（见 m13-progressive.js 同名守卫注释）：
            //   LOD 在 WebGL2 回落 quad 渲染，每瓦片 splatId 从 0 重排——全局 reveal/
            //   dust/tone 序列对瓦片毫无意义（首瓦片 count=27.8万 被当全量标定 ⇒ 巨矩形）。
            //   octree 路线一律原生直通（不标定/不推 uniform/不打 chunk），WebGPU 由 m27 接管。
            try {
                if (window.__wbIsOctreeRoute && window.__wbIsOctreeRoute(this)) return;
            } catch (e) { /* 判定失败按非 octree 走原逻辑 */ }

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
            updateRadial();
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

    // ★★ 2026-10-13 LOD/octree(WebGL2 quad 回落) 专用出口：m27 在 octree 路线自行打补丁+推值。
    //   m13~m15 的帧驱动对 octree 守卫直通（见 frameUpdate 顶部守卫——单瓦片 count 标定
    //   会造成巨矩形/钳制尘点），但 chunk 注入器本身与路线无关（设备/材质级、幂等、
    //   内部有 __wbMatPatched 守卫）⇒ 开放给 m27 复用，避免第二份注入实现漂移。
    //   m27 推值契约：uRevealK 保持 1e9（分支③不激活）、uWbOrderReady=0（分支①不激活）、
    //   uWbHash=1 + uRevealP=progress（分支②哈希闸门对每瓦片 splatId 序无关 ⇒ 均匀显形）。
    window.__wbRevealChunkFx = {
        patch: function (device, material) {
            try {
                if (device) patchDeviceChunk(device);
                if (material) patchMaterialChunk(material);
            } catch (e) { /* fail-soft：补丁失败=原生渲染 */ }
        },
        pushStatic: function (material) {
            try { pushUniform(material); } catch (e) { /* fail-soft */ }
        }
    };

    window.__wbReveal = {
        installed: stats.installed,
        state: function () {
            return {
                installed: stats.installed, shaderPatched: stats.shaderPatched,
                dataReady: stats.dataReady, count: stats.count, revealK: stats.revealK,
                ms: timeline.ms, done: stats.done, frames: stats.frames,
                // ★ P2：本次已真正写进材质的那个值（验收脚本据此证明「开=1 / 关=0」运行期取值，
                //   而不是只看纹理有没有建出来 —— 只建不推同样会静默走错分支）
                orderTexReady: lastOrderTexReady === 1,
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

        disable: function () { timeline.enabled = false; manual = null; driver = null; stats.revealK = 1e9; radial.radius = 1e9; }
    };
    console.log(TAG + ' ✅ 已激活（shader 注入 + 每帧驱动）');
})();
