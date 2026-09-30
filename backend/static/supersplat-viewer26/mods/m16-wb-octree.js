/**
 * m16-wb-octree.js — 四层渐进 · octree 流式分支（demo 四层技术在原生引擎 octree 路线的落点）
 * ---------------------------------------------------------------------------------------------
 * 【为什么需要这个 mod】（2026-09-30 浏览器实测定位）
 *   后端 "streaming" 模型 = lod-meta.json（含八叉树 tree 结构 + 各节点 lods[].fileIndex 瓦片）。
 *   引擎路由：GSplatHandler._getParser() 对 basename === "lod-meta.json" 走 GSplatOctreeParser
 *   → GSplatOctreeResource → GSplatHybridRenderer（gsplatHybridVS 材质）。
 *   而四层 mods（m13 闸门 / m14 重排+微尘+tone / m15 相位）全部挂在 GSplatQuadRenderer +
 *   GLSL chunk 上 ⇒ 对 octree 流式零接管：
 *     · 无自动呈现：引擎按「相机视锥优先级」逐瓦片拉取，不动相机就不拉新瓦片；
 *     · 无 L1~L3：没有微尘收细、没有 tone，只有原生「局部局部渐显」。
 *
 * 【本 mod 做什么】（v1，fail-soft，不改 vendor，不碰 m13~m15）
 *   1. 首帧自动预取「全树最粗 LOD」：复刻引擎自身两步（octree.ensureFileResource(fi) +
 *      prefetchPending.add(fi)），把每个节点的最粗瓦片全部入队 ⇒ 不点鼠标自动出全模型剪影。
 *      八叉树天然空间均匀 ⇒ 这就是 demo L1「全模型剪影」在 octree 路线的等价物。
 *   2. 提升 assetLoader.maxConcurrentLoads 并发 ⇒ 细化（向目标 LOD 收敛）自动推进，不再依赖交互。
 *   3. 暴露 window.__wbOctree 供排障。
 *
 * 【v1 已知边界 / 后续路线】
 *   · hybrid 材质是 WGSL（gsplatHybridVS），GLSL chunk 注入（uWbTone/uWbSkelScale）不覆盖它；
 *     octree 路线的「微尘收细 + tone 渐变」需要 WGSL uniform-buffer 注入，另开 mod（m17）做。
 *   · SogParser（普通 meta.json，非 lod-meta）的属性维度分批（方案文档 §4.2）另开 mod 做。
 *   · 任一引擎内部结构变化 ⇒ try/catch 降级回引擎原生行为，绝不抛错断渲染。
 */
(function () {
    'use strict';

    var TAG = '[wb:octree]';
    var STATE = { installed: false, prefetched: 0, totalNodes: 0 };

    // 最粗可用瓦片：node.lods 从细到粗（index 越大越粗，lodLevels-1 为最粗）。
    // 逐级向粗回退找第一个有 file 的 lod（有些节点高层缺失 fileIndex=-1）。
    function coarsestFileIndex(octree, node) {
        var lods = node && node.lods;
        if (!lods || !lods.length) return -1;
        var maxLod = (typeof octree.lodLevels === 'number' ? octree.lodLevels : lods.length) - 1;
        for (var l = Math.min(maxLod, lods.length - 1); l >= 0; l--) {
            var fi = lods[l] && lods[l].fileIndex;
            if (typeof fi === 'number' && fi !== -1) return fi;
        }
        return -1;
    }

    // 首帧自动预取全树最粗 LOD（复刻引擎自身两步；只跑一次）
    function prefetchCoarsest(inst) {
        if (inst.__wbPrefetched) return;
        inst.__wbPrefetched = true;
        var octree = inst.octree;
        if (!octree || !Array.isArray(octree.nodes)) return;

        // 并发提升：细化自动推进，不等相机
        try {
            var loader = octree.assetLoader;
            if (loader && typeof loader.maxConcurrentLoads === 'number') {
                loader.maxConcurrentLoads = Math.max(loader.maxConcurrentLoads, 6);
            }
        } catch (e) { /* 并发提升失败不影响主流程 */ }

        var nodes = octree.nodes;
        var queued = 0;
        for (var i = 0; i < nodes.length; i++) {
            var fi = coarsestFileIndex(octree, nodes[i]);
            if (fi === -1) continue;
            try {
                octree.ensureFileResource(fi);                      // 引擎同款第①步：注册
                if (!octree.getFileResource(fi) && inst.prefetchPending) {
                    inst.prefetchPending.add(fi);                   // 引擎同款第②步：入队
                }
                queued++;
            } catch (e) { /* 单节点失败跳过，不影响其它节点 */ }
        }
        STATE.prefetched = queued;
        STATE.totalNodes = nodes.length;
        console.log(TAG + ' ✅ 首帧自动预取最粗 LOD：' + queued + '/' + nodes.length
            + ' 节点（全模型剪影自动呈现，不依赖相机）');
    }

    function hookInstance() {
        if (typeof GSplatOctreeInstance === 'undefined' || !GSplatOctreeInstance.prototype) {
            console.warn(TAG + ' ⚠️ GSplatOctreeInstance 不可见，octree 自动预取不启用');
            return false;
        }
        var origUpdateLod = GSplatOctreeInstance.prototype.updateLod;
        if (typeof origUpdateLod !== 'function') {
            console.warn(TAG + ' ⚠️ updateLod 不存在（引擎结构变化），降级为引擎原生行为');
            return false;
        }
        GSplatOctreeInstance.prototype.updateLod = function () {
            try { prefetchCoarsest(this); } catch (e) {
                console.warn(TAG + ' ⚠️ 自动预取异常（降级）: ' + (e && e.message));
            }
            return origUpdateLod.apply(this, arguments);
        };
        return true;
    }

    STATE.installed = hookInstance();
    window.__wbOctree = STATE;

    // 外部可手动补预取（排障用）
    window.__wbOctreePrefetch = function () {
        try {
            var world = window.__wbWorld || null;                   // 若 m10 有暴露 world 则用之
            void world;                                             // v1 仅依赖 updateLod 首帧钩子
            console.log(TAG + ' 首帧钩子已生效（updateLod 每帧驱动，无需手动补预取）');
        } catch (e) { console.warn(TAG + ' ' + (e && e.message)); }
    };

    console.log(TAG + (STATE.installed
        ? ' ✅ 已激活（lod-meta.json → 首帧自动预取全树最粗 LOD + 并发提升）'
        : ' ❌ 未激活（octree 流式保持引擎原生行为）'));
})();
