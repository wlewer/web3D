/**
 * 单次测量 L1 平台期（配合代码级 A/B/A 驱动）
 * ★ 为什么不用 ?wbhold= URL 开关做对照：**父页会异步重写 iframe.src**
 *   （记忆里已记），注入的参数会被覆盖掉 —— 实测 3 种注入方式全部失败：
 *   ① React 渲染的 src 外部改不了；② addInitScript 改 location.search 不生效；
 *   ③ page.route 注入被父页重写覆盖。⇒ 改为「改文件 → 测 → 还原 → 测」的代码级 A/B/A，
 *   每步都断言文件内容确实变了（否则就是假对照）。
 *
 * 输出：单行 JSON，便于上层脚本/人工比对。
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:5173';
const IDX = parseInt(process.env.INDEX || '0', 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox']
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await sleep(1200);

await page.evaluate(() => { window.__W = { rows: [], done: false, t0: performance.now(), ff: 0 }; window.addEventListener('message', (e) => { if (e.data === 'viewer:first-frame' && !window.__W.ff) window.__W.ff = +(performance.now() - window.__W.t0).toFixed(0); }); });

const idx = await page.evaluate((i) => {
  const cards = Array.from(document.querySelectorAll('.showcase-card'));
  const el = cards[i]; if (!el) return -1;
  el.scrollIntoView({ block: 'center' }); el.setAttribute('data-wb-probe', '1'); return i;
}, IDX);
const loc = page.locator('.showcase-card[data-wb-probe="1"]');
await loc.waitFor({ state: 'visible', timeout: 20000 });
await loc.click({ force: true });

await page.waitForFunction(() => {
  for (const f of document.querySelectorAll('iframe')) {
    try { if (f.contentWindow && f.contentWindow.__wbSkeleton) return true; } catch (e) { /* */ }
  }
  return false;
}, null, { timeout: 90000 });

await page.evaluate(() => {
  const rows = []; window.__W.rows = rows;
  let w = null;
  for (const f of document.querySelectorAll('iframe')) { try { if (f.contentWindow && f.contentWindow.__wbSkeleton) { w = f.contentWindow; break; } } catch (e) { } }
  if (!w) return;
  let frame = 0;
  const loop = () => {
    frame++;
    try {
      const st = w.__wbSkeleton.state();
      const ph = w.__wbPhase;
      rows.push({ t: +(performance.now() - window.__W.t0).toFixed(0), frame, phase: st.phase, count: st.count, revealK: ph ? +(+ph.revealK).toFixed(3) : -1, done: st.done ? 1 : 0 });
      if (st.phase === 'L4') { window.__W.done = true; return; }
    } catch (e) { }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
});

const t0 = Date.now();
while (Date.now() - t0 < 150000) {
  if (await page.evaluate(() => window.__W.done)) break;
  await sleep(250);
}
const W = await page.evaluate(() => window.__W);
await browser.close();

const S = W.rows || [];
const first = S.find((s) => s.count > 0);
const l1End = S.find((s) => s.phase && !['L1', 'off', 'idle'].includes(s.phase));
const l4 = S.find((s) => s.phase === 'L4');

console.log('RESULT ' + JSON.stringify({
  ff: W.ff || null,
  tFirst: first ? first.t : null,
  l1Wall: (first && l1End) ? l1End.t - first.t : null,
  l1Frames: (first && l1End) ? l1End.frame - first.frame : null,
  countAtL1End: l1End ? l1End.count : null,
  tL4: l4 ? l4.t : null,
  finalReveal: l4 ? l4.revealK : null,
  totalL1Frames: S.filter((s) => s.phase === 'L1').length,
  totalFrames: S.length,
}));