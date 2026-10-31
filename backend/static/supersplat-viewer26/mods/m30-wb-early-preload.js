/**
 * m30-wb-early-preload.js —— LOD 粗瓦片「最早预热」（2026-10-14 建立）
 *
 * ★ 与 m29 的分工：m29 排在 vendor-engine 之后（要等 2.4MB 引擎求值完才能跑）；
 *   本模块只有几 KB、插在 vendor 之前，脚本求值即从 location.search 直接解析 ?content=
 *   并发起 lod-meta + 最粗层瓦片预热 —— 与 vendor 下载/求值**完全并行**，把串行等待压掉。
 *   m29 保留作为兜底（config 路径），发现本模块已对同一 contentUrl 预热过则跳过。
 *
 * 铁律（与 m29 相同）：
 *  - 只发只读 fetch，不碰 octree/queue/材质/渲染任何逻辑；
 *  - ★★ 2026-10-18（C5 双倍下载修复）：**只许对 lod-meta.json 预热 content 本体**。
 *    对单文件 .sog/.ply/.spz，content 就是模型本体本身，"先 fetch 再判是不是 LOD"
 *    会造成同一模型下载两遍（65MB 实例）。守卫必须在 fetch 【之前】按 URL 判定。
 *  - 瓦片 URL 规则与引擎逐字一致：tileURL = join(dir(contentUrl), filenames[fileIndex])
 *    （vendor-engine.js:57898-57902，path.join → new URL(name, dirWithSlash)）；
 *  - 最粗层判定与引擎一致：lodLevels=N，节点自顶向下找「存在的最大 lodIndex」条目；
 *  - 任何异常静默降级（引擎原生加载路径完全不受影响）。
 *
 * ════════════════════════════════════════════════════════════════════════════
 * ★★ 2026-10-17 实验（分支 B：流式 SOG 数据预热）已撤销，结论记录如下 —— 勿重犯
 *
 *   【做了什么】在 vendor 前按 means→scales→quats→sh0→shN 收集 webp 并并发 4 预热。
 *   【实测结果】预热确实 128ms 就发起（与 boot 并行 ✅）；但引擎随后在 1455~1503ms
 *     **把 7 个 webp 全部重新下载一遍**（Playwright response.fromCache() 全 MISS）
 *     ⇒ 25MB 数据下载两遍 = 50MB，零收益反而抢带宽。
 *   【根因】流式资源响应头是 `cache-control: no-cache, must-revalidate`（带 ETag）
 *     ⇒ 预热存的副本被判为「必须回源校验」⇒ 引擎请求无法命中缓存。
 *     （对照：LOD 瓦片是 `immutable 86400`，所以**分支 A 的预热对 LOD 有效**。）
 *   【为什么不许改响应头成 immutable】流式 webp 是同名文件（means_l.webp…），重转换会
 *     原地覆盖 ⇒ immutable 会让用户**永久吃到旧模型**。no-cache 是刻意设计，不是遗漏。
 *   【结论】「前端预热 + HTTP 缓存复用」这条杠杆**只对 immutable 资源有效**（即 LOD 瓦片）；
 *     对 no-cache 的流式资源只会双倍下载。**再想给流式提速，不能走预热缓存这条路。**
 * ════════════════════════════════════════════════════════════════════════════
 *
 * ⚠️ 本文件改动后必须升 index.html 的 ?_cb= 缓存串（插在 vendor 之前，位置见 index.html:742）。
 */
(function () {
    'use strict';
    var TAG = '[wb:early-preload]';
    try {
        var q = new URLSearchParams(location.search);
        var raw = q.get('content');
        if (!raw) return;
        var contentUrl = new URL(raw, location.href).href;
        if (window.__wbEarlyPreloadDone) return;   // 双保险：同页只跑一次

        // ★★ C5 双倍下载修复（2026-10-18）：必须在 **fetch 之前** 按 URL 判，非 LOD 一律不拉。
        //   旧写法是先 fetch 整个 contentUrl，再靠下方 meta.tree / meta.filenames 判
        //   「是不是 LOD 八叉树包」——但那时字节已经下载完了，守卫形同虚设。
        //   对**单文件 .sog / .ply / .spz** 而言，这个 content 就是【模型本体】本身
        //   （实测：纹刺绣云肩 model.sog = 65MB，与探针 C5 的 MISS+MISS 完全对应）：
        //     ① 本模块插在 vendor 之前，先把 65MB 全量拉一遍，然后 r.json() 因 ZIP 是
        //        二进制而抛错 → 落进 catch 打「预热未启用（静默降级）」，白拉一趟；
        //     ② 引擎随后必然再拉同一 URL 作 config.contents（m12 Asset 的 contents）
        //        ⇒ **同一个模型下载两遍**，带宽与耗时直接翻倍。
        //   根因与顶部「2026-10-17 撤销分支 B」同源：对 no-cache / 二进制资源做「前端
        //   预热 + 指望 HTTP 缓存复用」必然双倍下载。本模块唯一真正有价值的场景是
        //   **lod-meta.json**：体积小、immutable 86400 可被后续请求复用，且必须靠它的
        //   tree/filenames 才能算出最粗层瓦片 URL。故只放行它，其余一律 return。
        //   （注意：m29 从一开始就写了同口径守卫 `/lod-meta.json/ || return`，
        //    本模块当初漏加 —— 属于「能力已备、接线未接」型缺陷。）
        if (!/lod-meta\.json$/i.test(new URL(contentUrl).pathname)) {
            console.log(TAG, '非 lod-meta.json 内容，本模块不预热（避免与引擎 contents 重复下载模型主体）: ' + raw);
            return;
        }
        window.__wbEarlyPreloadDone = contentUrl;

        var t0 = (performance && performance.now && performance.now()) || 0;

        fetch(contentUrl, { cache: 'force-cache' }).then(function (r) {
            if (!r.ok) throw new Error('meta http ' + r.status);
            return r.json();
        }).then(function (meta) {
            var ll = meta && meta.lodLevels;
            // 分支 A：LOD 八叉树包（lod-meta.json）。流式 SOG 无 lodLevels ⇒ 直接 return
            // （见顶部 2026-10-17 撤销记录：对 no-cache 的流式资源预热 = 双倍下载）。
            if (!(ll > 0) || !meta.tree || !Array.isArray(meta.filenames)) return;

            // 收集「最粗层」唯一 fileIndex（复刻引擎最粗层判定）
            var set = {};
            (function walk(tree) {
                if (!tree) return;
                var list = Array.isArray(tree) ? tree : (tree.children || [tree]);
                for (var i = 0; i < list.length; i++) {
                    var n = list[i];
                    if (!n) continue;
                    if (n.lods) {
                        for (var l = ll - 1; l >= 0; l--) {
                            var ld = n.lods[l] !== undefined ? n.lods[l] : n.lods[String(l)];
                            var fi = ld && (typeof ld.file === 'number' ? ld.file
                                : (typeof ld.fileIndex === 'number' ? ld.fileIndex : -1));
                            if (typeof fi === 'number' && fi !== -1) { set[fi] = true; break; }
                        }
                    }
                    if (n.children && n.children.length) walk(n.children);
                }
            })(meta.tree);

            var baseDir = contentUrl.replace(/\/[^/]*$/, '/');
            var urls = [];
            for (var k in set) {
                var name = meta.filenames[Number(k)];
                if (!name) continue;
                try { urls.push(new URL(name, baseDir).href); } catch (e) { /* 跳过 */ }
            }
            if (!urls.length) return;

            var LIMIT = 8, idx = 0, done = 0;
            function next() {
                if (idx >= urls.length) return;
                var u = urls[idx++];
                fetch(u, { cache: 'force-cache' }).then(function () { done++; })
                    .catch(function () { /* 预热失败无所谓 */ })
                    .then(function () { next(); });
            }
            for (var j = 0; j < Math.min(LIMIT, urls.length); j++) next();

            var dt = Math.round(((performance && performance.now && performance.now()) || 0) - t0);
            console.log(TAG, '✅ vendor 前最早预热已发起: content=' + raw +
                ' 粗瓦片=' + urls.length + '（解析耗时 ' + dt + 'ms，与引擎 boot 并行）');
        }).catch(function (e) {
            console.log(TAG, '预热未启用（静默降级）: ' + (e && e.message));
        });
    } catch (e) { /* 静默 */ }
})();
