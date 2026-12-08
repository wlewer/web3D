// SOG meta v3 渲染验收：count>0 + 画布非黑 + 无 upgradeMeta 崩溃
import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '北方黄粉蝶';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 18 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
const t0 = Date.now();
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(150); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
let st = null, lit = 0, tCount = null;
for (let i = 0; i < 120; i++) {
  await p.waitForTimeout(500);
  st = await f.evaluate(() => { try { const oc = window.__wbOctreeFx?.state?.(); const sk = window.__wbSkeleton?.state?.(); const s = (oc && oc.count > 0) ? oc : sk; return s ? { count: s.count, phase: s.phase, live: s.liveSplats } : null; } catch (e) { return null; } }).catch(() => null);
  if (st && st.count > 0 && tCount == null) tCount = +((Date.now() - t0) / 1000).toFixed(1);
  if (st && st.count > 0) {
    const cap = await f.evaluate(async () => { try { const c = await window.captureFrame({ width: 160, height: 160, supersample: 1 }); return c && c.data ? { w: c.width, h: c.height, data: c.data } : null; } catch (e) { return null; } });
    if (cap) {
      const buf = Buffer.from(cap.data, 'base64'); let s2 = 0, n = 0, hit = 0;
      for (let k = 0; k < cap.w * cap.h * 4; k += 16) { const r = buf[k], g = buf[k + 1], bb = buf[k + 2]; const l = 0.2126 * r + 0.7152 * g + 0.0722 * bb; s2 += l; n++; if (l > 12) hit++; }
      lit = +(hit / n).toFixed(3);
      if (lit > 0.01) break;
    }
  }
}
console.log('RESULT', JSON.stringify({ scene: SCENE, tCount, lit, st, errs: errs.slice(0, 2) }));
const ok = !!st && st.count > 0 && lit > 0.01 && !errs.some((e) => /upgradeMeta/.test(e));
console.log(ok ? 'PASS' : 'FAIL');
await b.close();
process.exit(ok ? 0 : 1);
