/** 用 ?engine=spark 打开静态 SPLAT 卡，确认 SparkEngineAdapter 真的挂上并抓错 */
import { chromium } from 'playwright-core';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push('[pageerror] ' + e.message.slice(0, 220)));
  p.on('console', (m) => { if (m.type() === 'error') errs.push('[console.error] ' + m.text().slice(0, 220)); });
  await p.goto('http://127.0.0.1:5173/showcase?engine=spark', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.showcase-card', { timeout: 30000 });
  await sleep(1500);
  console.log('cards', await p.evaluate(() => document.querySelectorAll('.showcase-card').length));
  await p.click('.showcase-card >> nth=10');
  for (let i = 0; i < 18; i += 1) {
    await sleep(2000);
    const s = await p.evaluate(() => { const c = Array.from(document.querySelectorAll('canvas')); return { n: c.length, sizes: c.map((x) => x.width + 'x' + x.height) }; });
    console.log(`t=${(i + 1) * 2}s canvases=${s.n} ${JSON.stringify(s.sizes)}`);
    if (s.n > 0) break;
  }
  console.log('--- errors ---');
  for (const e of errs.slice(0, 15)) console.log(e);
  await p.screenshot({ path: 'src/web-frontend/scripts/.logs/spark-card.png' }).catch(() => {});
} catch (e) {
  console.log('FATAL', e && e.stack);
} finally {
  await b.close().catch(() => {});
}
