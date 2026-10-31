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

    // ★★ 节点中心空间交错序（2026-09-30 修扫掠锋面）：八叉树 nodes 数组序 = DFS 深度序，
    //   相邻 index 在空间也相邻 ⇒ 按 index 顺序入队时并发下载同一空间块簇 ⇒ 出现锐利
    //   左右/前后扫掠锋面（用户实测 HKU streaming 帧实证）。修法 = 把节点按包围盒中心
    //   归一化到 [0,2^k)^3 后按位反转（Morton Z-order 反转）排列 ⇒ 入队顺序在空间全场
    //   散布，并发加载画面同步变密而非逐块推进（与桌面 pointCloudSkeleton.stripedIndex
    //   条纹交错同思想，移植到 3D 八叉树）。复杂度 O(n)，对 ≤几万节点 negligible。
    function buildSpatialInterleaveOrder(octree) {
        var nodes = octree.nodes;
        var n = nodes.length;
        if (n <= 1) return [0];
        // 包围盒整体 min/max
        var bf = octree.nodeBoundsMinMax;
        if (!bf || bf.length < n * 6) return null;   // 兜底：无 bounds 数据则退回原序
        var minx = Infinity, miny = Infinity, minz = Infinity;
        var maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
        for (var i = 0; i < n; i++) {
            var b = i * 6;
            if (bf[b] < minx) minx = bf[b];
            if (bf[b+1] < miny) miny = bf[b+1];
            if (bf[b+2] < minz) minz = bf[b+2];
            if (bf[b+3] > maxx) maxx = bf[b+3];
            if (bf[b+4] > maxy) maxy = bf[b+4];
            if (bf[b+5] > maxz) maxz = bf[b+5];
        }
        var dx = maxx - minx || 1, dy = maxy - miny || 1, dz = maxz - minz || 1;
        // 量化到 256^3 格，按位反转交错（Morton 解码视角的倒序）
        var BITS = 8, MASK = (1 << BITS) - 1;
        function rev(x) {
            x = ((x & 0xF0) >> 4) | ((x & 0x0F) << 4);
            x = ((x & 0xCC) >> 2) | ((x & 0x33) << 2);
            x = ((x & 0xAA) >> 1) | ((x & 0x55) << 1);
            return x & MASK;
        }
        function mortonRev(gx, gy, gz) {
            // 各轴 bitReverse 后交错排列（不真做 Morton 编码，仅按 bitReverse 位交错
            // 组合 ⇒ 得到「全场空间散布」序，效果等同 Z-order 反转且常数因子更小）
            var v = 0;
            for (var b = 0; b < BITS; b++) {
                v |= (((gx >> b) & 1) << (b * 3))
                  |  (((gy >> b) & 1) << (b * 3 + 1))
                  |  (((gz >> b) & 1) << (b * 3 + 2));
            }
            return v;
        }
        // 对每个节点算交错键，按键排序 ⇒ 散布序
        var keyed = new Array(n);
        for (var i = 0; i < n; i++) {
            var bb = i * 6;
            var cx = ((bf[bb] + bf[bb+3]) * 0.5 - minx) / dx * MASK | 0;
            var cy = ((bf[bb+1] + bf[bb+4]) * 0.5 - miny) / dy * MASK | 0;
            var cz = ((bf[bb+2] + bf[bb+5]) * 0.5 - minz) / dz * MASK | 0;
            keyed[i] = { i: i, k: mortonRev(rev(cx & MASK), rev(cy & MASK), rev(cz & MASK)) };
        }
        keyed.sort(function (a, b) { return a.k - b.k; });
        var order = new Array(n);
        for (var j = 0; j < n; j++) order[j] = keyed[j].i;
        return order;
    }

    // ★★ 2026-10-14「相机优先首波」（抽帧实证：海报刚撤时画面 69% 像素近黑——探针
    //   tests/probe-reveal-content.mjs 量化：meanLum 24 / 非黑像素 25% / 暗像素 69%）。
    //   根因：纯空间交错序让 430 片「全场散布」入队 ⇒ 第一个真完成的瓦片常在相机背后或视锥外
    //   ⇒ m27 的「≥1 片真完成」闩锁满足并揭幕，画面却没内容（=用户看到的"揭完还是黑"）。
    //   修法：先入队相机正前方最近的 FIRST_WAVE_N 片（闩锁即被"有意义的瓦片"满足），
    //   其余仍按空间交错序（保留消除扫掠锋面的收益）。
    var FIRST_WAVE_N = 8;
    function cameraFirstWave(octree, camNode, bf) {
        try {
            if (!camNode || !bf || typeof camNode.getPosition !== 'function') return null;
            var p = camNode.getPosition();
            var f = camNode.forward;
            if (!f) return null;
            var fx = f.x, fy = f.y, fz = f.z;
            var fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
            fx /= fl; fy /= fl; fz /= fl;
            var nodes = octree.nodes, n = nodes.length, scored = [];
            for (var i = 0; i < n; i++) {
                var fi = coarsestFileIndex(octree, nodes[i]);
                if (fi === -1) continue;
                var bb = i * 6;
                var vx = (bf[bb] + bf[bb + 3]) * 0.5 - p.x;
                var vy = (bf[bb + 1] + bf[bb + 4]) * 0.5 - p.y;
                var vz = (bf[bb + 2] + bf[bb + 5]) * 0.5 - p.z;
                var d = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
                var ang = (vx * fx + vy * fy + vz * fz) / d;     // 1=正前方
                scored.push({ i: i, s: d * (1.0 - 0.55 * ang) }); // 近且正前 ⇒ 分低
            }
            scored.sort(function (a, b2) { return a.s - b2.s; });
            var out = [];
            for (var k = 0; k < Math.min(FIRST_WAVE_N, scored.length); k++) out.push(scored[k].i);
            return out;
        } catch (e) { return null; }
    }

    // 首帧自动预取全树最粗 LOD（复刻引擎自身两步；只跑一次）
    function prefetchCoarsest(inst, camNode) {
        if (inst.__wbPrefetched) return;
        inst.__wbPrefetched = true;
        var octree = inst.octree;
        if (!octree || !Array.isArray(octree.nodes)) return;

        // 并发提升：细化自动推进，不等相机
        // ★ 2026-10-06 曾把 6 提到 12（理由：以为「首瓦片串行下载拖慢 L1」）——
        //   **实测证伪并已回滚**：冷缓存下把海报停留 5.6s → 5.4s（仅 0.2s，在噪声内），
        //   且 `first-frame→L1` 空窗期间**瓦片请求一条都没发出**（427 条请求全是前端资源）
        //   ⇒ 那 2.7s 是**软渲染下 GPU 出画**耗时，不是下载并发。
        //   ⇒ 并发不是瓶颈，保持 6（与原值一致，避免无依据的改动）。
        try {
            var loader = octree.assetLoader;
            if (loader && typeof loader.maxConcurrentLoads === 'number') {
                // ★ 2026-10-14：6→10。早揭闩锁要「2 个瓦片真完成」才揭海报，首屏并发
                //   直接决定海报等待时长（headless 实测 2 瓦片≈3.6s，其中下载排队是主因）。
                loader.maxConcurrentLoads = Math.max(loader.maxConcurrentLoads, 10);
            }
        } catch (e) { /* 并发提升失败不影响主流程 */ }

        var nodes = octree.nodes;
        // ★ 按空间交错序入队（修扫掠锋面）：原数组序=DFS 邻接 ⇒ 并发下载成块浮现；
        //   交错序让并发请求分散全场 ⇒ 画面同步变密。详见 buildSpatialInterleaveOrder。
        var order = buildSpatialInterleaveOrder(octree) || nodes.map(function (_, i) { return i; });

        // ★★ 相机优先首波插到队首（揭幕瞬间画面无内容的根治，见 cameraFirstWave 注释）
        var wave = cameraFirstWave(octree, camNode, octree.nodeBoundsMinMax) || [];
        var seen = {}, full = [];
        if (wave.length) {
            for (var w = 0; w < wave.length; w++) { seen[wave[w]] = 1; full.push(wave[w]); }
        }
        for (var oi = 0; oi < order.length; oi++) { if (!seen[order[oi]]) full.push(order[oi]); }

        var queued = 0;
        for (var q = 0; q < full.length; q++) {
            var i = full[q];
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
        STATE.firstWave = wave.length;
        console.log(TAG + ' ✅ 首帧自动预取最粗 LOD（相机优先 ' + wave.length + ' 片 + 空间交错序）：'
            + queued + '/' + nodes.length + ' 节点（首波=相机正前方最近 ⇒ 揭幕即有内容）');
    }

    // ★★ 2026-10-13 octree 路由识别基建：把 GSplatWorld 挂到 renderer 实例上。
    //   【为什么需要】renderer.node 是 GSplatManager 的裸 GraphNode("GSplatManager")，
    //   不是 Entity ⇒ 无法 node.gsplat.resource 探测。而 GSplatWorld.hasOctreeInstances
    //   是引擎自己的权威判定（GSplatManager._onDeviceRestored 同款）。
    //   m13/m14/m15 的守卫经 window.__wbIsOctreeRoute(renderer) 读它 ⇒ 确定性、无时序竞态。
    function hookManager() {
        try {
            if (typeof GSplatManager === 'undefined' || !GSplatManager.prototype
                || typeof GSplatManager.prototype._createRenderer !== 'function'
                || GSplatManager.prototype.__wbWorldRefHooked) return false;
            var origCreate = GSplatManager.prototype._createRenderer;
            GSplatManager.prototype._createRenderer = function (mode) {
                var r = origCreate.apply(this, arguments);
                try { if (this.renderer && this.world) this.renderer.__wbWorldRef = this.world; } catch (e) { /* 失败仅影响守卫判定 */ }
                return r;
            };
            GSplatManager.prototype.__wbWorldRefHooked = true;
            return true;
        } catch (e) { return false; }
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
            // ★ 2026-10-13 路由旗：octree 会话标记（每 iframe 单模型，无跨模型泄漏）。
            //   m17-wb-loop 据此停用「四层未完成强制出帧」——octree 无四层时间轴，
            //   done 永不为真，不旗标会永久强制渲染空烧 GPU。
            try { window.__wbOctreeRouteActive = true; } catch (e) { /* 忽略 */ }
            try { prefetchCoarsest(this, arguments[0]); } catch (e) {   // ★ 传入相机节点（首波优先用）
                console.warn(TAG + ' ⚠️ 自动预取异常（降级）: ' + (e && e.message));
            }
            return origUpdateLod.apply(this, arguments);
        };
        return true;
    }

    STATE.installed = hookInstance();
    STATE.worldRefHooked = hookManager();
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
