// 猫 PLY：L3/L4 全程取证（用户投诉「到第四层后等 6 秒、画面偏暗、头部先写实」）
// 用法：BASE_URL=http://localhost:519x node probe-cat-l4.mjs
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://localhost:5190';
const MODEL = process.env.MODEL ?? '小猫 47M';
const SPEED = process.env.SPEED ?? '0.5';           // 拉长填充/L4，便于抓帧
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

await page.addInitScript((spd) => {
  try { localStorage.setItem('wb:progressive-speed', spd); } catch { /* ignore */ }
}, SPEED);

await page.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

const t0 = Date.now();
await page.getByText(MODEL).first().click();

const seq = [];
let shots = 0;
const SHOT_AT = [0.15, 0.5, 0.85];
const canvas = page.locator('canvas').first();
// ★ 不能用 locator.screenshot()：L4 期画面持续变化，Playwright 的「元素稳定」检查会等到超时。
//   改用 page.screenshot({clip}) —— 不做稳定性等待，直接抓当前合成帧。
const box = await canvas.boundingBox();
const clip = box ? { x: box.x, y: box.y, width: box.width, height: box.height } : undefined;
const shoot = (p) => page.screenshot({ path: p, clip, animations: 'allow' });

while (Date.now() - t0 < 60_000) {
  const s = await page.evaluate(() => ({
    ramp: window.__wbRamp ? { k: +(window.__wbRamp.k ?? 0).toFixed(3), n: window.__wbRamp.n, done: !!window.__wbRamp.done } : null,
    tone: window.__wbTone ?? null,
    fill: window.__wbFill ? { n: window.__wbFill.n, count: window.__wbFill.count, sk: window.__wbFill.sk } : null,
    silMs: window.__silMs != null ? Math.round(window.__silMs) : null,
  }));
  seq.push({ t: Date.now() - t0, ...s });

  const k = s.ramp?.k ?? null;
  if (k != null && shots < SHOT_AT.length && k >= SHOT_AT[shots]) {
    const tag = `catL4-k${String(Math.round(SHOT_AT[shots] * 100)).padStart(3, '0')}`;
    await shoot(resolve(OUT, `${tag}.png`));
    console.log(`  📸 ${tag}  t=${((Date.now() - t0) / 1000).toFixed(2)}s  k=${k}  tone=${s.tone?.tone ?? '-'}`);
    shots += 1;
  }
  if (s.ramp?.done) {
    await page.waitForTimeout(600);
    await shoot(resolve(OUT, 'catL4-final.png'));
    break;
  }
  await page.waitForTimeout(200);
}

writeFileSync(resolve(OUT, 'cat-l4-timeline.json'), JSON.stringify({ seq, errs }, null, 0));

console.log('\n   t(s)   ramp.k  water%   tone   tone.p  el/span(ms)   fill.n/count          silMs');
let prevTone = null;
seq.forEach((x) => {
  const tone = x.tone ?? {};
  const w = x.ramp?.n != null && x.fill?.count ? ((x.ramp.n / x.fill.count) * 100).toFixed(1) : '-';
  const mark = prevTone != null && tone.tone != null && Math.abs(tone.tone - prevTone) < 1e-6 ? '  ⏸tone停' : '';
  if (tone.tone != null) prevTone = tone.tone;
  if (x.t % 1 < 0.25 || mark) {
    console.log(
      `  ${String((x.t / 1000).toFixed(2)).padStart(6)}  ${String(x.ramp?.k ?? '-').padStart(6)}  ${String(w).padStart(6)}  ${String(tone.tone ?? '-').padStart(5)}  ${String(tone.p ?? '-').padStart(6)}  ${String((tone.el ?? '-') + '/' + (tone.span ?? '-')).padStart(13)}  ${String((x.fill?.n ?? '-') + '/' + (x.fill?.count ?? '-')).padStart(20)}  ${String(x.silMs ?? '-').padStart(6)}${mark}`,
    );
  }
});
console.log('\n  console errors:', errs.length ? errs.slice(0, 3) : '无');
await browser.close();
