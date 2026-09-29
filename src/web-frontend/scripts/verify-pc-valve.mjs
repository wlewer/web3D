/**
 * ★.17 引擎融合 · 步骤 1「PlayCanvas 显形阀门连通性」验证
 *
 *   node src/web-frontend/scripts/verify-pc-valve.mjs
 *
 * 验证两个问题：
 *   Q1 阀门是否真的连得上 —— mods/m13-progressive.js 能否钳住 `numSplats` +
 *      `instancingCount`，并让画面**真的少内容**（不只是探针读数变了）。
 *   Q2 「陷阱预警」是否属实 —— PlayCanvas CPU 排序输出是 front-to-back，
 *      直接取 order 前缀显形是否等于「离相机最近的 N 个先实」？
 *
 * 判定手段：模型是一面「深度→色相」墙（近=暖红 / 远=冷蓝）。
 *   若 Q2 为真 ⇒ 低水位时画面色相比例会强烈偏向一侧（近处/远端），出现"空间分期施工"。
 *   若 Q2 为假 ⇒ 色相比例随水位线性变化，无偏斜。
 *
 * 抓帧铁律沿用既有 PSS 采样口径：**必须在页面内 rAF + drawImage**；
 *   `page.screenshot()` 在 GPU 满载时必超时（等元素稳定性）。
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
const MODEL = process.argv.find((a) => a.startsWith('--model='))?.split('=').slice(1).join('=')
    || '/app/_progressive-test/wall.splat';
// webgl=1 强制走 CPU_SORT 路径（手机端实际路径）；noui=1 去掉 UI 遮挡
// ★★ wb=1 必须带上：m14（字节重排 + shader 显形闸门）在 index.html 里是**默认关闭**的
//    （见 §8 改动隔离纪律：该页面 desktop/mobile 共用，未坐实前不得影响桌面预览）。
//    漏掉它 ⇒ 本脚本会「静默跑成 m14 全关」，第 7 步的显形序判定形同虚设（不讲道理地全绿）。
const PAGE_URL = `${BASE}/app/supersplat-viewer26/index.html`
    + `?content=${encodeURIComponent(MODEL)}&webgl=1&noui=1&aa=0&wb=1`;

const RATIOS = [1.0, 0.5, 0.25, 1.0];   // 末位 1.0 = 解除限制，验证可恢复（终态红线）

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 色相采样器安装器。**必须在页面加载之后**用 page.evaluate 注册：
 *   - 放 addInitScript 会让 rAF 排在 three.js 渲染**之前**，读到已清空的绘制缓冲 ⇒ 全黑帧；
 *   - 抓帧只能在 rAF 内 drawImage（setInterval/task 里只能抓到空白）。
 * 抽成函数是为了在「第 7 步全新 context」里复用同一份实现。
 */
const HUE_SAMPLER_SRC = () => {
    window.__wbHue = () => new Promise((resolve) => {
        const cv = document.querySelector('canvas');
        if (!cv) return resolve(null);
        requestAnimationFrame(() => {
            const off = document.createElement('canvas');
            off.width = 128; off.height = 96;
            const ctx = off.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(cv, 0, 0, off.width, off.height);
            const d = ctx.getImageData(0, 0, off.width, off.height).data;
            let lit = 0, warm = 0, cool = 0, sumRB = 0, sumV = 0, sumR = 0, sumB = 0, clip = 0;
            // ★ 九宫格分区（2026-09-28 判据升级）：暖度会被加性混合的过饱和污染
            //   （wall.splat 是 4 块屏幕上互相重叠的平行板，全量时叠成中性白），
            //   而「某个空间区域有没有亮点」是几何事实，不受叠加影响 ⇒ 用它判断空间均匀性。
            const GX = 3, GY = 3, grid = new Array(GX * GY).fill(0);
            for (let i = 0; i < d.length; i += 4) {
                const r = d[i], g = d[i + 1], b = d[i + 2];
                if (Math.max(r, g, b) < 24) continue;      // 背景
                lit++;
                sumR += r; sumB += b;
                sumRB += r - b;                            // 暖度（均值判据，不受阈值影响）
                sumV += Math.max(r, g, b);
                if (r > 250 && g > 250 && b > 250) clip++; // 加性混合过饱和的白点
                if (r > b + 18) warm++;
                else if (b > r + 18) cool++;
                const px = (i / 4) % off.width, py = ((i / 4) / off.width) | 0;
                grid[Math.min(GY - 1, (py * GY / off.height) | 0) * GX
                   + Math.min(GX - 1, (px * GX / off.width) | 0)] += 1;
            }
            // 各分区占全图亮点的比例（用于判断显形是否偏向某些区域）
            const share = grid.map((v) => +(v / Math.max(1, lit)).toFixed(3));
            resolve({
                lit, warm, cool, clip, grid, share,
                rb: +(sumRB / Math.max(1, lit)).toFixed(2),
                r: +(sumR / Math.max(1, lit)).toFixed(1),
                b: +(sumB / Math.max(1, lit)).toFixed(1),
                v: +(sumV / Math.max(1, lit)).toFixed(1),
            });
        });
    });
};

(async () => {
    console.log('═══ ★.17 步骤 1：PlayCanvas 显形阀门连通性验证 ═══');
    console.log(`  页面 : ${PAGE_URL}`);
    const browser = await chromium.launch({
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });

    // ---- 0. ★★ 预热页（2026-09-28 取证，必加，否则所有画面判据都不可信）----
    //   同一 browser 里**第一个页面无论加载什么都渲染不出内容（全黑）**，第二个起正常。
    //   实测（同一模型只换顺序）：正序 原始 lit=0 / 重排 lit=15707；倒序 重排 15942 / 原始 15942
    //   ⇒ 黑的是「首页面」，不是某个模型/某次改动。此前「3 格归零」「暖度偏移 110」
    //     等结论全部是这个假象。做法：先开一个丢弃页把假象消耗掉。
    {
        const pw = await browser.newPage({ viewport: { width: 1100, height: 900 } });
        await pw.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
        await sleep(12000);
        console.log('  [预热页] 已丢弃（消耗掉「首个页面全黑」的假象）');
        await pw.close();
    }

    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });

    const errs = [];
    page.on('console', (m) => {
        const t = m.text();
        if (m.type() === 'error') errs.push(t);
        if (t.includes('[wb:progressive]')) console.log(`  引擎 : ${t}`);
    });
    page.on('pageerror', (e) => errs.push(String(e)));

    await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });

    // ---- 1. 模块激活 & 模型加载 ----
    console.log('\n── 1. 模块激活 ──');
    let installed = false;
    for (let i = 0; i < 40; i++) {
        const s = await page.evaluate(() => (window.__wbProgressive ? window.__wbProgressive.state() : null)).catch(() => null);
        if (s && s.installed) { installed = true; break; }
        await sleep(250);
    }
    if (!installed) {
        console.log('  ❌ window.__wbProgressive 未出现 —— mods/m13-progressive.js 未生效');
        console.log('     检查：① index.html 是否加载 m13  ② 控制台是否有 GSplatQuadRenderer 不可见告警');
        errs.slice(0, 6).forEach((e) => console.log(`     err: ${e.slice(0, 160)}`));
        await browser.close();
        process.exit(2);
    }
    const dep = await page.evaluate(() => window.__wbProgressive.state());
    console.log(`  ✅ 模块已激活（instanceSize=${dep.instanceSize}）`);

    // ---- 2. 等模型加载完（lastCount > 0 = update 钩子被真实调用过）----
    console.log('\n── 2. 模型加载（同时验证 update 钩子是否被引擎真实调用）──');
    let loaded = null;
    for (let i = 0; i < 120; i++) {
        loaded = await page.evaluate(() => window.__wbProgressive.state());
        if (loaded && loaded.lastCount > 0) break;
        await sleep(500);
    }
    if (!loaded || loaded.lastCount <= 0) {
        console.log(`  ❌ lastCount 始终为 0 —— 引擎未创建 gsplat renderer，模型可能没加载起来`);
        errs.slice(0, 6).forEach((e) => console.log(`     err: ${e.slice(0, 200)}`));
        await browser.close();
        process.exit(3);
    }
    console.log(`  ✅ lastCount=${loaded.lastCount}  updates=${loaded.updates}  renderers=${loaded.renderers}`);
    console.log(`     frameUpdate 每帧兜底已跑 ${loaded.frames} 帧`);

    // ---- 3. 注入色相采样器（必须在页面加载后注册；addInitScript 会被 rAF 时序坑到）----
    await page.evaluate(HUE_SAMPLER_SRC);

    const sampleAt = async (ratio, label) => {
        await page.evaluate((r) => window.__wbProgressive.setRatio(r), ratio);
        await sleep(1200);                       // 等若干帧让 uniform 落地
        const st = await page.evaluate(() => window.__wbProgressive.state());
        const hue = await page.evaluate(() => window.__wbHue());
        const pct = (o) => (hue && hue.lit ? (o * 100 / hue.lit) : 0);
        console.log(
            `  ${label.padEnd(14)} limit=${String(st.limit).padStart(7)}  ` +
            `applied=${String(st.applied).padStart(7)}  ` +
            `instancing=${String(st.instancingCount).padStart(5)}  ` +
            `亮像素=${String(hue?.lit ?? 0).padStart(6)}  均R=${String(hue?.r ?? 0).padStart(5)} 均B=${String(hue?.b ?? 0).padStart(5)}  ` +
            `暖度=${String(hue?.rb ?? 0).padStart(7)}  过曝=${String(hue?.clip ?? 0).padStart(5)}  ` +
            `暖=${pct(hue?.warm || 0).toFixed(1)}%  冷=${pct(hue?.cool || 0).toFixed(1)}%`
        );
        return { ratio, limit: st.limit, applied: st.applied, instancing: st.instancingCount, hue };
    };

    console.log('\n── 3. 逐档限流（1.0 = 不限制）──');
    const rows = [];
    for (const r of RATIOS) rows.push(await sampleAt(r, `ratio=${r}`));

    // ---- 4. 每帧兜底：不 rebuilt 的情况下水位是否保持 ----
    console.log('\n── 4. 每帧兜底（静止 3 秒，无 rebuilt 也应保持）──');
    await page.evaluate(() => window.__wbProgressive.setRatio(0.3));
    await sleep(3000);
    const held = await page.evaluate(() => window.__wbProgressive.state());
    const heldHue = await page.evaluate(() => window.__wbHue());
    console.log(`  3s 后 applied=${held.applied}（目标=${Math.floor(held.lastCount * 0.3)}）instancing=${held.instancingCount}`);
    console.log(`  亮像素=${heldHue?.lit ?? 0}  暖=${heldHue ? (heldHue.warm * 100 / heldHue.lit).toFixed(1) : '?'}%`);

    // ---- 终态红线：解除限制必须回到全量 ----
    // ★ 必须排在相机测试**之前**：后面的鼠标拖拽容易把镜头转出模型，
    //   一旦画面为空，紧随其后的画面类判据就全部不可信（第一版就是这么被污染的）。
    console.log('\n── 5. 终态红线（setLimit(0) 必须回到全量）──');
    await page.evaluate(() => window.__wbProgressive.disable());
    await sleep(1500);
    const final = await page.evaluate(() => window.__wbProgressive.state());
    const redlineOk = final.applied === final.lastCount;
    console.log(`  applied=${final.applied} / lastCount=${final.lastCount}  ` +
        (redlineOk ? '✅ 全量' : '❌ 未回到全量'));
    const finalHue = await page.evaluate(() => window.__wbHue());
    console.log(`  亮像素=${finalHue?.lit ?? 0}  暖度=${finalHue?.rb ?? '?'}`);

    // ---- 相机移动后水位是否保持（触发重排/rebuilt）----
    console.log('\n── 6. 相机移动后（触发重排/rebuilt）是否保持 ──');
    await page.evaluate(() => window.__wbProgressive.setRatio(0.3));
    await sleep(800);
    await page.mouse.move(550, 450);
    await page.mouse.down();
    await page.mouse.move(566, 447, { steps: 6 });
    await page.mouse.up();
    await sleep(2500);
    const moved = await page.evaluate(() => window.__wbProgressive.state());
    const movedHue = await page.evaluate(() => window.__wbHue());
    const expect30 = Math.floor(moved.lastCount * 0.3);
    console.log(`  applied=${moved.applied}（目标=${expect30}）  updates(累计)=${moved.updates}  frames=${moved.frames}`);
    console.log(`  亮像素=${movedHue?.lit ?? 0}  暖度=${movedHue?.rb ?? '?'}  ` +
        (movedHue && movedHue.lit > 300 ? '(画面正常)' : '⚠ 画面出画，画面类判据不可信'));

    // ---- 7. ★ 显形序闸门（m14）：验证「空间均匀显形」 ----
    // ★ 换**全新 context** 从零加载：第 6 步的鼠标拖拽可能已把机位转走，继承下来会让后续
    //   采样全是 0 亮像素（第一版就在这里「假通过」：两次采样都是 0，看不出闸门动没动）。
    // ★ 同时加**有效性护栏**：闸门必须真的让画面变少，否则判据无意义。
    console.log('\n── 7. 显形序闸门（__wbReveal，替代 order 前缀）──');
    // 第 3 步 ratio=1.0 的亮像素（同机位口径）。★ 必须就地取：判定区的 `base` 是 const，
    //       声明在下方 ⇒ 这里提前引用会 TDZ 报错（第一版就是这么挂的）。
    const baselineLit = rows[0]?.hue?.lit ?? 0;
    let revealShift = -1, revealValid = false, revealRows = [];
    {
        const ctx7 = await browser.newContext({ viewport: { width: 1100, height: 900 } });
        const p7 = await ctx7.newPage();
        p7.on('console', (m) => { const t = m.text(); if (t.includes('[wb:')) console.log(`  引擎 : ${t}`); });
        p7.on('pageerror', (e) => errs.push(String(e)));
        await p7.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });

        let ok7 = false;
        for (let i = 0; i < 120; i++) {
            const s = await p7.evaluate(() => (window.__wbProgressive ? window.__wbProgressive.state() : null)).catch(() => null);
            if (s && s.lastCount > 0) { ok7 = true; break; }
            await sleep(500);
        }
        if (!ok7) {
            console.log('  ❌ m14 轮次模型未加载起来（lastCount 恒为 0）');
        } else {
            // 采样器必须在页面加载**之后**注册（rAF 时序，见抓帧铁律）
            await p7.evaluate(HUE_SAMPLER_SRC);
            // m13 的 numSplats 前缀门必须与 reveal 门二选一，否则画面同时受两个门控制
            await p7.evaluate(() => window.__wbProgressive.disable());
            await sleep(600);

            const rv = await p7.evaluate(() => window.__wbReveal.state());
            const os = await p7.evaluate(() => window.__wbOrder.state());
            console.log(`  installed=${rv.installed}  shaderPatched=${rv.shaderPatched}  ` +
                `dataReady=${rv.dataReady}  count=${rv.count}  手动锁=${rv.manual}`);
            console.log(`  字节重排：reordered=${os.reordered}  skipped=${os.skipped}  bytes=${os.bytes}`);

            if (!(rv.installed && rv.count > 0)) {
                console.log('  ⚠️ m14 未激活或未拿到模型，跳过（上述 1~6 步仍是 order 前缀口径）');
            } else {
                const sampleReveal = async (p, label) => {
                    await p7.evaluate((v) => window.__wbReveal.setProgress(v), p);
                    await sleep(1300);                    // 等若干帧让 uniform 落地
                    const hue = await p7.evaluate(() => window.__wbHue());
                    const st2 = await p7.evaluate(() => window.__wbReveal.state());
                    console.log(`  ${label.padEnd(12)} revealK=${String(st2.revealK).padStart(7)}  ` +
                        `亮像素=${String(hue?.lit ?? 0).padStart(6)}  暖度=${String(hue?.rb ?? '?').padStart(7)}` +
                        `  (手动锁=${st2.manual})`);
                    return { p, ...hue, revealK: st2.revealK };
                };
                const rFull = await sampleReveal(1.0, 'progress=1.0');
                const rHalf = await sampleReveal(0.5, 'progress=0.5');
                const rQ = await sampleReveal(0.25, 'progress=0.25');
                const rBack = await sampleReveal(1.0, '回到 1.0');
                revealRows = [rFull, rHalf, rQ, rBack];

                // ---- 有效性护栏：闸门必须真的驱动了画面 ----
                //   ★ 亮像素**不是**水位 s 的单调函数（高斯是 alpha 混合：点越少重叠越少、
                //     单点铺得越开，lit 反而可能更大——0.25 档 4019 > 0.5 档 3576 就是这么来的）。
                //   ⇒ 不能拿「逐档递减」当判据。正确的判据是：**画面真的随水位变化**（变化量足够大）
                //     + 终态可逆 + 终态 ≈ 无闸门基线。
                const gridDist = (a, b) => {
                    if (!a?.grid || !b?.grid || a.grid.length !== b.grid.length) return -1;
                    let s = 0, tot = 0;
                    for (let i = 0; i < a.grid.length; i += 1) { s += Math.abs(a.grid[i] - b.grid[i]); tot += b.grid[i]; }
                    return tot > 0 ? s / tot : -1;
                };
                const litFull = rFull?.lit ?? 0;
                const litHalf = rHalf?.lit ?? 0;
                const litQ = rQ?.lit ?? 0;
                const litBack = rBack?.lit ?? 0;
                const reasons = [];
                if (baselineLit > 0 && litFull < baselineLit * 0.5) {
                    reasons.push(`progress=1.0 亮像素 ${litFull} 远低于基线 ${baselineLit}（画面不含模型 ⇒ 机位/相机被污染）`);
                }
                const dFullHalf = gridDist(rFull, rHalf), dHalfQ = gridDist(rHalf, rQ);
                if (dFullHalf < 0 || dFullHalf < 0.05) {
                    reasons.push(`1.0 与 0.5 档九宫格几乎一致（距离 ${dFullHalf.toFixed(3)} < 0.05）⇒ uRevealK 未生效`);
                }
                if (dHalfQ >= 0 && dHalfQ < 0.03) {
                    reasons.push(`0.5 与 0.25 档九宫格几乎一致（距离 ${dHalfQ.toFixed(3)} < 0.03）⇒ 闸门失效`);
                }
                // ★ 容差 0.85 是**实测噪声底**推出来的，不是拍脑袋放宽：
                //   同一 progress=1.0 水位连采 4 次，lit = [4309, 4393, 4716, 4300]
                //   ⇒ 同水位自身波动达 8.8%（引擎 CPU 排序仍在收敛，混合顺序逐帧微变 ⇒
                //     alpha 合成结果随之变化；与 m14 闸门无关）。取 0.85 留 1 倍余量。
                if (litBack < litFull * 0.85) reasons.push(`回到 1.0 未恢复（${litBack} vs ${litFull}）⇒ 不可逆`);

                revealShift = Math.abs((rQ?.rb ?? 0) - (rFull?.rb ?? 0));

                // ---- ★★ 空间均匀性：几何判据（不受加性混合过饱和污染）----
                //  若显形是空间均匀的，低水位时只是「每个区域都少了一些点」，
                //  各分区亮点占比应与全量时**同比例**（share 向量不变）。
                //  若显形偏向某些区域（front-to-back 前缀 / 空间聚集），占比会明显漂移。
                const sh = (x) => (x && x.share && x.share.length === 9 ? x.share : null);
                const sFull = sh(rFull), sQ = sh(rQ);
                let cellShift = -1;
                if (sFull && sQ) {
                    let mx = 0;
                    for (let i = 0; i < 9; i += 1) mx = Math.max(mx, Math.abs(sQ[i] - sFull[i]));
                    cellShift = mx;
                    console.log(`  分区占比 全量  : [${sFull.join(', ')}]`);
                    console.log(`  分区占比 25%   : [${sQ.join(', ')}]`);
                    console.log(`  ⇒ 最大分区漂移 ${cellShift.toFixed(3)}（阈值 0.12）` +
                        `；≤ 阈值 = 各区同比例衰减 = 空间均匀 ✅；> 阈值 = 显形偏向部分区域 ❌`);
                }

                if (reasons.length) {
                    console.log(`  ❌ 判据无效：`);
                    reasons.forEach((r) => console.log(`     - ${r}`));
                } else {
                    revealValid = true;
                    console.log(`  ✅ 闸门生效：亮像素 ${litFull} → ${litHalf} → ${litQ} → ${litBack}，可逆`);
                    // ★ 口径说明（2026-09-28）：这里打印的**就是**判定用的同一个值（步骤 7 同会话内
                    //   100% 与 25% 两次采样），与下方判定区旧的「暖度偏移」是**同一指标的旧口径**。
                    //   旧口径取自步骤 3 的 rows[]，而那两次采样由 **m10 的限流**（order 前缀）产生，
                    //   与步骤 7 的 **m14 显形闸门**是两套机制、渲染出的点集本就不同 ⇒ 数值不可比。
                    //   ⇒ 判定统一以本行为准；旧口径仅作打印、不再参与判定。
                    console.log(`  ⇒ 显形偏移 ${revealShift.toFixed(2)}（阈值 15，★ 步骤 7 同会话口径＝判定口径）`);
                    if (cellShift >= 0) {
                        if (cellShift <= 0.12) console.log('  ✅ 空间均匀（分区同比例衰减）');
                        else console.log('  ❌ 显形偏向部分区域（分区漂移过大）');
                    }
                }
                await p7.evaluate(() => window.__wbReveal.auto());
            }
        }
        await ctx7.close();
    }

    // ---- 判定 ----
    await browser.close();
    console.log('\n═══ 判定 ═══');
    const base = rows[0];
    const quarter = rows.find((r) => r.ratio === 0.25) || rows[2];
    // ★★ 判定口径（2026-09-28 修正）：显形均匀性**只认步骤 7 同会话内测出的 revealShift**。
    //   下面这行来自步骤 3 的 rows[]，那两次水位的成因是 **m10 限流（order 前缀）**，
    //   与步骤 7 的 m14 显形闸门是两套机制 ⇒ 数值不可比，仅供对照打印，**不参与判定**。
    //   （另注：用「暖度 r-b 均值」而非暖/冷像素计数——计数判据混入「亮点总数随水位下降」，
    //     第一版曾算出 -1842pt 的荒谬值。）
    const rbB = base.hue?.rb ?? 0, rbQ = quarter.hue?.rb ?? 0;
    const shifted = Math.abs(rbQ - rbB);
    console.log(`  [对照·不判定] m10 限流口径：100% → 25% 暖度(r-b) ${rbB} → ${rbQ} ⇒ ${shifted.toFixed(2)}`);
    if (!redlineOk) console.log('  ❌ 终态红线未守住');
    else console.log('  ✅ 终态红线守住');
    if (revealValid && revealShift >= 0) {
        if (revealShift <= 15) console.log(`  ✅ 显形序空间均匀（偏移 ${revealShift.toFixed(2)} ≤ 15）`);
        else console.log(`  ❌ 显形序仍带空间偏斜（偏移 ${revealShift.toFixed(2)} > 15）`);
    } else if (revealShift >= 0) {
        console.log('  ⚪ 显形序闸门判据无效（未采到有效样本，上述数字不作数）');
    } else {
        console.log('  ⚪ 显形序闸门未验证（m14 未激活/未加载）');
    }
    // ★ 旧版此处写的是 `shifted > 15` —— 与上面「≤ 15 = ✅」的打印**方向相反**，
    //   等于「偏移越大越算过」，是个把绿判成红、红判成绿的反转 bug。已移除。
    const ok = installed && redlineOk && (revealValid && revealShift <= 15);
    console.log(installed ? '' : '  ❌ 模块未激活');
    process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(9); });
