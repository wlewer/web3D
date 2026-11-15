/**
 * 海报真实停留时长测量（父页侧，无需进 iframe）
 * ★ 要回答的是「用户点卡片后，海报盖住画面多久」⇒ 三个时点：
 *   T_click → T_firstframe（引擎在画了，但海报还盖着）→ T_posterGone（海报真正移除）
 *   遮罩时长 = T_posterGone - T_click；★ 其中「纯等待」= T_posterGone - T_firstframe
 *   （first-frame 之后才是 settle 干等，那段是可以优化的）
 * ★ 不再用"轮询状态"当打点：用 MutationObserver 观察海报纸 DOM 真实 class/样式变化，
 *   并用 postMessage 的首帧时刻，二者都是**事件驱动**而非轮询。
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
const logs = [];
page.on('console', (m) => { const t = m.text(); if (t.includes('[Showcase]') || t.includes('wb:stage')) logs.push(t.slice(0, 130)); });

await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await sleep(1200);

// ★ 探针：事件驱动，不用轮询
await page.evaluate(() => {
  window.__P = { t0: 0, firstFrame: null, posterGone: null, fadeStart: null, events: [] };
  const mark = (k) => {
    const t = +(performance.now() - window.__P.t0).toFixed(0);
    if (window.__P[k] === null || window.__P[k] === undefined) { window.__P[k] = t; window.__P.events.push({ k, t }); }
  };
  window.addEventListener('message', (e) => {
    if (e.data === 'viewer:first-frame') mark('firstFrame');
    if (e.data && e.data.type === 'wb:stage') window.__P.events.push({ k: 'stage:' + e.data.phase, t: +(performance.now() - window.__P.t0).toFixed(0) });
  });
  // ★ 观察海报元素的真实 class 变化（fading / 移除）——DOM 事实，不靠猜
  const mo = new MutationObserver(() => {
    const els = Array.from(document.querySelectorAll('[class*="poster"]'));
    for (const el of els) {
      const cn = el.className || '';
      if (/fading/.test(cn) && !window.__P.fadeStart) mark('fadeStart');
      // display:none / 不在文档流 ⇒ 真的看不见了
      const st = getComputedStyle(el);
      if ((st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') && !window.__P.posterGone) {
        mark('posterGone');
      }
    }
  });
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
  window.__P.mo = mo;
});

const idx = await page.evaluate((i) => {
  const cards = Array.from(document.querySelectorAll('.showcase-card'));
  const el = cards[i]; if (!el) return -1;
  el.scrollIntoView({ block: 'center' }); el.setAttribute('data-wb-probe', '1'); return i;
}, IDX);
const loc = page.locator('.showcase-card[data-wb-probe="1"]');
await loc.waitFor({ state: 'visible', timeout: 20000 });

// 记 t0 紧接着点卡片
await page.evaluate(() => { window.__P.t0 = performance.now(); });
await loc.click({ force: true });

const t0 = Date.now();
while (Date.now() - t0 < 120000) {
  if (await page.evaluate(() => window.__P.posterGone !== null)) break;
  await sleep(200);
}
await sleep(1200);

const P = await page.evaluate(() => { try { window.__P.mo.disconnect(); } catch (e) { } return window.__P; });

console.log('\n══════════ 海报停留时长（卡 index=' + IDX + '）══════════\n');
console.log(`  T_first-frame  = ${P.firstFrame}ms   （引擎已开画，海报仍盖着）`);
console.log(`  T_fadeStart   = ${P.fadeStart}ms   （海报开始淡出）`);
console.log(`  T_posterGone  = ${P.posterGone}ms   （海报真正不可见）`);
console.log('');
if (P.firstFrame !== null && P.posterGone !== null) {
  console.log(`  ▸ 海报总停留 = ${P.posterGone}ms`);
  console.log(`     ├ first-frame 前（等引擎起画，海报被迫盖着）= ${P.firstFrame}ms  ← 大头`);
  console.log(`     └ first-frame 后（settle 干等）             = ${P.posterGone - P.firstFrame}ms  ← 可优化部分`);
} else {
  console.log(`  ⚠未取到完整时点（firstFrame=${P.firstFrame} posterGone=${P.posterGone}）`);
}
console.log(`\n【事件序列】${P.events.map((e) => `${e.k}@${e.t}`).join(' → ')}`);
console.log(`\n【[Showcase] 控制台日志】`);
logs.slice(0, 14).forEach((l) => console.log('  ' + l));
console.log('\n══════════════════════════════════════════════════════════════');
await browser.close();