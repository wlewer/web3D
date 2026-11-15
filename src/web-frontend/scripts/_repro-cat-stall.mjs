/**
 * 一次性诊断（09-29 猫卡「写实充实」复现探针）：
 * 用户场景 = 缓存命中（第 N 次加载小猫）。本脚本同一浏览器连跑两轮：
 *   第 1 轮冷（落盘剪影缓存）→ reload → 第 2 轮热（必命中，= 用户场景）。
 * 每秒采样：最后 3 条日志 / 画布 80×60 亮像素数与均值（填充推进的真值）/ __wbRamp。
 * 判定「卡住」= 写实充实消息出现后，画面 lit/mean 连续 ≥8s 无上升且 L4 未启动。
 *
 * 用法：node scripts/_repro-cat-stall.mjs [秒数=50]
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const DEMO = `${BASE}/test/spark-lod-demo`;
const MODEL = '小猫 47M';
const MAXS = Number(process.argv[2] || 50);

const SNAP_SRC = () => {
    // ★ 铁律②：WebGL 画布必须在 rAF 内 drawImage（帧呈现后读就是空白）
    window.__snap = () => new Promise((res) => {
        requestAnimationFrame(() => {
            const src = document.querySelector('canvas');
            if (!src || !src.width) { res({ lit: -1, mean: -1 }); return; }
            const off = document.createElement('canvas');
            off.width = 80; off.height = 60;
            const c = off.getContext('2d', { willReadFrequently: true });
            c.drawImage(src, 0, 0, 80, 60);
            const d = c.getImageData(0, 0, 80, 60).data;
            let s = 0; let n = 0;
            for (let i = 0; i < d.length; i += 4) {
                const v = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
                if (v > 20) { s += v; n += 1; }
            }
            res({ lit: n, mean: n ? +(s / n).toFixed(1) : 0 });
        });
    });
};
const lastLogs = () => (document.body.innerText.match(/^\[[\d.]+s\].*$/gm) || []).slice(-3);

const READ_SRC = () => ({
    logs: (document.body.innerText.match(/^\[[\d.]+s\].*$/gm) || []).slice(-3),
    ramp: window.__wbRamp ?? null, fill: window.__wbFill ?? null, silMs: window.__silMs ?? null,
});

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(`PAGEERROR: ${String(e).slice(0, 160)}`));
page.on('console', (m) => {
    if (m.type() === 'error') errs.push(`CONSOLE: ${m.text().slice(0, 160)}`);
    if (m.type() === 'warning' && /泼溅|门控|骨架|0 点|waitFillDone|skeleton/.test(m.text())) {
        errs.push(`WARN: ${m.text().slice(0, 200)}`);
    }
});

async function runOnce(label) {
    console.log(`\n═══ 第 ${label} 轮 ═══`);
    await page.evaluate(SNAP_SRC);
    await page.getByText(MODEL).first().click();
    const t0 = Date.now();
    let lastLine = '';
    let fillStart = -1; let rampStart = -1; let done = false;
    while (Date.now() - t0 < MAXS * 1000) {
        await page.waitForTimeout(1000);
        const t = ((Date.now() - t0) / 1000).toFixed(0);
        const snap = await page.evaluate(() => window.__snap());
        const { logs, ramp, fill, silMs } = await page.evaluate(READ_SRC);
        const line = (logs.at(-1) || '').replace(/^\[[\d.]+s\]\s*/, '').slice(0, 46);
        if (line && line !== lastLine) { console.log(`  [${String(t).padStart(3)}s] ${line}`); lastLine = line; }
        if (/写实充实/.test(logs.join('')) && fillStart < 0) fillStart = Number(t);
        if (ramp && rampStart < 0) { rampStart = Number(t); console.log(`  [${String(t).padStart(3)}s] ★ L4 启动 n=${ramp.n}`); }
        if (ramp?.done && !done) {
            done = true;
            console.log(`  [${String(t).padStart(3)}s] ✅ L4 done n=${ramp.n}`);
            // ★ 终态像素断言（2026-09-29 黑屏盲区）：e2e/探针此前只断言 done 标志与
            //   水位计数，从不断言「终态画面非空」——用户实测 L4 完成后黑屏（骨架
            //   退场、泼溅不可见）全部绿灯通过。此处 done 后 1.5s 再采一次像素。
            await page.waitForTimeout(1500);
            const fin = await page.evaluate(() => window.__snap());
            console.log(`  [终态] lit=${fin.lit} mean=${fin.mean} `
                + `${fin.lit < 50 ? '❌ 黑屏！（骨架退场后泼溅不可见）' : '✅ 终态有内容'}`);
            break;
        }
        if (Number(t) % 5 === 0) console.log(`      · t=${t}s lit=${snap.lit} mean=${snap.mean} fill=${fill?.n ?? '-'} silMs=${silMs ? Math.round(silMs) : '-'}`);
    }
    if (errs.length) { console.log('  ⚠ 页面错误：'); errs.slice(-6).forEach((e) => console.log(`    ${e}`)); }
    return { fillStart, rampStart, done };
}

await page.goto(DEMO, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => {
    localStorage.setItem('wb:progressive-speed', '1');
    localStorage.removeItem('wb:skel-dot-tuning');
});
await page.waitForTimeout(1500);

const cold = await runOnce('冷（落缓存）');
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
errs.length = 0;
const warm = await runOnce('热（缓存命中=用户场景）');

console.log('\n═══ 结论 ═══');
console.log(`冷: fill@${cold.fillStart}s ramp@${cold.rampStart}s done=${cold.done}`);
console.log(`热: fill@${warm.fillStart}s ramp@${warm.rampStart}s done=${warm.done}`);
console.log((warm.done || warm.rampStart > 0) ? '✅ 热轮 L4 已启动（未能复现用户卡住）' : '❌ 热轮未到 L4（复现/近似用户卡点）');
await browser.close();
