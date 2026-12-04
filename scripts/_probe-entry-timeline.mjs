import { chromium } from 'playwright';
import { PNG } from 'pngjs';
/**
 * 量化「进入即演」的暗场窗口（为"默认要不要演"提供数据）。
 * 用法：SCENE=雅鹿展台 node scripts/_probe-entry-timeline.mjs   （默认带 ?wbentry=1）
 * 输出：每秒的 相位类 / 平均亮度 luma / 前景占比 lit；暗场=连续 luma<20。
 */
const SCENE = process.env.SCENE || '雅鹿展台';
const URL = process.env.ENTRY || 'http://localhost:5173/showcase?wbentry=1';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto(URL, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (const c of await p.locator('.showcase-card').all()) { if ((await c.innerText()).includes(SCENE)) { card = c; break; } }
if (!card) card = p.locator('.showcase-card').first();
for (let i = 0; i < 20 && !(await card.count()); i++) { await p.mouse.wheel(0, 2500); await p.waitForTimeout(600); }
await card.click();
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_FRAME'); await b.close(); process.exit(1); }
console.log('iframe wbentry =', /wbentry=1/.test(f.url()) ? 'n/a(父页继承)' : 'no', '| wb=', /[?&]wb=/.test(f.url()));
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
const lumaOf = (buf) => {
  const png = PNG.sync.read(buf); let s = 0, n = 0, hit = 0;
  for (let y = 0; y < png.height; y += 6) for (let x = 0; x < png.width; x += 6) {
    const i = (png.width * y + x) << 2;
    const l = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2];
    s += l; n++; if (l > 12) hit++;
  }
  return { luma: +(s / n).toFixed(1), lit: +(hit / n).toFixed(3) };
};
// 等海报揭掉（父页 .sg-modal-poster 消失）后再计时——暗场窗口指"海报撤掉之后"
let lifted = false;
for (let i = 0; i < 120 && !lifted; i++) {
  await p.waitForTimeout(500);
  lifted = await p.evaluate(() => {
    const ps = [...document.querySelectorAll('.sg-modal-poster')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    return ps.length === 0 || ps.every((e) => String(e.className).includes('fading') || getComputedStyle(e).opacity === '0');
  }).catch(() => false);
}
console.log('posterLifted =', lifted);
const t0 = Date.now();
let darkRun = 0, darkMax = 0;
console.log('t(s) | cls | luma | lit');
for (let i = 0; i < 22; i++) {
  await p.waitForTimeout(1000);
  const cls = await f.evaluate(() => document.body.className).catch(() => '');
  const m = lumaOf(await p.screenshot({ clip }));
  if (m.luma < 20) { darkRun += 1; darkMax = Math.max(darkMax, darkRun); } else darkRun = 0;
  console.log(((Date.now() - t0) / 1000).toFixed(1), '|', JSON.stringify(cls), '|', m.luma, '|', m.lit);
  if (/wb-l4/.test(cls) && i > 6) break;
}
console.log('DARK_MAX_SEC ~', darkMax);
await b.close();
