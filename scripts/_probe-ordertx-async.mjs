// 序纹理异步化的功能验收：建成 → 重建 → 切图案 三件事都必须真的生效
// 用法：SCENE=雅鹿展台 node scripts/_probe-ordertx-async.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 12 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(800); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }

let st = null;
for (let i = 0; i < 300; i++) {
  await p.waitForTimeout(200);
  st = await f.evaluate(() => { try { return window.__wbOrderTex ? window.__wbOrderTex.state() : null; } catch (e) { return null; } }).catch(() => null);
  if (st && st.ready) break;
}
console.log('STATE_READY', JSON.stringify(st));
if (!st || !st.ready) { console.log('FAIL 序纹理未建成'); await b.close(); process.exit(1); }

// 打标记 → 重建 → 新数组应无标记（引用真的换了）
await f.evaluate(() => { try { window.__wbOrderTexRanks.__probeTag = 1; } catch (e) { } });
const rb = await f.evaluate(() => { try { return window.__wbOrderTexRebuild(); } catch (e) { return { ok: false, reason: String(e).slice(0, 80) }; } });
const tagGone = await f.evaluate(() => { try { return !window.__wbOrderTexRanks.__probeTag; } catch (e) { return false; } });
console.log('REBUILD', JSON.stringify(rb), 'NEW_RANKS', tagGone);

// 面板同路径：__wbPattern.setStrategy('block')
const sw = await f.evaluate(() => { try { return window.__wbPattern && window.__wbPattern.setStrategy ? window.__wbPattern.setStrategy('block') : null; } catch (e) { return { ok: false, reason: String(e).slice(0, 80) }; } });
await p.waitForTimeout(2500);
const st2 = await f.evaluate(() => { try { return window.__wbOrderTex.state(); } catch (e) { return null; } });
console.log('STRATEGY', JSON.stringify(sw), 'STATE2', JSON.stringify(st2));
console.log('ERRS', JSON.stringify(errs.slice(0, 3)));
const pass = rb && rb.ok === true && tagGone && sw && sw.ok === true && st2 && st2.ready === true && errs.length === 0;
console.log(pass ? 'PASS' : 'FAIL');
await b.close();
process.exit(pass ? 0 : 1);
