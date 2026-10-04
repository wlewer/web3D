/**
 * m14-wb-order.js —— 「让 splatId 成为显形序」的数据侧实现
 *
 * ★ 原理（见 四层渐进渲染管线总设计方案-v1.0.md §9.3）：
 *   只要模型字节按「显形序」重排，解析后 splatId（数据纹理行号）就**恰好等于显形槽位**，
 *   于是 shader 里一句 `splatId >= uRevealK` 就是显形门控 —— 与 CPU 排序、与相机无关。
 *
 * ★ 为什么在「字节层」做（踩过的坑，写在这里避免后人重蹈）：
 *   最初想在 parser 回调里重排 GSplatData，实测**行不通**：
 *     - `SplatParser.load` 的回调契约是 `callback(err, resource)`，不是 `callback(asset)`
 │        → 传错参数会让整个模型加载静默失败（实测：wrapped 后 count 从 80088 变 0）；
 *     - 更要命的是 `new GSplatResource(...)`（vendor-engine.js:69572）在**回调之前**就把
 *       数据打进纹理了 ⇒ 回调里再改数据已来不及。
 *   ⇒ 唯一干净时机是 **parser fetch 到 bytes 之后、GSplatData 构造之前** ⇒  hook `fetch`。
 *
 * ★★ 只处理「32B/点」的定长格式，且必须**白名单 + magic 双重校验**（QA-P0-1）：
 *   早期只排除 PLY 的 magic "ply\n"，导致 **SOG(ZIP, magic "PK\x03\x04") 会被当成 32B 定长
 *   记录重排 ⇒ 模型数据被静默打乱**（scale 读到乱码 ⇒ 桶号错乱 ⇒ 显形段错位）。
 *   现在：扩展名白名单（.splat/.spz/.ksplat）+ magic 排除（ply / PK）。
 *
 * ★ 体积上限（QA-P1-3）：dst 需 count×32 字节。800 万点 = 256MB，加上中间数组峰值 ~350MB
 *   在移动端会直接 OOM。超出 MAX_REORDER_POINTS 一律降级（放行原始字节，画面正常无渐进）。
 */
(function () {
    'use strict';

    var TAG = '[wb:order]';
    if (!window.__wbOrderProbe) window.__wbOrderProbe = true; // re-apply 探针

    var core = window.__wbCore;
    if (!core) {
        console.error(TAG + ' ❌ 未找到 __wbCore，数据重排不启用（画面正常，但无显形序渐进）');
        window.__wbOrder = { installed: false, reason: 'missing-core' };
        return;
    }
    // ★★ 注入「当前模型 URL」：原设计由调用方显式注入 window.__wbRevealModelURL，否则 isModelUrl
    //   永远不成立 ⇒ reorderBytes 静默跳过 ⇒ 引擎四层退化成原始逐点序/前到后揭示（碎片化、残缺）。
    //   这里在引擎内自取 URL query 的 content 参数（与 ShowcasePage 的 ?content= 同源），使 isModelUrl
    //   能匹配 fetch ⇒ demo 的「显形序重排」技术真正在原生引擎生效（2026-09-30 修复）。
    //   若外部已注入则尊重之，不覆盖。
    if (!window.__wbRevealModelURL) {
        try {
            var _q = new URLSearchParams(location.search);
            var _m = _q.get('content') || _q.get('scene') || _q.get('model') || _q.get('url') || _q.get('src') || '';
            if (_m) window.__wbRevealModelURL = _m;
        } catch (e) { /* 无 query：不注入，退化回原始序（画面正常但无渐进） */ }
    }
    // ★★ 总开关未开（core.enabled=false）：**连 fetch 都不要 hook**，
    //    否则会在桌面端加载模型时白白多一次 arrayBuffer 拷贝 + 可能的重排开销。
    if (!core.enabled) {
        console.log(TAG + ' ⏸ 未启用（core 总开关关闭），不拦截 fetch');
        window.__wbOrder = { installed: false, reason: 'disabled', ready: function () { return false; } };
        return;
    }

    var REC = 32;                 // .splat 定长记录
    var MAX_REORDER_POINTS = 4e6; // ★ 超过此点数直接降级（内存安全）
    // ★★★★★ 2026-10-01 P0 修复：白名单收窄到**只有 `.splat`**。
    //   【原缺陷】OK_EXT 曾含 `spz|ksplat`，注释写「定长 32B 白名单」——这是错的：
    //     · `.spz` = Niantic **gzip 压缩**的独立量化格式（magic 解压后为 "NGSP"；原始文件头
    //       是 gzip `1f 8b`）。见 m12-entry.js:202-208 的原话「SPZ…是**独立量化格式**，
    //       **不是 gzip(splat)**！」，解码链路是 解压→NGSP 解析→**另生成 32B splat blob**。
    //     · `.ksplat` 是 JSON 头 + 分段打包，同样不是 32B 定长。
    //   ⇒ 对 .spz 原文件按 32B 切块置换 = **把 deflate 比特流打散**（gzip 是比特流，不是块流）。
    //   【为什么可能一直没炸 / 却偶尔炸】reorderBytes 的唯一拦截是 `count = len/32 必须为整数`
    //     ⇒ 只有**文件长度恰好是 32 的倍数**时才会真的执行置换（约 1/32 概率）。
    //     实测 butterfly.spz = 4025604 B，4025604 % 32 = 4 ⇒ 侥幸 return null。
    //     一旦命中（cat.spz 类模型），gzip 被静默损坏 ⇒ 解压失败/部分解压出乱码 ⇒
    //     微尘期出现块状/棋盘马赛克或直接黑屏，且**没有任何告警**（本文件历史同型坑）。
    //   ⇒ 正确口径：只有 `.splat` 才是真 32B 定长；`.spz` 走「哈希均匀闸门」即可
    //     （见 m14-wb-reveal 的 uWbHash 分支），观感同样均匀，且零损坏风险。
    var OK_EXT = /\.(splat)(\?|#|$)/i;              // ★ 仅 .splat 是真定长 32B
    var BAD_MAGIC = /^(ply|PK)/;                    // ★ PLY / ZIP 必须排除
    /** 容器魔数（gzip / zlib / NGSP）——这些是**压缩或自带头部**的格式，绝不可按 32B 切 */
    function isCompressedContainer(src) {
        if (!src || src.length < 4) return false;
        var b0 = src[0], b1 = src[1];
        if (b0 === 0x1f && b1 === 0x8b) return true;                       // gzip
        if (b0 === 0x78 && (b1 === 0x01 || b1 === 0x5e || b1 === 0x9c || b1 === 0xda)) return true; // zlib
        // "NGSP"（小端 4e 47 53 50）——若上游已解压出 SPZ 本体，同样不是 32B splat
        if (b0 === 0x4e && b1 === 0x47 && src[2] === 0x53 && src[3] === 0x50) return true;
        return false;
    }

    var stats = { installed: true, hooked: false, reordered: 0, skipped: 0, bytes: 0, lastCount: 0 };

    /**
     * 按「槽 → 点」置换重排 32B 记录（另存新数组，不修改入参）。
     * ★ 用 DataView 而不是 `new Float32Array(buf, off, 1)`：后者要求 off 是 4 的
     *   倍数，否则抛 RangeError；且传入的 buffer 可能 byteOffset>0/byteLength>length。
     *   DataView 对任意对齐都安全（QA-P0-3）。
     * @returns {Uint8Array|null} 重排后的新数组；拒绝处理时返回 null（调用方放行原始字节）
     */
    function reorderBytes(src) {
        var count = src.length / REC;
        if (!Number.isInteger(count) || count < 2) return null;
        if (src.length < 64) return null;
        if (count > MAX_REORDER_POINTS) {
            console.warn(TAG + ' ⚠️ count=' + count + ' 超过上限 ' + MAX_REORDER_POINTS +
                '，跳过重排（内存保护，画面正常但无显形序）');
            return null;
        }

        // ① magic 双重校验（QA-P0-1）：PLY 非定长；ZIP/SOG 是打包格式，按 32B 切会打乱数据
        var head = String.fromCharCode(src[0], src[1], src[2], src[3]);
        if (BAD_MAGIC.test(head)) return null;
        // ★★ 2026-10-01 P0：压缩容器必须显式拒绝并**留痕**（旧代码在此静默放过 gzip ⇒ 静默损坏）。
        if (isCompressedContainer(src)) {
            console.warn(TAG + ' ⛔ 拒绝重排：疑似压缩容器（gzip/zlib/NGSP），按 32B 切块会破坏比特流。'
                + ' head=0x' + src[0].toString(16) + ' 0x' + src[1].toString(16)
                + ' ⇒ 该模型改用「哈希均匀闸门」显形（观感同样均匀，无损坏风险）。');
            stats.skipped += 1;
            return null;
        }
        // 扩展名白名单要**重排前**就判（调用处只有 url）。这里只做二次兜底。
        if (src.length < REC * 2) return null;

        var i, o;
        var dv = new DataView(src.buffer, src.byteOffset, src.length);
        // ② .splat 布局：pos 0..11(float×3) / scale 12..23(float×3, **线性值**，引擎取 log) /
        //    rgba 24..27 / rot 28..31
        var logVols = new Float32Array(count);
        for (i = 0; i < count; i += 1) {
            o = i * REC;
            if (o + REC > src.length) return null;                 // 长度被截断 ⇒ 拒绝
            var sx = Math.max(1e-20, dv.getFloat32(o + 12, true));
            var sy = Math.max(1e-20, dv.getFloat32(o + 16, true));
            var sz = Math.max(1e-20, dv.getFloat32(o + 20, true));
            logVols[i] = Math.log(sx * sy * sz);
        }
        // ★★ 输入序必须是 Morton 空间序（QA-P1-1 / 见 core.mortonOrder 的注释）：
        //    orderSlotsBySize 的「桶内 Morton 均匀」前提，靠的就是输入是Morton序。
        //    早期这里传的是 identityOrder（文件序），实测 wall.splat 显形偏移 111.98 ≫ 15。
        var positions = new Float32Array(count * 3);
        for (i = 0; i < count; i += 1) {
            o = i * REC;
            positions[3 * i] = dv.getFloat32(o, true);
            positions[3 * i + 1] = dv.getFloat32(o + 4, true);
            positions[3 * i + 2] = dv.getFloat32(o + 8, true);
        }
        var bkt = core.buildSizeBuckets(logVols);
        // ★ 2026-09-28 换用 orderSlotsStriped（桶间轮转）：
        //   orderSlotsBySize 是「桶间分段」，实测 wall.splat（只有 4 个尺寸桶，且中位桶 32
        //   点数为 0）时前缀 25% 只覆盖 4/16 空间簇 —— 尺寸维度量化不足 ⇒ 显形退化成
        //   "一块一块亮"。orderSlotsStriped 把桌面 reveal 阶段的 stripedIndex 轮转折进布局，
        //   实测覆盖 16/16/16，且双射成立。orderSlotsBySize 仍保留（桌面口径，勿删）。
        var order = core.orderSlotsStriped(core.mortonOrder(positions, count), bkt);   // 槽 k 放哪个点

        var dst = new Uint8Array(src.length);
        for (i = 0; i < count; i += 1) {
            o = order[i] * REC;
            dst.set(src.subarray(o, o + REC), i * REC);
        }
        // ③ writeSlot（点→槽）只在开发校验时用；上线关掉，否则白占 count×4 字节（QA-P1-4）
        if (window.__wbOrderAudit) {
            core.assertWriteSlotInvariants(core.invertWriteSlot(order, count), bkt, 'wb-order');
        }
        stats.reordered += 1;
        stats.lastCount = count;
        console.log(TAG + ' ✅ 字节重排完成 count=' + count + '（splatId 现在 = 显形序）');
        return dst;
    }

    /**
     * 判断这次 fetch 是否就是当前要加载的模型。
     * ★ 无「当前模型 URL」时不猜 —— 直接放行（宁可没有渐进，也不能猜错格式）：
     *   早期依赖 `location.search` 的 content 参数，页面未带该参数 ⇒ 永远不成立
     *   ⇒ 功能静默失效且没有任何告警。现在由调用方显式注入 `window.__wbRevealModelURL`。
     */
    function isModelUrl(u) {
        if (!u) return false;
        var want = window.__wbRevealModelURL || '';
        if (!want) return false;
        try {
            // 按 origin + pathname 比对（忽略 query 差异，鲁棒于缓存参数/代理改写）
            var a = new URL(u, location.href), b = new URL(want, location.href);
            return a.origin === b.origin && a.pathname === b.pathname;
        } catch (e) { return false; }
    }

    /** 定长 32B 格式白名单（在重排前就拦，避免把 SOG/ZIP 误当记录切） */
    function isReorderable(url) {
        return OK_EXT.test(String(url || ''));
    }

    /**
     * ★★ _DEBUG A/B 开关：`?wb=noorder=1`（或 `window.__wbM14NoOrder=true`）⇒ **只拦 fetch，但不重排**。
     *   用途：证明「闸门到底是不是落在数据行号（splatId）上」。
     *     ① 开着重排  → 数据行 = 显形槽位
     *     ② 关着重排  → 数据行 = 文件序
     *   若 ①② 在低水位（如 progress=0.25）给出**同一幅画面**，说明闸门与数据行无关
     *      ⇒ 「splatId 即显形槽位」被证伪，显形落回 CPU 排序（front-to-back）；
     *   若**不同**，说明闸门确实在数据行号上，则问题只是「order 序列本身空间不均匀」。
     *   ⚠ 移出生产前必须删掉这个分支（它会让 m14 在最易被质疑的场景下自证）。
     */
    var noOrder = /[?&]wb=noorder=1\b/.test(location.search) || window.__wbM14NoOrder === true;

    function hookFetch() {
        if (noOrder) {
            console.log(TAG + ' 🔬 A/B 模式：只拦 fetch 但不重排（wb=noorder=1）');
            window.__wbOrder = {
                installed: true, noOrder: true,
                // ★ 字段口径与 m14-wb-reveal.state() 对齐（2026-09-28）：判定脚本只认
                //   installed / dataReady / count 三个字段，两侧必须同名，否则验收会静默取到 undefined。
                state: function () {
                    return {
                        installed: true, noOrder: true, reordered: 0,
                        dataReady: false, count: 0
                    };
                },
                ready: function () { return false; }
            };
            return null;
        }
        if (!window.fetch || window.fetch.__wbHooked) return 'fetch 已拦截过';
        window.fetch = (function (orig) {
            return function (input, init) {
                var url = typeof input === 'string' ? input : (input && input.url ? input.url : null);
                if (!isModelUrl(url) || !isReorderable(url)) return orig(input, init);
                return orig(input, init).then(function (res) {
                    if (!res || !res.ok) return res;
                    // ★ 透传原始 headers（Content-Type / Content-Length）。
                    //   只给 {status:200} 的裸 Response 会让下游的 content-length 校验/流式
                    //   reader 拿到 0 或不一致的长度（QA-P1-5）。
                    var headers = {};
                    try { res.headers.forEach(function (v, k) { headers[k] = v; }); } catch (e) { /* ignore */ }
                    return res.arrayBuffer().then(function (buf) {
                        try {
                            var src = new Uint8Array(buf);
                            var out = reorderBytes(src);
                            if (out) {
                                stats.bytes = out.length;
                                return new Response(out, { status: 200, statusText: 'OK', headers: headers });
                            }
                            stats.skipped += 1;
                            console.log(TAG + ' ⚠️ 该模型非 32B 定长格式，跳过重排（不启用显形序）');
                        } catch (e) {
                            console.warn(TAG + ' ⚠️ 重排异常，放行原始字节: ' + e.message);
                        }
                        return new Response(src, { status: 200, statusText: 'OK', headers: headers });
                    });
                });
            };
        })(window.fetch);
        window.fetch.__wbHooked = true;
        stats.hooked = true;
        return null;
    }

    var err = hookFetch();
    if (err) { console.warn(TAG + ' ⚠️ fetch 拦截失败: ' + err); stats.installed = false; }
    else console.log(TAG + ' ✅ 已激活（模型字节级显形序重排）');

    window.__wbOrder = {
        installed: stats.installed,
        noOrder: noOrder,
        /**
         * ★ 字段口径与 m14-wb-reveal.state() 对齐（2026-09-28）：
         *   `dataReady` 与 reveal 侧取自同一谓词；`count` 是 `lastCount` 的规范名。
         *   判定脚本请统一读 `installed / dataReady / count`，勿再混用 lastCount。
         */
        state: function () {
            return {
                installed: stats.installed, noOrder: noOrder, hooked: stats.hooked,
                reordered: stats.reordered, skipped: stats.skipped, bytes: stats.bytes,
                count: stats.lastCount, lastCount: stats.lastCount,
                dataReady: !noOrder && stats.installed && stats.reordered > 0
            };
        },
        /** 暴露给 m14-wb-reveal 判断是否可启用显形闸门 */
        ready: function () { return !noOrder && stats.installed && stats.reordered > 0; }
    };
})();
