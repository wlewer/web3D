import { chromium } from 'playwright';
/**
 * 抓 L1/L2/L3/L4 四个相位的真实截图 + 关键层状态（m31 微尘 / m33 调色 / m27 或 m15 相位）。
 * 用法：node scripts/_probe-v26-phases.mjs [模型名]
 */
const NAME = process.argv[2] || '雅鹿展台';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (const c of await p.locator('.showcase-card').all()) {
  if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
}
for (let i = 0; i < 40 && !card; i++) {
  await p.mouse.wheel(0, 2500); await p.waitForTimeout(500);
  for (const c of await p.locator('.showcase-card').all()) {
    if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
  }
}
if (!card) { console.log('NO_CARD', NAME); await b.close(); process.exit(1); }
await card.click();
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
// 等海报揭掉
for (let i = 0; i < 120; i++) {
  await p.waitForTimeout(500);
  const gone = await p.evaluate(() => {
    const ps = [...document.querySelectorAll('.sg-modal-poster')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    return ps.length === 0 || ps.every((e) => String(e.className).includes('fading') || getComputedStyle(e).opacity === '0');
  }).catch(() => false);
  if (gone) break;
}
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x, y: box.y, width: box.width, height: box.height };
const got = new Set();
const t0 = Date.now();
for (let i = 0; i < 60 && got.size < 4; i++) {
  await p.waitForTimeout(400);
  const s = await f.evaluate(() => {
    const cv = document.querySelector('canvas');
    const pts = window.__wbPoints ? { mode: window.__wbPoints.mode, count: window.__wbPoints.count } : null;
    const sl = window.__wbStageLook && window.__wbStageLook.getState ? window.__wbStageLook.getState() : null;
    return { cls: document.body.className, filter: cv ? cv.style.filter : '', pts, sl };
  }).catch(() => null);
  if (!s) continue;
  const m = /wb-l(\d)/.exec(s.cls || '');
  const k = m ? 'L' + m[1] : 'idle';
  if (!got.has(k) && k !== 'idle') {
    got.add(k);
    await p.screenshot({ path: `scripts/_ph-${NAME}-${k}.png`, clip });
    console.log('CAP', k, JSON.stringify(s));
  }
}
console.log('phases=', [...got].join(','), '| total_s=', ((Date.now() - t0) / 1000).toFixed(1));
await b.close();
