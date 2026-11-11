/**
 * m29-wb-octree-preload.js — LOD 粗瓦片网络预热（毫秒级揭幕杠杆）
 * ---------------------------------------------------------------------------------------------
 * 【为什么需要这个 mod】（2026-10-14）
 *   引擎的 octree 流式路线是「按需 + 首帧预取」：GSplatOctreeInstance.updateLod 首次跑时
 *   （m16 hookInstance）才把全树最粗 LOD 入队（vendor-engine.js:57478 / m16 prefetchCoarsest）。
 *   但那一刻引擎已经：boot + 解析 lod-meta.json + 建 430+ 节点树 + 首帧渲染 之后——
 *   首片粗瓦片的【网络请求】才发出。网络腿被串行排在引擎启动之后，冷加载/远程加载时
 *   这段等待是揭幕前「海报停留 3s+」的实打实组成部分（热缓存那次之所以快，正因为瓦片已在
 *   HTTP 缓存里，引擎请求秒命中）。
 *
 * 【本 mod 做什么】把网络腿从引擎启动后【提前到引擎 boot 期间并行】：
 *   脚本求值阶段（sse.config 已就绪、引擎 octree 实例尚未建立）即：
 *   ① fetch lod-meta.json → 解析 filenames / tree / lodLevels；
 *   ② 复刻引擎「最粗 LOD」判定（每个节点取 lodLevels-1 向下第一个 fileIndex≠-1）收集唯一 fileIndex；
 *   ③ 用与引擎【逐字一致】的 URL 规则（join(dir(contentUrl), filenames[fi])，见 vendor:57898）
 *      并发预热这些粗瓦片进浏览器 HTTP 缓存（有限并发 8，force-cache 填充）。
 *   引擎随后 ensureFileResource → assetLoader.load(sameUrl) 命中缓存 ⇒ 跳过网络、立即解码 ⇒ 揭幕提前。
 *
 * 【红线（fail-soft，绝不碰渲染逻辑）】
 *   · 只发只读 fetch 预热，不调用 octree / ensureFileResource / updateLod / 任何材质/uniform；
 *   · 引擎内部结构（nodes/tree 形态）按"容错递归"兜底，结构识别失败则【静默不预热】（引擎原生照旧）；
 *   · 任一异常（无 sse.config / 非 LOD / fetch 失败 / URL 解析失败）一律 try/catch 吞掉，回落引擎原生；
 *   · 不广播消息、不改 STATE、不占渲染线程（fetch 走网络线程，解码仍归引擎）；
 *   · 不改 vendor-engine.js / m12~m28 一行代码。
 *   · 与 m16 预取【互补不冲突】：m16 把瓦片入引擎队列，本 mod 只填底层 HTTP 缓存，二者正交。
 */
(function () {
    'use strict';

    var TAG = '[wb:octree-preload]';
    if (window.__wbOctreePreloadDone) return;
    window.__wbOctreePreloadDone = true;

    // ① 取 contentUrl 并判定是否为 LOD（lod-meta.json）路线
    var contentUrl = '';
    try {
        var _cfg = window.sse && window.sse.config;
        contentUrl = (_cfg && _cfg.contentUrl) || '';
    } catch (e) { return; }   // 取不到 config ⇒ 不预热（回落引擎原生）
    if (!/lod-meta\.json/i.test(String(contentUrl || ''))) return;   // 非 LOD 路线不预热
    // ★ m30（vendor 前最早预热）已对同一 contentUrl 预热过 ⇒ 跳过，避免重复请求/日志
    //   （m30 存的是 location.href 归一化的绝对 URL，这里同样归一化后再比）
    try {
        var _abs = new URL(contentUrl, location.href).href;
        if (window.__wbEarlyPreloadDone === _abs) {
            console.log(TAG, 'm30 已在 vendor 前预热同一 contentUrl，本模块跳过');
            return;
        }
    } catch (e2) { /* 归一化失败则照旧跑预热 */ }

    // 与引擎 vendor-engine.js:57898 path.join(dir, name) 严格对齐的 URL 拼装
    function tileUrl(filename, base) {
        // PlayCanvas path.getDirectory 去掉最后一段；path.join 对相对名做 POSIX 归一。
        // new URL(rel, base) 对相对路径的归一结果与 path.join 一致（无 .. 的相对名逐字等价）。
        try { return new URL(filename, base).href; } catch (e) { return null; }
    }

    // 容错递归收集「每个节点最粗 LOD 的 fileIndex」唯一集合。
    // 引擎 _extractLeafNodes 各 build 形态不一（扁平数组 / 嵌套 children），这里两种都兜。
    function collectCoarsest(tree, lodLevels, out) {
        if (!tree) return;
        var list = Array.isArray(tree) ? tree : (tree.children || [tree]);
        var maxLod = (typeof lodLevels === 'number' && lodLevels > 0) ? lodLevels - 1 : 0;
        for (var i = 0; i < list.length; i++) {
            var n = list[i];
            if (!n) continue;
            if (n.lods) {
                // 引擎：for i in 0..lodLevels-1 读 lods[i.toString()]，存在 {file,offset,count}
                for (var l = maxLod; l >= 0; l--) {
                    var ld = n.lods[l] !== undefined ? n.lods[l] : n.lods[String(l)];
                    var fi = ld && (typeof ld.file === 'number' ? ld.file
                        : (typeof ld.fileIndex === 'number' ? ld.fileIndex : -1));
                    if (typeof fi === 'number' && fi !== -1) { out[fi] = true; break; }
                }
            }
            if (n.children && n.children.length) collectCoarsest(n.children, lodLevels, out);
        }
    }

    // 有限并发预热（避免一次 430 连接把网络打爆；粗瓦片总计 ~1MB，开销极低）
    function warm(urls) {
        if (!urls.length) return;
        var CONC = 8, idx = 0, active = 0;
        var finished = 0;
        function step() {
            while (active < CONC && idx < urls.length) {
                var u = urls[idx++]; active++;
                // mode 默认(cors/同源) 最稳；cache:'force-cache' 保证即便需校验也写入缓存，
                // 使引擎后续同源请求命中缓存、跳过网络等待。不读 body，纯预热。
                fetch(u, { cache: 'force-cache' })
                    .then(function () { active--; finished++; step(); })
                    .catch(function () { active--; finished++; step(); });   // 单文件失败忽略
            }
        }
        step();
        // 仅排障：异步打印预热规模（不依赖完成）
        if (typeof console !== 'undefined') {
            console.log(TAG + ' 已发起粗瓦片预热（并发≤' + CONC + '）：' + urls.length + ' 个 URL');
        }
    }

    // ② 拉 lod-meta.json（引擎也会 fetch 同一 contentUrl 作 contents，第二次命中缓存，零额外代价）
    try {
        fetch(contentUrl, { cache: 'force-cache' })
            .then(function (r) { return r && r.ok ? r.json() : null; })
            .then(function (data) {
                if (!data || !Array.isArray(data.filenames) || !data.tree) return;  // 结构不符 ⇒ 不预热
                var lodLevels = data.lodLevels;
                var set = {};
                collectCoarsest(data.tree, lodLevels, set);
                var fis = Object.keys(set).map(Number);
                if (!fis.length) return;
                var baseDir = contentUrl.replace(/\/[^/]*$/, '/');   // dir(contentUrl)
                var urls = [];
                for (var k = 0; k < fis.length; k++) {
                    var name = data.filenames[fis[k]];
                    if (typeof name !== 'string' || !name) continue;
                    var u = tileUrl(name, baseDir);
                    if (u) urls.push(u);
                }
                if (urls.length) warm(urls);
            })
            .catch(function () { /* 失败静默降级，引擎原生照旧 */ });
    } catch (e) {
        /* 同步 fetch 抛错（极罕见）⇒ 静默降级 */
    }
})();
