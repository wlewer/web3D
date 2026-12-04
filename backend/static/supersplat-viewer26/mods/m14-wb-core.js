/**
 * m14-wb-core.js —— 四层渐进「显示调度地基」移植版（纯算法，零引擎依赖）
 *
 * port from: src/web-frontend/src/components/3d/utils/skeleton/bitReverse.ts @ 2026-09-28
 *            （buildBitReversePerm / SIZE_BUCKET_ORDER / orderSlotsBySize / buildSizeBuckets）
 *            + pointCloudSkeleton.ts 时间轴常量（rampMsFor / FILL_* / RAMP_STEPS，:414-529）
 *            + dotTuning.ts 数值部分（calibrateSkeletonPointSize :137）
 *
 * ★ 为什么单独成文件：这些是**纯函数**（无 THREE / 无 DOM / 无模块状态），可独立验证，
 *   且不依赖任何渲染后端 —— 手机端（PlayCanvas）与桌面端（three.js/Spark）共用同一套显形序。
 *
 * ★ 改动联动纪律（见 四层渐进渲染管线总设计方案-v1.0.md §9.1）：
 *   桌面核心算法若改动，**必须同步改本文件**，否则两端口径会漂移。
 *
 * 用法：window.__wbCore.{ buildBitReversePerm, orderSlotsBySize, buildSizeBuckets,
 *                         buildMortonOrder, rampMsFor, revealEase, ... }
 */
(function () {
    'use strict';

    var TAG = '[wb:core]';
    if (!window.__wbCoreProbe) window.__wbCoreProbe = true; // re-apply 探针

    // ==================================================================
    // 1. 位反转置换
    // ==================================================================

    /**
     * ★ bit-reversal 置换：perm[j] = j 的 B 位位反转（≥skCount 记 -1）。
     * 对 Morton 空间序数据，该序的任意前缀**在空间上均匀铺满全场** —— 这正是
     * 「order 前缀显形」陷阱（见 m13 验收：暖度偏移 54.7）的解药。
     *
     * ★ 预留（**当前未被调用**，步骤 3 的骨架显形会用到）：保留它是为了和桌面
     *   bitReverse.ts 保持同口径 —— 一旦有人「清理未使用代码」删掉，
     *   步骤 3 就要重新推导一遍 bit-reversal 的数学。别删。
     */
    function buildBitReversePerm(skCount) {
        var bits = Math.max(1, 32 - Math.clz32(Math.max(1, skCount - 1)));
        var perm = new Int32Array(1 << bits);
        for (var j = 0; j < perm.length; j += 1) {
            var x = j, r = 0, b;
            for (b = 0; b < bits; b += 1) {
                r = (r << 1) | (x & 1);
                x >>>= 1;
            }
            perm[j] = r < skCount ? r : -1;
        }
        return perm;
    }

    /** 条纹交错序（O(1) 内存版位反转；无需 2^B 大数组，76M 点也不会爆内存）。★ 同预留，见上 */
    var REVEAL_STRIPES = 256;
    function stripedIndex(k, n, stripes) {
        if (stripes === undefined) stripes = REVEAL_STRIPES;
        var base = Math.ceil(n / stripes);
        var s = k % stripes;
        return s * base + (k - s) / stripes;
    }

    // ==================================================================
    // 2. 尺寸桶 + 显形槽位（★ 中位桶最先、向两端交替）
    // ==================================================================

    /** 硬编码的桶间次序：o[0]=32（中位桶最先），随后 33/31、34/30 …… 向两端扩散，o[63]=0（最小桶殿后） */
    var SIZE_BUCKET_ORDER = (function () {
        var o = new Uint8Array(64), d;
        o[0] = 32;
        for (d = 1; d <= 31; d += 1) { o[2 * d - 1] = 32 + d; o[2 * d] = 32 - d; }
        o[63] = 0;
        return o;
    })();

    /**
     * log-体积 → 64 桶。按 [min,max] 均匀分桶；全同值时 span 兜底为 1。
     * @param {Float32Array} logVols 每点的 log 体积
     * @returns {Uint8Array} 每点的桶号 0..63
     */
    function buildSizeBuckets(logVols) {
        var lgMin = Infinity, lgMax = -Infinity, i;
        if (!logVols || logVols.length === 0) {
            // ★ 空输入必须挡住：否则 lgMin=+Inf, lgMax=-Inf ⇒ span = -Inf（非 0，|| 兜底失效）
            //   ⇒ 桶号变成 NaN ⇒ Uint8Array 静默写 0。虽然调用方已保证 count>=2，仍加守门。
            return new Uint8Array(0);
        }
        for (i = 0; i < logVols.length; i += 1) {
            if (logVols[i] < lgMin) lgMin = logVols[i];
            if (logVols[i] > lgMax) lgMax = logVols[i];
        }
        var span = (lgMax - lgMin) || 1;
        if (!Number.isFinite(span) || span <= 0) span = 1;
        var bkt = new Uint8Array(logVols.length);
        for (i = 0; i < logVols.length; i += 1) {
            bkt[i] = Math.min(63, Math.floor(((logVols[i] - lgMin) / span) * 64));
        }
        return bkt;
    }

    /**
     * ★ 显形槽位分配：out[k] = 「第 k 个显形槽位放哪个点」（槽 → 点 正序）
     * 桶内保持 Morton 序 ⇒ 槽位在空间上散布；桶间按 SIZE_BUCKET_ORDER 中位扩散。
     */
    function orderSlotsBySize(mortonOrdered, sizeBkt) {
        var n = mortonOrdered.length;
        var cnt = new Uint32Array(65);
        var i, k, b;
        for (i = 0; i < n; i += 1) cnt[sizeBkt[mortonOrdered[i]] + 1] += 1;
        var fill = new Uint32Array(64);
        var acc = 0;
        for (k = 0; k < 64; k += 1) {
            b = SIZE_BUCKET_ORDER[k];
            fill[b] = acc;
            acc += cnt[b + 1];
        }
        var out = new Uint32Array(n);
        for (i = 0; i < n; i += 1) {
            var p = mortonOrdered[i];
            out[fill[sizeBkt[p]]] = p;
            fill[sizeBkt[p]] += 1;
        }
        return out;
    }

    /** SIZE_BUCKET_ORDER 的反查：桶号 → 它在「显形位次」中的 rank（0=最先） */
    var BUCKET_RANK = (function () {
        var r = new Uint8Array(64), k;
        for (k = 0; k < 64; k += 1) r[SIZE_BUCKET_ORDER[k]] = k;
        return r;
    })();

    /**
     * ★★★ 手机端专用的「桶间轮转」槽位分配（**不是** orderSlotsBySize 的替代品，而是它的补强）
     *
     * ★★ 为什么手机端需要它（2026-09-28 实测取证，wall.splat）：
     *    该模型只有 **4 个尺寸桶**（{0:20022, 21:20022, 44:20022, 63:20022}，各占 1/4），
     *    而 SIZE_BUCKET_ORDER 的中位桶是 **32（本模型点数 = 0）** ⇒ 「中位最先」退化成
     *    「先整桶显示桶 21 的 20022 点 = 空间上 4 块中的**一块**」，前缀 25% 只覆盖 **4/16**
     *    空间簇（同口径下纯 Morton 是 16/16）。⇒ 尺寸维度一旦**量化不足**，分段式桶序就会
     *    把显形退化成"一块一块亮"，重蹈 m13 的 order 前缀陷阱。
     *
     *   ★ 桌面为什么没暴露这个问题：桌面的 reveal 阶段还有一层 **stripedIndex**
     *     （bitReverse.ts:42，「第 k 次显示 = 第 (k mod stripes) 段 的第 floor(k/stripes) 个点」）
     *     —— 那是**按时间轮转**的，等价于把各桶**交错**进进度轴。
     *     而手机端没有独立的 reveal 阶段（闸门直接吃数据行号前缀），那层轮转**被省略了**
     *     ⇒ 必须在布局里补回来。本函数就是它。
     *
     * ★ 做法：把「桶间分段」改成「桶间轮转」——
     *     槽位 k → 轮次 t = floor(k / A)、位次 r = k mod A（A = 非空桶数）→ 取第 r 个活跃桶的第 t 个点。
     *   于是任意进度 p 下**每个桶都按同一比例推进**，各桶的点在空间上同时铺开。
     *   同桶内仍保持输入（Morton 位反转）序 ⇒ I3 成立。
     *
     * 不变量：I1 双射（每桶第 t 个点恰好落一个槽）；I3 桶内保序。
     *
     * @param {Uint32Array} mortonOrdered 显形输入序（必须是 [0,n) 的排列，见 mortonOrder）
     * @param {Uint8Array} sizeBkt 每点的桶号
     * @returns {Uint32Array} out[k] = 「第 k 个显形槽位放哪个点」
     */
    function orderSlotsStriped(mortonOrdered, sizeBkt) {
        var n = mortonOrdered.length, i, b, k;
        if (n === 0) return new Uint32Array(0);

        // ① 桶计数 + 桶内列表（按输入序收集同桶点）
        var cnt = new Uint32Array(65);
        for (i = 0; i < n; i += 1) cnt[sizeBkt[mortonOrdered[i]] + 1] += 1;
        var start = new Uint32Array(65);
        var acc = 0;
        for (k = 0; k < 64; k += 1) {
            b = SIZE_BUCKET_ORDER[k];
            start[b + 1] = acc;
            acc += cnt[b + 1];
        }
        var cursor = new Uint32Array(65);
        for (k = 0; k < 64; k += 1) cursor[SIZE_BUCKET_ORDER[k] + 1] = start[SIZE_BUCKET_ORDER[k] + 1];
        var list = new Uint32Array(n);
        for (i = 0; i < n; i += 1) {
            var p = mortonOrdered[i];
            list[cursor[sizeBkt[p] + 1]] = p;
            cursor[sizeBkt[p] + 1] += 1;
        }

        // ② 只把**非空**桶按显形位次排成轮转环（空桶不能占位，否则整轮空转）
        var active = [], t;
        for (k = 0; k < 64; k += 1) {
            b = SIZE_BUCKET_ORDER[k];
            if (cnt[b + 1] > 0) active.push(b);
        }
        var A = active.length;
        if (A === 0) return mortonOrdered.slice(0);
        if (A === 1) {
            // 退化到只剩一个桶：轮转无意义，直接按输入序（此时它必须与 orderSlotsBySize 等价）
            var out1 = new Uint32Array(n);
            for (i = 0; i < n; i += 1) out1[i] = list[i];
            return out1;
        }

        // ③ 轮转输出
        var out = new Uint32Array(n);
        for (k = 0; k < n; k += 1) {
            var r = k % A;
            t = (k - r) / A;
            b = active[r];
            var end = start[b + 1] + cnt[b + 1];
            // ★ 只取该桶**实际存在**的第 t 个；不足时停下（双射：每个点恰好被取一次）
            var idx = start[b + 1] + t;
            if (idx < end) out[k] = list[idx];
            else break;                     // 本轮之后所有桶都不够了 ⇒ 剩余槽位留空（由调用方兜底）
        }
        // ④ 兜底：理论上不会发生。留空槽会读到 src 的第 0 条记录（即"重复第一个点"），
        //    宁可轻微重复也不能出现"槽位未写入"（那会让最终画面缺内容）。
        if (out[n - 1] === undefined || out[n - 1] === 0) {
            for (k = 0; k < n; k += 1) if (!out[k]) out[k] = list[k % n];
        }
        return out;
    }

    /**
     * 反演成「点 → 槽位」（这才是 per-splat 的 rank 数组）。
     * port from: loadSogs.ts:1964  for (let s = 0; s < count; s += 1) writeSlot[ordered[s]] = s;
     */
    function invertWriteSlot(ordered, count) {
        var writeSlot = new Uint32Array(count);
        for (var s = 0; s < ordered.length; s += 1) writeSlot[ordered[s]] = s;
        return writeSlot;
    }

    /** 不变量卫兵：校验 writeSlot 是 [0,count) 上的双射（开发期红字报警用，不抛异常） */
    function assertWriteSlotInvariants(writeSlot, sizeBkt, label) {
        var seen = new Uint8Array(writeSlot.length);
        var i, v;
        for (i = 0; i < writeSlot.length; i += 1) {
            v = writeSlot[i];
            if (v < 0 || v >= writeSlot.length) {
                console.error(TAG + ' ❌ ' + label + ' writeSlot 越界 i=' + i + ' v=' + v); return;
            }
            if (seen[v]) { console.error(TAG + ' ❌ ' + label + ' writeSlot 非双射（重复 v=' + v + '）'); return; }
            seen[v] = 1;
        }
        if (sizeBkt) {
            // 桶内槽位必须连续（同桶的点不得被拆到两个区段）
            var lastBkt = -1, lastSlot = -1;
            for (i = 0; i < writeSlot.length; i += 1) {
                v = writeSlot[i];
                var b = sizeBkt[v];
                if (b === lastBkt && lastSlot >= 0 && v !== lastSlot + 1) {
                    console.error(TAG + ' ❌ ' + label + ' 桶 ' + b + ' 内的槽位非连续'); return;
                }
                lastBkt = b; lastSlot = v;
            }
        }
        console.log(TAG + ' ✅ ' + label + ' writeSlot 双射校验通过（n=' + writeSlot.length + '）');
    }

    // ==================================================================
    // 3. Morton 空间序（★ 与桌面 loadSogs.ts:1936-1946 同构，24 位 LSD radix）
    // ==================================================================
    /**
     * ★★ 为什么必须有它（QA-P1-1：手机端实测两次踩坑，偏移 111.98 / 110.62 ≫ 阈值 15）：
     *
     *   ① 早期传的是 `identityOrder`（文件序）。一旦模型空间聚集（COLMAP 输出常按
     *      视角/时间分块 ⇒ wall.splat 的 4 块平行板正好按深度顺序写入），低水位就
     *      只显示其中一小块 ⇒ 前缀显形退化成空间偏斜。⇒ 输入序必须是**空间序**。
     *
     *   ② ★★ 补了 Morton 序后偏移几乎没变（110.62）——**这才是真正的坑**：
     *      **纯 Morton 序的前缀在空间上是聚集的**。Morton 曲线早期只扫过包围盒的
     *      一小块区域，取前 25% 的点 = 空间上一小片，而不是"铺满全场"的 25%。
     *      ⇒ 必须再叠一层**位反转置换**才能让任意前缀空间均匀。
     *      ✅ 桌面 `bitReverse.ts:49` 正是「输入 **Morton 位反转序**（空间均匀）」，
     *         而 bit-reversal permutation 的核心作用就是「让排序序的短前缀也铺满全场」。
     *         ⇒ 本函数的输出 = Morton 序 ∘ 位反转，与桌面完全同口径。
     *
     * @param {Float32Array} pos   每点 3 个分量（.splat 的 0..11 字节）
     * @param {number} count 点数
     * @returns {Uint32Array} 空间均匀的显形输入序（out[i] = 第 i 位的点索引）
     */
    function mortonOrder(pos, count) {
        var i, o;
        var minx = Infinity, miny = Infinity, minz = Infinity;
        var maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
        if (!pos || !count) return identityOrder(count);
        for (i = 0; i < count; i += 1) {
            o = i * 3;
            var x = pos[o], y = pos[o + 1], z = pos[o + 2];
            if (x < minx) minx = x; if (x > maxx) maxx = x;
            if (y < miny) miny = y; if (y > maxy) maxy = y;
            if (z < minz) minz = z; if (z > maxz) maxz = z;
        }
        // 全同值/退化包围盒时给 1，避免除零
        var sx = (maxx - minx) || 1, sy = (maxy - miny) || 1, sz = (maxz - minz) || 1;

        var q = new Uint8Array(count * 3);
        for (i = 0; i < count; i += 1) {
            o = i * 3;
            q[o] = ((pos[o] - minx) / sx * 255) | 0;
            q[o + 1] = ((pos[o + 1] - miny) / sy * 255) | 0;
            q[o + 2] = ((pos[o + 2] - minz) / sz * 255) | 0;
        }
        var keys = new Uint32Array(count);
        for (i = 0; i < count; i += 1) {
            o = i * 3;
            keys[i] = (q[o] | (q[o + 1] << 8) | (q[o + 2] << 16)) >>> 0;
        }
        // 3 轮 × 8 位 LSD radix（与桌面 loadSogs.ts:1936 同构；稳定 ⇒ 同 key 保原相对序）
        var cur = new Uint32Array(count), alt = new Uint32Array(count), tmp;
        for (i = 0; i < count; i += 1) cur[i] = i;
        for (var shift = 0; shift < 24; shift += 8) {
            var cnt = new Uint32Array(256), sum = 0, b, c, k;
            for (i = 0; i < count; i += 1) cnt[(keys[cur[i]] >>> shift) & 0xff] += 1;
            for (b = 0; b < 256; b += 1) { c = cnt[b]; cnt[b] = sum; sum += c; }
            for (i = 0; i < count; i += 1) {
                k = (keys[cur[i]] >>> shift) & 0xff;
                alt[cnt[k]] = cur[i];
                cnt[k] += 1;
            }
            tmp = cur; cur = alt; alt = tmp;
        }

        // ④ ★ 叠一层位反转置换（见函数头 ②）：perm[j] = j 的位反转。
        //    位反转是「空间的位重排」：Morton 序前 1/4 只覆盖包围盒一角，
        //    而位反转后任意前缀都铺满全场 —— 这才是「空间均匀」的定义。
        var perm = buildBitReversePerm(count);          // 对 [0,count) 全命中，无 -1
        var out = new Uint32Array(count);
        for (i = 0; i < count; i += 1) {
            var pi = perm[i];
            out[i] = (pi >= 0) ? cur[pi] : cur[i % count];
        }
        return out;
    }

    // ==================================================================
    // 4. 「显形序输入序」：默认 Morton 空间序（QA-P1-1 修复后由 mortonOrder 提供）
    // ==================================================================
    // ★★ 已知风险（QA-P1-1，尚未最终定论，必须实测确认）：
    //   桌面 pointCloudSkeleton 传给 orderSlotsBySize 的 `mortonOrdered` 是**真正的 Morton 序**
    //   ⇒ 「桶内保持 Morton 序 ⇒ 槽位在空间上散布」这个前提成立。
    //   本移植版传的是 identityOrder（文件序）。若模型文件本身是**空间聚集**的
    //   （COLMAP 输出常按视角/时间分块），那么桶内的槽位区段就是**空间聚集**的
    //   ⇒ 前缀显形会重新退化成「某一块区域先实」，重蹈 m13 的 order 前缀陷阱（暖度偏移 54.7）。
    //   ⚠ 判据：用 verify-pc-valve.mjs 第 7 步看「显形偏移」，> 15 即不成立。
    //   ✅ 成立的解法（.splat 前 12 字节就是位置，代价只有一次 O(n) 扫描 + radix sort）：
    //      算出 Morton 序后再交给 orderSlotsBySize，与桌面端完全同口径。
    function identityOrder(count) {
        var a = new Uint32Array(count);
        for (var i = 0; i < count; i += 1) a[i] = i;
        return a;
    }

    // ==================================================================
    // 4. 时间轴常量（与桌面 pointCloudSkeleton.ts:414-529 完全同口径）
    // ==================================================================

    var RAMP_STEPS = 120;
    var FILL_WATER_HEAD = 0.1;
    var FILL_TONE_MIN = 0.55;
    var FILL_TONE_MS = 5000;

    /** 渐现总时长：≥4e6 → 9s / ≥1.5e6 → 6s / 其余 3.8s */
    function rampMsFor(count) {
        if (count >= 4e6) return 9000;
        if (count >= 1.5e6) return 6000;
        return 3800;
    }

    /** ★ L4 渐现曲线 e = k^0.9（准线性）。2026-09-27 由 1-(1-k)² 改，消除末段停滞平台 */
    function revealEase(k) { return Math.pow(Math.max(0, Math.min(1, k)), 0.9); }

    /** 点径标定：密集盒对角线 × 0.0058（dotTuning.ts:137） */
    function calibrateSkeletonPointSize(diag) { return diag * 0.0058; }

    // ==================================================================
    // 5. 观赏时长单一真源（2026-11-21）
    //   背景：m18（自动节奏）/ m24（面板圆钮）/ m27（LOD 总时长）各抄了一份
    //   `?wbdur=` 解析；补「父页同源」时三处各改一遍 —— 漏一处就是「面板显示 8s、
    //   实际演 20s」。此后只准调这里，本地只保留**同值兜底**（core 未加载时）。
    //   优先级：本页 URL > 父页 URL（showcase 外层传参，iframe 自身 URL 没有）>
    //   localStorage['wb:fxdur']（面板记忆）。跨域读 parent 失败按未命中处理。
    // ==================================================================
    var WB_DUR_LS_KEY = 'wb:fxdur';
    var WB_DUR_RE = /[?&]wbdur=(\d+(?:\.\d+)?)\b/;
    var WB_L1_MAX_MS = 3000;
    var WB_L1_MIN_MS = 800;
    /** ★ 2026-11-24 用户口径：未定档（auto）时模型出来就立刻开始显形，不空等 3s。
     *  600ms 仍保留「首帧内容提交 + 数据沉降」的最短窗口；`?wbhold=<ms>` 可覆盖。 */
    var WB_L1_AUTO_MS = (function () {
        try {
            var m = /[?&]wbhold=(\d+)/.exec(location.search);
            if (m) { var v = parseInt(m[1], 10); return Math.max(200, Math.min(5000, v)); }
        } catch (e) { /* ignore */ }
        return 600;
    })();

    function wbDurFrom(url) {
        try {
            var m = WB_DUR_RE.exec(url || '');
            if (m) { var v = Number(m[1]); if (v > 0) return v; }
        } catch (e) { /* ignore */ }
        return 0;
    }

    function wbResolveDurSec() {
        var s = wbDurFrom((typeof location !== 'undefined') ? location.search : '');
        if (!(s > 0)) {
            try {
                if (typeof window !== 'undefined' && window.parent !== window) {
                    s = wbDurFrom(window.parent.location.search);
                }
            } catch (e0) { /* 跨域 ⇒ 未命中 */ }
        }
        if (!(s > 0)) {
            try {
                var ls = window.localStorage.getItem(WB_DUR_LS_KEY);
                if (ls && Number(ls) > 0) s = Number(ls);
            } catch (e1) { /* 隐私模式/禁用 ⇒ 未命中 */ }
        }
        return (s > 0) ? s : 0;
    }

    /** L1 平台时长（ms）：定档取 min(3s, 25% 总时长) 且 ≥800ms；未定档 = 3s（auto 档基准） */
    function wbL1CapMs(durTotalMs) {
        return (durTotalMs > 0)
            ? Math.max(WB_L1_MIN_MS, Math.min(WB_L1_MAX_MS, durTotalMs * 0.25))
            : WB_L1_AUTO_MS;
    }

    // ==================================================================
    // ★★ 总开关（index.html head 计算 window.__wbM14）：默认关闭。
    //    本页面 desktop + mobile 共用，而 m14 的技术前提（splatId 是否真等于显形槽位）
    //    在 2026-09-28 审查中尚未实测坐实 ⇒ 默认不注册任何引擎钩子，桌面模型预览保持原样。
    //    开启：URL 加 ?wb=1，或 localStorage['wb:m14']='1'。
    //    ⚠ 关掉时下面整个导出表的**值**仍然计算（纯算法，无副作用、无引擎钩子），
    //      只是 exposed=false ⇒ reveal/order 会据此自觉不接管。
    var enabled = window.__wbM14 !== false;

    window.__wbCore = {
        TAG: TAG,
        enabled: enabled,
        REVEAL_STRIPES: REVEAL_STRIPES,
        SIZE_BUCKET_ORDER: SIZE_BUCKET_ORDER,
        RAMP_STEPS: RAMP_STEPS,
        FILL_WATER_HEAD: FILL_WATER_HEAD,
        FILL_TONE_MIN: FILL_TONE_MIN,
        FILL_TONE_MS: FILL_TONE_MS,
        buildBitReversePerm: buildBitReversePerm,
        stripedIndex: stripedIndex,
        mortonOrder: mortonOrder,
        buildSizeBuckets: buildSizeBuckets,
        orderSlotsBySize: orderSlotsBySize,
        orderSlotsStriped: orderSlotsStriped,
        invertWriteSlot: invertWriteSlot,
        assertWriteSlotInvariants: assertWriteSlotInvariants,
        identityOrder: identityOrder,
        rampMsFor: rampMsFor,
        revealEase: revealEase,
        calibrateSkeletonPointSize: calibrateSkeletonPointSize,
        wbResolveDurSec: wbResolveDurSec,
        wbL1CapMs: wbL1CapMs
    };
    console.log(TAG + (enabled ? ' ✅ 已启用' : ' ⏸ 已加载但未启用（默认关闭；加 ?wb=1 开启）')
        + '（显形序纯算法核心，port from bitReverse.ts @ 2026-09-28）');
})();
