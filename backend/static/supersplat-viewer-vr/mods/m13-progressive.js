/* ===== M13 四层渐进渲染：splat 显形水位闸门（★ 自研，2026-09-28） =====
 * 加载方式: 经典 <script> 顺序加载，必须排在 m12-entry.js 之后（index.html:611）
 * 加载前提: mods/vendor-engine.js 以「顶层 class 声明」定义 GSplatQuadRenderer /
 *          GSplatResourceBase。经典 <script> 共享全局词法作用域 ⇒ 本模块可直接引用，
 *          无需改动 vendor-engine.js（m10-renderer.js 跨脚本使用
 *          GSPLAT_RENDERER_RASTER_CPU_SORT 已是同一范式）。
 *
 * --- ★.17 引擎融合 · 步骤 1「阀门连通性」成品 ---
 * 目标：证明引擎能被外部逐帧钳制为「只绘制前 N 个 splat」，且相机移动/流式到达后保持。
 *
 * 【为什么要两个阀门都要设】（vendor-engine.js 行号以 mods/vendor-engine.js 为准）
 *   - `numSplats`（引擎 59253 由 update 设置 → shader 63433/63437）
 *       作用 = VS 早退：`if (source.order >= numSplats) return false;` → gl_Position = discardVec。
 *       ⚠ 它**只省顶点执行，不省光栅负载**（被裁的 splat 仍会走完顶点变换）。
 *   - `meshInstance.instancingCount`（引擎 59252 → 24512 → 15397 的 gl.drawElementsInstanced）
 *       作用 = **真正的 draw 闸**，直接决定实例数。
 *   ⇒ 只设一个会出现「实例数对了但 shader 不裁（浪费 GPU）」或「反之（多余实例被画，画面缺内容）」。
 *
 * 【为什么还要 hook frameUpdate】（本模块最关键的一条工程约束）
 *   `update()` 只在 `result.rebuilt === true` 的三条路径被调用（引擎 62083 / 62091 / 62152），
 *   ⇒ 渐进放宽水位时若不再 rebuilt，`update` 不会被调用 ⇒ 钳制会「卡住」甚至被别的路径覆盖。
 *   `frameUpdate()`（引擎 59287）是 **per-renderer 每帧**入口 ⇒ 用它做兜底重设。
 *
 * 自研改动登记：见 CUSTOM_PATCHES.md「改动 7」。
 * re-apply 提示：升级 bundle 后搜索 `__wbProgressiveCheck` 确认本模块仍被加载。
 */
(function () {
    'use strict';

    const TAG = '[wb:progressive]';
    const __wbProgressiveCheck = true;   // re-apply 探针：搜这个字符串确认模块在场

    // ---------- 0. 依赖探测（决定性前提：拿不到 GSplatQuadRenderer 就整条路走不通）----------
    let RENDERER = null;
    let INSTANCE_SIZE = 0;
    try {
        if (typeof GSplatQuadRenderer === 'undefined') {
            throw new Error('GSplatQuadRenderer 不可见（vendor-engine.js 未以全局形式暴露，或本模块加载顺序错误）');
        }
        RENDERER = GSplatQuadRenderer;
        INSTANCE_SIZE = (typeof GSplatResourceBase !== 'undefined' && GSplatResourceBase.instanceSize) || 128;
    } catch (e) {
        console.error(`${TAG} ❌ 模块未激活，四层渐进显形不可用：`, e && e.message);
        window.__wbProgressive = {
            installed: false,
            reason: (e && e.message) || String(e),
            setLimit: function () { return false; },
            setRatio: function () { return false; },
            disable: function () { return false; },
            state: function () { return { installed: false }; }
        };
        return;
    }

    // ---------- 1. 状态 ----------
    let wbLimit = 0;          // 显形水位（splat 绝对数量）；0 = 不限制（终态红线默认值）
    const seenRenderers = new Set();
    const stats = {
        installed: true,
        instanceSize: INSTANCE_SIZE,
        frames: 0,            // frameUpdate 兜底命中次数（证明每帧通道在跑）
        updates: 0,           // update 钩子命中次数
        renderers: 0,
        lastCount: 0,         // 引擎上报的全量 active splats
        applied: 0,           // 本模块实际写入的水位
        instancingCount: 0,
        numSplats: 0
    };

    /**
     * ★★ 2026-10-13 octree(LOD) 路线守卫——修「石头绿植园闪烁/巨矩形/稀疏尘点」。
     *   【根因】LOD 模型（stream_url=lod-meta.json）在 WebGL2 下由引擎回落 quad/GLSL
     *   逐瓦片渲染，每块瓦片 rebuilt 都调 update(tileCount)——count 是**单瓦片**计数
     *   （首瓦片 27.8 万），而全模型 925 万点。本模块把它当全局水位写进
     *   numSplats/instancingCount ⇒ 每瓦片渲染被钳到一小撮 = 稀疏尘点 + 闪烁；
     *   m14/m15 再按这个错 count 标定时间轴推 reveal/dust/tone uniform ⇒ 巨矩形。
     *   【语义】octree 路线 = 引擎原生流式（m16 已做最粗层预取渐进），四层/图案调制
     *   全部直通；WebGPU 下 m27-wb-octree-fx(WGSL) 自行接管，与本守卫互不影响。
     */
    const isOctreeRoute = (renderer) => {
        try {
            // 权威路径：m16 钩 GSplatManager._createRenderer 挂的 world 引用
            // （renderer.node 是裸 GraphNode，entity 路径不可用）
            if (renderer && renderer.__wbWorldRef) {
                return renderer.__wbWorldRef.hasOctreeInstances === true;
            }
            return false;
        } catch (e) {
            return false;
        }
    };
    // 供 m14/m15/m17 复用（m13 最先加载，钩子安装时机最早）
    window.__wbIsOctreeRoute = isOctreeRoute;

    /**
     * 把某个 renderer 的显形水位钳到当前 wbLimit。
     * @returns {number} 实际生效的水位
     */
    const applyLimit = (renderer) => {
        const count = renderer.__wbCount || 0;
        if (!renderer.__wbApplied) renderer.__wbApplied = -1;   // -1 = 尚未写入（与合法值 0 区分）
        const target = wbLimit > 0 && count > 0 ? Math.min(wbLimit, count) : count;
        const applied = Math.max(0, Math.floor(target));
        if (applied === renderer.__wbApplied) return applied;

        renderer.__wbApplied = applied;
        try {
            if (renderer._material) {
                renderer._material.setParameter('numSplats', applied);
            }
            if (renderer.meshInstance) {
                renderer.meshInstance.instancingCount = Math.ceil(applied / INSTANCE_SIZE);
            }
        } catch (e) {
            console.warn(`${TAG} ⚠️ 写入阀门失败（已回退为不限制）:`, e && e.message);
            renderer.__wbApplied = count;
            return count;
        }
        return applied;
    };

    // ---------- 2. 钩子 A：update —— 立刻生效用的（引擎只在 rebuilt 时调用）----------
    if (typeof RENDERER.prototype.update === 'function') {
        const origUpdate = RENDERER.prototype.update;
        RENDERER.prototype.update = function (count, textureSize) {
            // ★ octree(LOD) 守卫：count 是单瓦片计数 ⇒ 不写 __wbCount（m14/m15 不得据此标定）、
            //   不钳 numSplats/instancingCount（否则每瓦片被截成一小撮 = 尘点/闪烁）
            if (isOctreeRoute(this)) {
                stats.updates++;
                stats.lastCount = count || 0;
                return origUpdate.call(this, count, textureSize);
            }
            this.__wbCount = count || 0;
            stats.updates++;
            stats.lastCount = count || 0;
            origUpdate.call(this, count, textureSize);
            applyLimit(this);
        };
    } else {
        console.warn(`${TAG} ⚠️ GSplatQuadRenderer.prototype.update 缺失，update 钩子未安装`);
    }

    // ---------- 3. 钩子 B：frameUpdate —— 每帧兜底（解决「不 rebuilt 时 update 不触发」）----------
    if (typeof RENDERER.prototype.frameUpdate === 'function') {
        const origFrameUpdate = RENDERER.prototype.frameUpdate;
        RENDERER.prototype.frameUpdate = function (params) {
            origFrameUpdate.call(this, params);
            stats.frames++;
            if (!seenRenderers.has(this)) {
                seenRenderers.add(this);
                stats.renderers = seenRenderers.size;
            }
            // ★ octree(LOD) 守卫：逐瓦片渲染不走全局水位钳制（原生全量）；
            //   同步置路由旗供 m17-wb-loop 停用强制出帧（updateLod 时序可能晚于首帧）
            if (isOctreeRoute(this)) {
                window.__wbOctreeRouteActive = true;
                return;
            }
            const applied = applyLimit(this);
            stats.applied = applied;
            if (this.meshInstance) stats.instancingCount = this.meshInstance.instancingCount;
        };
    } else {
        console.warn(`${TAG} ⚠️ GSplatQuadRenderer.prototype.frameUpdate 缺失，每帧兜底未安装`);
    }

    // ---------- 3.5 钩子 A2：流式「已到位点数」实时出口（★ 2026-10-07）----------
    //   【为什么必须这一条】`RENDERER.update(count)` 只在 world **rebuilt** 时被调用
    //   （vendor-engine.js:62083/62091/62152，`if (result.rebuilt)`）。流式模型在
    //   数据到齐前**从不 rebuilt** ⇒ `renderer.__wbCount` 恒 0 ⇒ m15 的 `st.count` 恒 0
    //   ⇒ driver 直接 `return 0` ⇒ **L1 完全不起跑**，海报从头盖到尾。
    //   实测（流式卡 #0，779 万点）：策略/序纹理 @56.2s → L1 @56.9s → 海报 @68.6s 移除，
    //   前 57 秒屏幕被海报死死挡住，"L1-L4 渐进"的价值完全看不见。
    //   【解法】GSplatWorldState.totalActiveSplats 是**每批数据到位就增长**的实时计数
    //   （vendor-engine.js:58230，`assignSplatOffsets` 末尾赋值），比 rebuilt 早得多。
    //   这里把它导出为 `window.__wbLiveSplats`，供 m15 播种 L1 时间轴。
    if (typeof GSplatWorldState !== 'undefined'
        && typeof GSplatWorldState.prototype.assignSplatOffsets === 'function'
        && !GSplatWorldState.prototype.__wbCountHooked) {
        const origAssign = GSplatWorldState.prototype.assignSplatOffsets;
        GSplatWorldState.prototype.assignSplatOffsets = function (...args) {
            const r = origAssign.apply(this, args);
            try {
                const n = this.totalActiveSplats || 0;
                if (n > 0) window.__wbLiveSplats = n;
            } catch (e) { /* 忽略：仅用于早期播种 */ }
            return r;
        };
        GSplatWorldState.prototype.__wbCountHooked = true;
        console.log(`${TAG} ✅ 流式到位点数出口已安装（GSplatWorldState.totalActiveSplats → __wbLiveSplats）`);
    } else {
        console.warn(`${TAG} ⚠️ GSplatWorldState.assignSplatOffsets 不可见，流式早期 L1 播种不可用（退化为终态才起跑）`);
    }

    // ---------- 4. 对外 API（供页面/父进程驱动）----------
    const clampInt = (v) => {
        const n = Math.floor(Number(v));
        return Number.isFinite(n) && n > 0 ? n : 0;
    };

    window.__wbProgressive = {
        installed: true,

        /** 绝对数量水位。0 = 不限制（终态红线） */
        setLimit: (n) => { wbLimit = clampInt(n); return wbLimit; },

        /** 比例水位（0~1 的浮点数），按引擎上报的 active splats 折算 */
        setRatio: (r) => {
            const p = Number(r);
            wbLimit = (Number.isFinite(p) && p > 0 && p < 1) ? Math.max(1, Math.floor(stats.lastCount * p)) : 0;
            return wbLimit;
        },

        /** 解除限制，回到引擎原行为（终态必须调用此函数或 setLimit(0)） */
        disable: () => { wbLimit = 0; return 0; },

        /** 读数（验收脚本用） */
        state: () => ({
            installed: true,
            limit: wbLimit,
            frames: stats.frames,
            updates: stats.updates,
            renderers: stats.renderers,
            lastCount: stats.lastCount,
            applied: wbLimit > 0 && stats.lastCount > 0
                ? Math.min(wbLimit, stats.lastCount)
                : stats.lastCount,
            instancingCount: stats.instancingCount,
            numSplats: stats.applied
        })
    };

    console.log(`${TAG} ✅ 已激活（instanceSize=${INSTANCE_SIZE}，rebuilt 钩子 + 每帧兜底双通道）`);
})();
