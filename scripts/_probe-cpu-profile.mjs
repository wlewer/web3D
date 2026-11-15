/**
 * _probe-cpu-profile.mjs —— 那 18 秒主线程阻塞到底是**哪段代码**（CDP CPU profile 归因）
 *
 * ── 背景 ───────────────────────────────────────────────────────────────────
 *   _probe-load-block 实测（流式卡 #1, 24.4MB, headless 软渲染）：
 *     · wb=1（四层开）   ：点卡片→海报移除，中间一次 **18255ms** 主线程连续停摆
 *     · wb=direct（mods 关）：最长停摆 **831ms**
 *   ⇒ 等待时间的主因在**我们自己的模块**里，而不是引擎固有。本探针把这段的 CPU 火焰
 *     摊平成「按函数自耗时排序」的清单（含 url/行号，能直接区分 vendor-engine.js 与 mods）。
 *
 * 用法：CARD_IDX=1 node scripts/_probe-cpu-profile.mjs
 *       MODE=direct CARD_IDX=1 node scripts/_probe-cpu-profile.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const CARD_IDX = Number(process.env.CARD_IDX ?? 1);
const MODE = process.env.MODE || '1';
const MAX_MS = Number(process.env.MAX_MS || 90000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const cdp = await page.context().newCDPSession(page);

let T0 = 0;
const marks = [];
const stamp = (t) => marks.push({ dt: Date.now() - T0, t });

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await page.evaluate((m) => { try { localStorage.setItem('wb:mode', m); } catch { } }, MODE);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(3500);
  await page.on('console', (m) => {
    const t = m.text();
    if (/Showcase|wb:(ordertex|strategies|skeleton|progressive|order)\]/.test(t) && !/\[wb:path\]/.test(t)) stamp(t);
  });

  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });   // 0.5ms
  await cdp.send('Profiler.start');
  T0 = Date.now();
  await page.evaluate((i) => { document.querySelectorAll('.showcase-card')[i].click(); }, CARD_IDX);
  stamp('PROBE 点卡片');

  let posterGone = false;
  while (Date.now() - T0 < MAX_MS) {
    await sleep(800);
    const gone = await page.evaluate(() => !document.querySelector('.sg-modal-poster')).catch(() => false);
    if (gone) { posterGone = true; break; }
  }
  await sleep(2500);
  const { profile } = await cdp.send('Profiler.stop');

  const byId = new Map();
  for (const n of profile.nodes) byId.set(n.id, n);
  const selfUs = new Map();          // key -> 自耗时
  const frames = new Map();
  // 采样序列 → 每个样本落在哪个节点（delta 是采样间隔的微秒数）
  const total = profile.samples.length;
  for (let i = 0; i < total; i++) {
    const id = profile.samples[i];
    const dt = profile.timeDeltas[i] || 0;
    const n = byId.get(id);
    if (!n) continue;
    const cf = n.callFrame || {};
    const url = (cf.url || '').replace(/^https?:\/\/[^/]+/, '');
    const key = `${cf.functionName || '(anonymous)'} @ ${url}:${(cf.lineNumber || 0) + 1}`;
    selfUs.set(key, (selfUs.get(key) || 0) + dt);
    const u = url.includes('/mods/') ? url.replace(/.*\/mods\//, 'mods/')
      : url.endsWith('vendor-engine.js') ? 'vendor-engine.js'
        : url.includes('/web-frontend/') || url.endsWith('.tsx') || url.endsWith('.ts') ? 'web-frontend(父页)' : (url || 'native');
    frames.set(u, (frames.get(u) || 0) + dt);
  }
  const totUs = [...selfUs.values()].reduce((a, b) => a + b, 0);
  const rank = [...selfUs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);

  console.log(`\n  模式 wb:mode=${MODE}  卡片#${CARD_IDX}  海报移除=${posterGone ? '已观测' : '未观测'}  采样数=${total}  总采样时长=${(totUs / 1000).toFixed(0)}ms`);
  console.log('\n=== 按「来源文件」分账 ===');
  for (const [u, us] of [...frames.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${(us / 1000).toFixed(0).padStart(7)}ms  ${(us / totUs * 100).toFixed(1).padStart(5)}%  ${u}`);
  }
  console.log('\n=== Top 30 自耗时函数 ===');
  for (const [k, us] of rank) {
    console.log(`  ${(us / 1000).toFixed(0).padStart(7)}ms  ${(us / totUs * 100).toFixed(1).padStart(5)}%  ${k.slice(0, 118)}`);
  }
  console.log('\n=== 打点 ===');
  for (const m of marks.slice(0, 30)) console.log(`  +${String(m.dt).padStart(6)}ms  ${m.t.slice(0, 110)}`);
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
