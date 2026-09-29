/**
 * ★.17 步骤 2 取证：证明（或证伪）「splatId = 显形槽位」
 *
 *   node src/web-frontend/scripts/_probe-ab.mjs
 *
 * 做法：同一模型、同一 shader 闸门（m14-wb-reveal），只切换「字节重排开 / 关」：
 *   模式 A（wb=1              ）：数据行 = 显形槽位（我们设计的显形序）
 *   模式 B（wb=1&wb=noorder=1 ）：数据行 = 文件序（显形序**没有**落到数据行上）
 * 若低水位的九宫格亮点分布**两模式一致** ⇒ 闸门跟数据行无关 ⇒ 前提被证伪；
 * 若**不一致** ⇒ 闸门确实在数据行号上，问题只是 order 序列本身空间不均匀。
 *
 * 抓帧铁律：必须在页面内 rAF + drawImage（page.screenshot 在 GPU 满载时必超时）。
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
const MODEL = process.argv.find((a) => a.startsWith('--model='))?.split('=').slice(1).join('=')
    || '/app/_progressive-test/wall.splat';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SAMPLER = () => {
    window.__wbGrid = () => new Promise((resolve) => {
        const cv = document.querySelector('canvas');
        if (!cv) return resolve(null);
        requestAnimationFrame(() => {
            const off = document.createElement('canvas');
            off.width = 192; off.height = 144;
            const ctx = off.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(cv, 0, 0, off.width, off.height);
            const d = ctx.getImageData(0, 0, off.width, off.height).data;
            const GX = 3, GY = 3, grid = new Array(GX * GY).fill(0);
            let lit = 0;
            for (let i = 0; i < d.length; i += 4) {
                const r = d[i], g = d[i + 1], b = d[i + 2];
                if (Math.max(r, g, b) < 24) continue;
                lit++;
                const px = (i / 4) % off.width, py = Math.floor((i / 4) / off.width);
                const gx = Math.min(GX - 1, Math.floor(px / off.width * GX));
                const gy = Math.min(GY - 1, Math.floor(py / off.height * GY));
                grid[gy * GX + gx] += 1;
            }
            resolve({ lit, grid });
        });
    });
};

/**
 * ★★ 预热页（2026-09-28 取证新发现，不预热会导致全部结论误判）：
 *   同一个 browser 实例里，**第一个页面无论加载什么都渲染不出内容（全黑）**，
 *   从第二个页面起才正常。实测（同一模型，只换顺序）：
 *     正序 原始→重排 : 原始 lit=0     | 重排 lit=15707
 *     倒序 重排→原始 : 重排 lit=15942 | 原始 lit=15942
 *   ⇒ 黑的是「首页面」而不是「某个模型/某次改动」。此前所有单次采样
 *     （包括「3 个九宫格归零 = 空间偏斜」）都可能只是这个假象。
 *   做法：正式测量前先开一个丢弃页，把它消耗掉；并记录它的亮度以便察觉异常。
 */
async function warmup(browser, model) {
    const url = `${BASE}/app/supersplat-viewer26/index.html`
        + `?content=${encodeURIComponent(model)}&webgl=1&noui=1&aa=0&wb=1`;
    const page = await browser.newPage({ viewport: { width: 900, height: 620 } });
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    await page.evaluate(SAMPLER);
    await sleep(13000);
    const g = await page.evaluate(() => window.__wbGrid());
    console.log(`  [预热页] lit=${g?.lit ?? -1}/${g?.total ?? '?'}（丢弃；若它一直是 0 就是假象本身）`);
    await page.close();
}

async function run(browser, label, extraQuery) {
    const url = `${BASE}/app/supersplat-viewer26/index.html`
        + `?content=${encodeURIComponent(MODEL)}&webgl=1&noui=1&aa=0&wb=1${extraQuery}`;
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    const logs = [];
    page.on('console', (m) => { const t = m.text(); if (/wb:|wbReveal/i.test(t)) logs.push(t); });
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    await page.evaluate(SAMPLER);

    // 等 __wbReveal 起来
    for (let i = 0; i < 60; i += 1) {
        const ok = await page.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state().count > 0));
        if (ok) break;
        await sleep(500);
    }

    const out = { label, samples: {} };
    for (const p of [1.0, 0.25]) {
        await page.evaluate((v) => window.__wbReveal.setProgress(v), p);
        await sleep(1200);
        const g = await page.evaluate(() => window.__wbGrid());
        const st = await page.evaluate(() => window.__wbReveal.state());
        out.samples[p] = { lit: g?.lit ?? -1, grid: g?.grid ?? [], revealK: st.revealK, shaderPatched: st.shaderPatched };
    }
    out.order = await page.evaluate(() => window.__wbOrder ? window.__wbOrder.state() : null);
    out.logs = logs.filter((l) => /重排|闸门|显形|启用/.test(l)).slice(0, 6);
    await page.close();
    return out;
}

(async () => {
    const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
    await warmup(browser, MODEL);
    const A = await run(browser, 'A 重排开（数据行=显形槽位）', '');
    const B = await run(browser, 'B 重排关（数据行=文件序  ）', '&wb=noorder=1');
    await browser.close();

    const fmt = (s) => `${String(s.lit).padStart(6)}  [${s.grid.map((v) => String(v).padStart(4)).join(' ')}]`;
    console.log('\n═══ A/B 取证：splatId 到底是不是显形槽位 ═══\n');
    for (const [r, r2] of [[A, B]]) {
        console.log(`模型 ${MODEL}`);
        console.log(`\n── ${r.label} ──`);
        console.log(`  order: ${JSON.stringify(r.order)}`);
        r.logs.forEach((l) => console.log('   · ' + l));
        console.log(`  progress=1.0  ${fmt(r.samples['1'])}`);
        console.log(`  progress=0.25 ${fmt(r.samples['0.25'])}`);

        console.log(`\n── ${r2.label} ──`);
        console.log(`  order: ${JSON.stringify(r2.order)}`);
        r2.logs.forEach((l) => console.log('   · ' + l));
        console.log(`  progress=1.0  ${fmt(r2.samples['1'])}`);
        console.log(`  progress=0.25 ${fmt(r2.samples['0.25'])}`);
    }

    const a1 = A.samples['1'].grid, a25 = A.samples['0.25'].grid;
    const b1 = B.samples['1'].grid, b25 = B.samples['0.25'].grid;
    const diff = (x, y) => Math.max(...x.map((v, i) => Math.abs(v - y[i])));
    const d25 = diff(a25, b25), d1 = diff(a1, b1);
    console.log('\n── 判定 ──');
    console.log(`  终态(1.0) 九宫格最大差异 = ${d1}`);
    console.log(`  低水位(0.25) 九宫格最大差异 = ${d25}`);
    if (d25 <= Math.max(4, d1 * 0.1)) {
        console.log('  ❌ 两模式低水位画面几乎一致 ⇒ 闸门与数据行无关');
        console.log('     ⇒ 「splatId 即显形槽位」被证伪；显形落回 CPU 排序(front-to-back)');
    } else {
        console.log('  ✅ 两模式低水位画面不同 ⇒ 闸门确实作用在数据行号上');
        console.log('     ⇒ 问题收敛到「order 序列本身的空间不均匀」，继续查 order');
    }
})();
