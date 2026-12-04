import { chromium } from 'playwright';
import sharp from 'sharp';

const PICK = (process.argv[3] || 'heart').toLowerCase();
const NAME = process.argv[2] || '北京紫竹院公园花坛夜景';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const logs = [];
p.on('console', (m) => { const t = m.text(); if (/pattern|strategy|fx/i.test(t)) logs.push(t.slice(0, 120)); });
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
for (let i = 0; i < 50 && !card; i++) {
  await p.mouse.wheel(0, 3000); await p.waitForTimeout(700);
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
}
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
await card.click();
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }

// 等演完 L4（避免“显形进行中再切”造成的中途黑帧）
for (let i = 0; i < 600; i++) {
  await p.waitForTimeout(200);
  const ph = await f.evaluate(() => window.__wbPhase || null).catch(() => null);
  if (ph && ph.phase === 'L4') break;
}
await p.waitForTimeout(1200);
const before = await f.evaluate(() => ({ st: (window.__wbStrategiesState ? window.__wbStrategiesState().strategy : null), ph: window.__wbPhase }));
const clip = await p.locator('iframe').last().boundingBox();

// 打开面板并点一个图案（优先 Heart）
const clicked = await f.evaluate((PICK) => {
  const btn = document.querySelector('#wb-fx-btn');
  if (btn && !document.querySelector('.wb-fx-open')) btn.click();
  const labels = [...document.querySelectorAll('button .wb-fx-lab')].map((e) => e.textContent.trim());
  const pick = [...document.querySelectorAll('button')].filter((x) => x.querySelector('.wb-fx-lab'))
    .find((x) => x.textContent.toLowerCase().includes(PICK)) || [...document.querySelectorAll('button')].filter((x) => x.querySelector('.wb-fx-lab'))[0];
  if (!pick) return { ok: false, labels };
  pick.click();
  return { ok: true, picked: pick.textContent.trim(), labels: labels.slice(0, 8) };
}, PICK);
const stats = async (buf, r) => {
  const meta = await sharp(buf).metadata();
  const x = Math.floor(meta.width * r[0]), y = Math.floor(meta.height * r[1]);
  const w = Math.max(2, Math.floor(meta.width * r[2])), h = Math.max(2, Math.floor(meta.height * r[3]));
  const raw = await sharp(buf).extract({ left: x, top: y, width: w, height: h }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let s = 0, lit = 0, n = 0;
  for (let i = 0; i < raw.data.length; i += 3) { const l = 0.2126 * raw.data[i] + 0.7152 * raw.data[i + 1] + 0.0722 * raw.data[i + 2]; s += l; if (l > 24) lit++; n++; }
  return { luma: +(s / n).toFixed(1), lit: +(lit / n).toFixed(3) };
};
const t0 = Date.now();
for (const ms of [800, 2000, 5000, 8000, 11000]) {
  while (Date.now() - t0 < ms) await p.waitForTimeout(50);
  const buf = await p.screenshot({ clip, path: `scripts/_pat-${ms}ms.png` });
  const all = await stats(buf, [0, 0, 1, 1]);
  const c = await stats(buf, [0.40, 0.40, 0.20, 0.20]);
  const ph = await f.evaluate(() => window.__wbPhase).catch(() => null);
  console.log(`t=${ms} cover=${(all.lit * 100).toFixed(1)}% centre=${(c.lit * 100).toFixed(0)}% phase=${ph && ph.phase} k=${ph && ph.revealK && ph.revealK.toFixed(3)}`);
}
const after = await f.evaluate(() => ({ st: (window.__wbStrategiesState ? window.__wbStrategiesState().strategy : null), ph: window.__wbPhase }));
console.log(JSON.stringify({ before: before.st, after: after.st, clicked }));
console.log('LOGS', JSON.stringify(logs.slice(-4)));
await b.close();
