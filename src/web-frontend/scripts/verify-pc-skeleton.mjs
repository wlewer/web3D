/**
 * ★.17 引擎融合 · 步骤 3「骨架接 L1~L3」验证（PlayCanvas 侧）
 *
 *   node src/web-frontend/scripts/verify-pc-skeleton.mjs
 *
 * 验证四层渐进在手机端同一条渲染路径上**真的按 L1→L2→L3→L4 分层推进**：
 *
 *   L1 骨架期   显形只到 `skelK`（全量的 35%），骨架保持原色（tone=1.0）
 *   L2 填充期   填充段继续显形到全量，骨架段色调由 0.4 回升到 1.0（★ "第三条可见通道"）
 *   L3 色调窗   与 L2 同期，曲线 `p=(el/span)^1.5` 后段发力（桌面同式）
 *   L4 接管期   显形 = 全量 count，tone=1.0，骨架段与填充段无从区分
 *
 * 与 `verify-pc-valve.mjs`（步骤 1/2，判「闸门连不连得上」）互补：这里判「分层对不对」。
 *
 * ★ 与步骤 1 脚本共有的三条环境铁律（2026-09-28 实测，勿删）：
 *   ① **预热页**：同一 browser 里第一个页面无论加载什么都渲染不出内容（全黑）。
 *   ② **抓帧只能在页面内 rAF + drawImage**：GPU 满载时 page.screenshot 必超时。
 *   ③ **抓帧器必须在页面加载之后注册**：放 addInitScript 会排在渲染之前 ⇒ 全黑帧。
 * ★ 判据噪声底：同一水位连采 4 次 lit 相对波动 8.8%（引擎 CPU 排序仍在收敛），
 *   故任何"完全相同"的断言都要留 ≥0.85 的比例余量。
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
const MODEL = process.argv.find((a) => a.startsWith('--model='))?.split('=').slice(1).join('=')
    || '/app/_progressive-test/wall.splat';
/** 骨架占全量比例（m15 的 SKEL_RATIO，与桌面 OUTLINE_RATIO 同口径） */
const SKEL_RATIO = Number(process.argv.find((a) => a.startsWith('--ratio='))?.split('=')[1] || 0.35);
/** L1 窗口极窄（小模型仅 ~1.3s），抓帧轮询超时要放宽 */
const CAP_TIMEOUT = 20000;

const PAGE_URL = `${BASE}/app/supersplat-viewer26/index.html`
    + `?content=${encodeURIComponent(MODEL)}&webgl=1&noui=1&aa=0&wb=1`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 抓帧器（★ 必须在页面加载之后用 page.evaluate 注册，见文件头铁律 ②③） */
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
            let lit = 0;
            const GX = 3, GY = 3, grid = new Array(GX * GY).fill(0);
            for (let i = 0; i < d.length; i += 4) {
                if (Math.max(d[i], d[i + 1], d[i + 2]) < 24) continue;
                lit += 1;
                const px = (i / 4) % off.width, py = ((i / 4) / off.width) | 0;
                grid[Math.min(GY - 1, (py * GY / off.height) | 0) * GX
                   + Math.min(GX - 1, (px * GX / off.width) | 0)] += 1;
            }
            const share = grid.map((v) => +(v / Math.max(1, lit)).toFixed(3));
            resolve({ lit, grid, share, empty: grid.filter((v) => v === 0).length });
        });
    });
};

/**
 * 状态序列跟踪器：每 60ms 采一次四层状态，直到 done 或超时。
 * ★ 采「状态」而不是「定点采样」：L1 只有 ~1.3s（小模型），定点采样极易错过；
 *   全序列还能直接看出 tone 的走向，比单点快照有力得多。
 */
const TRACKER_SRC = (timeoutMs) => {
    window.__wbTrack = () => new Promise((resolve) => {
        const out = [];
        const t0 = performance.now();
        const tick = () => {
            const s = window.__wbSkeleton && window.__wbSkeleton.state();
            const r = window.__wbReveal && window.__wbReveal.state();
            if (s && s.ready) {
                out.push({
                    el: s.el, phase: s.phase, tone: +s.tone.toFixed(3), toneP: +s.toneP.toFixed(3),
                    count: s.count, skelK: s.skelK, revealK: r ? r.revealK : 0, done: !!s.done
                });
            }
            if ((s && s.done) || performance.now() - t0 > timeoutMs) return resolve(out);
            setTimeout(tick, 60);
        };
        tick();
    });
};

/** 抓 L1 骨架帧：轮询到 phase==='L1' 且已有显形就立刻抓（窗口极窄，必须在页面内轮询） */
const CAPTURE_L1_SRC = (timeoutMs) => {
    window.__wbCapL1 = () => new Promise((resolve) => {
        const t0 = performance.now();
        const poll = () => {
            const s = window.__wbSkeleton && window.__wbSkeleton.state();
            const r = window.__wbReveal && window.__wbReveal.state();
            if (s && s.phase === 'L1' && s.skelK > 0 && r && r.revealK > s.skelK * 0.15) {
                window.__wbHue().then((hue) => resolve({ state: s, reveal: r, hue }));
                return;
            }
            if (performance.now() - t0 > timeoutMs) return resolve(null);
            requestAnimationFrame(poll);
        };
        poll();
    });
};

const fmt = (n) => (Number.isFinite(n) ? n.toFixed(3) : String(n));

(async () => {
    console.log('═══ ★.17 步骤 3：四层渐进「L1 骨架 → L2/L3 填充·色调 → L4 接管」验证 ═══');
    console.log(`  页面 : ${PAGE_URL}`);
    console.log(`  模型 : ${MODEL}`);

    const browser = await chromium.launch({
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });

    // ---- 0. 预热页（铁律 ①）----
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
        if (t.includes('[wb:skeleton]') || t.includes('[wb:reveal]')) console.log(`  引擎 : ${t.slice(0, 160)}`);
    });

    let fail = 0;
    const check = (name, ok, extra = '') => {
        console.log(`  ${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
        if (!ok) fail += 1;
        return ok;
    };

    // ---- 1. 装抓帧器（铁律 ②③：页面加载之后）----
    await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
    await page.evaluate(HUE_SAMPLER_SRC);

    // ---- 2. 装跟踪器 + L1 抓帧器，同一轮加载里完成 ----
    await page.evaluate(TRACKER_SRC, CAP_TIMEOUT);
    await page.evaluate(CAPTURE_L1_SRC, CAP_TIMEOUT);
    const [track, l1cap] = await Promise.all([
        page.evaluate(() => window.__wbTrack()),
        page.evaluate(() => window.__wbCapL1()),
    ]);
    await sleep(800);

    console.log(`\n── 1. 四层状态序列（共 ${track.length} 个样本）──`);
    if (!track.length) {
        console.log('  ❌ 未采到任何样本（__wbSkeleton 未就绪？）');
        await browser.close();
        process.exit(1);
    }
    const byPhase = (p) => track.filter((s) => s.phase === p);
    const L1 = byPhase('L1'), L2 = byPhase('L2'), L4 = byPhase('L4');
    const last = track[track.length - 1];
    console.log(`  L1 骨架 : ${L1.length} 样本   el=${L1.length ? L1[0].el : '-'}~${L1.length ? L1[L1.length - 1].el : '-'}ms  skelK=${L1.length ? L1[0].skelK : '-'}`);
    console.log(`  L2 填充 : ${L2.length} 样本   tone=${L2.length ? `${fmt(Math.min(...L2.map((s) => s.tone)))}→${fmt(Math.max(...L2.map((s) => s.tone)))}` : '-'}`);
    console.log(`  L4 接管 : ${L4.length} 样本   done=${last.done}`);
    console.log(`  终态    : phase=${last.phase} revealK=${last.revealK}/${last.count} tone=${fmt(last.tone)}`);

    // ---- 3. 逐条判定 ----
    console.log('\n── 2. 判定 ──');
    check('① L1 骨架期存在且先于填充期',
        L1.length > 0 && L2.length > 0 && L1[0].el < L2[0].el,
        `L1 首样本 el=${L1.length ? L1[0].el : '?'} / L2 首样本 el=${L2.length ? L2[0].el : '?'}`);
    check('② L1 期显形不越过骨架边界',
        L1.every((s) => s.revealK <= s.skelK * 1.05),
        `最大 revealK=${Math.max(0, ...L1.map((s) => s.revealK))} / skelK=${L1.length ? L1[0].skelK : '?'}`);
    check('③ L1 期骨架保持原色（tone≡1.0）',
        L1.length > 0 && L1.every((s) => s.tone > 0.999),
        `min tone=${L1.length ? fmt(Math.min(...L1.map((s) => s.tone))) : '?'}`);
    check('④ L2 色调通道真的从暗起步（≤0.45）',
        L2.length > 0 && Math.min(...L2.map((s) => s.tone)) <= 0.45,
        `min tone=${L2.length ? fmt(Math.min(...L2.map((s) => s.tone))) : '?'}`);
    // ★ tone 曲线 p=(ef/span)^1.5 单调不减 ⇒ tone 也单调不减。允许 60ms 采样抖动
    let backslide = 0;
    for (let i = 1; i < L2.length; i += 1) if (L2[i].tone < L2[i - 1].tone - 0.02) backslide += 1;
    check('⑤ L2 tone 单调回升（无回弹）', backslide === 0, `回弹 ${backslide} 次`);
    check('⑥ L4 终态：显形 = 全量 count（终态红线）',
        last.done && last.revealK === last.count, `revealK=${last.revealK} count=${last.count}`);
    check('⑦ L4 终态：色调补满 1.0（等价桌面 finishTone 收口）',
        last.tone > 0.999, `tone=${fmt(last.tone)}`);

    console.log('\n── 3. L1 骨架帧空间均匀性（九宫格）──');
    if (!l1cap || !l1cap.hue) {
        console.log('  ⚪ 未抓到 L1 帧（窗口过窄或已越过），跳过');
    } else {
        const h = l1cap.hue;
        console.log(`  revealK=${l1cap.reveal.revealK}/${l1cap.state.skelK}  亮点=${h.lit}  空格=${h.empty}/9`);
        console.log(`  分区占比: [${h.share.join(', ')}]`);
        // ★ 判据：「空格数」而非「占比均匀」——L1 骨架是显形序前缀，若排序/重排失效
        //   前缀会退化成「一块一块亮」（m14 实测「桶间分段」就是这样，覆盖 4/16）。
        //   九宫格里最多允许 2 格无亮点（边缘格本身可能落在模型外）。
        check('⑧ L1 骨架空间覆盖（最多 2 格无亮点）', h.empty <= 2, `空格 ${h.empty}/9`);
        check('⑨ L1 帧确实有内容（lit > 500）', h.lit > 500, `lit=${h.lit}`);
    }

    console.log('\n── 4. 页面错误 ──');
    const real = errs.filter((t) => !/favicon|Failed to load resource.*404/i.test(t));
    if (real.length) { real.slice(0, 5).forEach((t) => console.log(`  ❌ ${t.slice(0, 200)}`)); fail += real.length; }
    else console.log('  ✅ 无 console error');

    console.log(`\n${fail === 0 ? '✅ 步骤 3 判定全部通过' : `❌ ${fail} 项未通过`}`);
    await browser.close();
    process.exit(fail === 0 ? 0 : 1);
})();
