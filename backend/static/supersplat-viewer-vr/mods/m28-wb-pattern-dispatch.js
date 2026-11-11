/**
 * m28-wb-pattern-dispatch.js — 通用「图案切换」调度门面（插件式 register，路线解耦）
 * ---------------------------------------------------------------------------------------------
 * 【为什么需要这个 mod】（2026-10-12 架构重构，回应"每次新技术都要重接管线"）
 *   此前"显形特效/图案切换"的调用是**全局函数被逐个 mod 硬包装**：
 *     · m23 定义 window.__wbStrategiesSetStrategy（GLSL/quad 路线）
 *     · m22 定义 window.__wbOrderTexRebuild（quad 路线重建）
 *     · m24 面板直接调这两个全局
 *     · m27 为支持 LOD/octree(WGSL) 路线，**硬 wrap 这两个全局**去拦截
 *   ⇒ 每来一个新渲染内核（将来 Spark 或其他支持显形的路线），就得再写一个 mod
 *     去 wrap 更多全局 ⇒ 这正是"每次新技术渲染模型都要重新使用一个管线链路"的根因。
 *
 * 【本 mod 做什么：插件式门面】
 *   提供一个单一调度门面 window.__wbPattern：
 *     · register(route, handler)  —— 各渲染路线自行注册自己的 handler
 *         handler = { priority?, isActive(), setStrategy(key,payload), rebuild() }
 *     · setStrategy(key, payload) / rebuild() —— 面板(future/任何调用方)只调这两个
 *       门面自动挑选"当前 active 的路线 handler"（按 priority 降序取第一个 active）执行；
 *       若没有 active handler，回落 legacy 全局(__wbStrategiesSetStrategy/__wbOrderTexRebuild)
 *       ⇒ 旧 viewer 构建 / 未注册路线行为不变（向后兼容，fail-soft）。
 *   ★ 关键收益：新增显形路线 = 只调用一次 register，面板(m24)与既有 m22/m27 一行都不用改。
 *
 * 【红线（继承全部 wb 纪律）】
 *   · fail-soft：handler 抛异常 ⇒ 捕获并回落 legacy 全局，绝不抛错断渲染。
 *   · 幂等：重复加载本文件只生效一次（window.__wbPattern.__facade 守卫）。
 *   · 不改 vendor-engine.js / m22 / m23 / m24 / m27 一行既有逻辑（仅新增 register 调用）。
 *   · 加载顺序：必须排在所有 register 调用方(m22/m23/m27/m24)之前（index.html 置 m23 前）。
 */
(function () {
    'use strict';

    var TAG = '[wb:pattern]';
    // 幂等守卫：旧构建可能已注入过同名对象 ⇒ 直接复用，不重复初始化
    if (window.__wbPattern && window.__wbPattern.__facade) {
        console.log(TAG + ' ↺ 已存在，跳过重复初始化');
        return;
    }

    // route → handler 注册表（handler 含 priority / isActive / setStrategy / rebuild）
    var handlers = [];
    // ★ 2026-11-01 (#41)：调用方「要哪个图案」的单一真源。
    //   面板挂载时恢复上次选择往往早于任何路线激活（octree 的 isActive 要等
    //   updateLod 抓到 count>0），那一刻派发只能回落 legacy ⇒ 后激活的路线永远
    //   收不到这个意图（LOD 模型重开后图案恒为出厂 random）。记下意图供路线认领。
    var lastSet = null;           // { key, route }  route = 实际派发去向

    function safeCall(fn, fallback, label) {
        try {
            return fn();
        } catch (e) {
            console.warn(TAG + ' ⚠️ handler.' + label + ' 异常，回落 legacy: ' + (e && e.message));
            try { return fallback(); } catch (e2) { return { ok: false, reason: 'handler-failed:' + (e && e.message) }; }
        }
    }

    function legacySet(key, payload) {
        if (typeof window.__wbStrategiesSetStrategy === 'function') {
            return window.__wbStrategiesSetStrategy(key, payload);
        }
        return { ok: false, reason: 'legacy-strategy-missing' };
    }
    function legacyRebuild() {
        if (typeof window.__wbOrderTexRebuild === 'function') {
            return window.__wbOrderTexRebuild();
        }
        return { ok: false, reason: 'legacy-rebuild-missing' };
    }

    var facade = {
        __facade: true,

        /** 注册一条渲染路线的图案切换 handler（同 route 重复注册会覆盖）。 */
        register: function (route, handler) {
            if (!route || !handler || typeof handler.isActive !== 'function') {
                console.warn(TAG + ' ⚠️ register 入参非法（route/handler.isActive 缺失），忽略: ' + route);
                return false;
            }
            // 去重：同 route 先移除旧 handler
            handlers = handlers.filter(function (h) { return h.route !== route; });
            handlers.push({
                route: route,
                priority: typeof handler.priority === 'number' ? handler.priority : 0,
                isActive: handler.isActive,
                setStrategy: (typeof handler.setStrategy === 'function') ? handler.setStrategy : function () { return { ok: false, reason: 'no-setStrategy' }; },
                rebuild: (typeof handler.rebuild === 'function') ? handler.rebuild : function () { return { ok: false, reason: 'no-rebuild' }; },
                // ★ 2026-10-14：supports 必须**随注册保存**——漏存它，门面的 supports() 查询
                //   永远走 `typeof h.supports !== 'function' → return true` 兜底 ⇒ 置灰全失效
                //   （v3.2 首跑实锤：supHeart=true / greyed=0，LOD 归并键一个都没置灰）。
                supports: (typeof handler.supports === 'function') ? handler.supports : null
            });
            // 按 priority 降序：高优先级路线优先被选中（同模型多路线不会共存，仅确定性保险）
            handlers.sort(function (a, b) { return b.priority - a.priority; });
            console.log(TAG + ' ✅ 路线注册: ' + route + '（当前路线=' + this.routes().join(',') + '）');
            return true;
        },

        /** 返回当前 active 的 handler（priority 最高且 isActive()===true）。 */
        _activeHandler: function () {
            for (var i = 0; i < handlers.length; i++) {
                try { if (handlers[i].isActive()) return handlers[i]; } catch (e) { /* 该路线 isActive 抛错 ⇒ 跳过 */ }
            }
            return null;
        },

        /** 通用入口：切换图案。优先走 active handler，否则回落 legacy 全局。 */
        setStrategy: function (key, payload) {
            var h = this._activeHandler();
            lastSet = { key: key, route: h ? h.route : 'legacy', params: (payload && payload.params) || null };
            // ★ 2026-10-13：派发去向必须留痕——「点了没反应」排障第一现场就是这里
            //   （本次 quad 误路由 octree 即靠此定位；无 handler 时也明说回落 legacy）。
            console.log(TAG + ' ⇗ setStrategy「' + key + '」⇒ ' + (h ? ('handler:' + h.route) : 'legacy'));
            if (h) return safeCall(function () { return h.setStrategy(key, payload); }, function () { return legacySet(key, payload); }, 'setStrategy');
            return legacySet(key, payload);
        },

        /**
         * 最近一次「调用方想要的图案」+ 当时的实际派发去向。
         * 路线在自身激活后才问得到这个 ⇒ 认领派发时还不归它管的意图（见 m27 adoptStrategy）。
         */
        last: function () { return lastSet ? { key: lastSet.key, route: lastSet.route, params: lastSet.params } : null; },

        /** 通用入口：重建（纹理/重播）。优先走 active handler，否则回落 legacy 全局。 */
        rebuild: function () {
            var h = this._activeHandler();
            if (h) return safeCall(function () { return h.rebuild(); }, function () { return legacyRebuild(); }, 'rebuild');
            return legacyRebuild();
        },

        /**
         * ★ 2026-10-14 路线诚实化查询：该图案 key 在当前 active 路线上是否有**确切**效果。
         *   · handler 提供 supports(key) ⇒ 以其为准（octree 路线据此置灰归并键/回落不支持键）；
         *   · handler 未提供 / 无 active handler ⇒ 返回 true（legacy 全局路线不置灰，保持旧行为）。
         * 面板(m24)用它给按钮加置灰态 + title 说明，杜绝"点了没反应/看不出区别"的误导。
         */
        supports: function (key) {
            var h = this._activeHandler();
            if (!h || !h.supports) return true;
            try { return !!h.supports(key); } catch (e) { return true; }
        },

        // ── 调试/排障辅助 ──
        routes: function () { return handlers.map(function (h) { return h.route; }); },
        activeRoute: function () { var h = this._activeHandler(); return h ? h.route : null; }
    };

    window.__wbPattern = facade;
    console.log(TAG + ' ✅ 通用图案切换调度门面就绪（插件式 register；面板只调 setStrategy/rebuild；legacy 回落已挂）');
})();
