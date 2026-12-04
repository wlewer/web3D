import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '卓别林雕像';
const TAG = process.env.TAG || 'l4ab';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.mouse.move(650, 450);
let card = null;
for (let i = 0; i < 16 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) {
    if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  }
  if (!card) { await p.mouse.wheel(0, 4000); await p.waitForTimeout(1200); }
}
if (!card) { console.log('NO_CARD'); process.exit(1); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
const f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url()));
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };

let phase = '';
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(120);
  if (i % 15 === 0) console.log('tick', i, 'phase=', phase);
  try {
    const st = await f.evaluate(() => {
      const s = (window.__wbOctreeFx && window.__wbOctreeFx.state && window.__wbOctreeFx.state())
        || (window.__wbSkeleton && window.__wbSkeleton.state && window.__wbSkeleton.state());
      return s ? { phase: s.phase, cm: +Number(s.colorMix || 0).toFixed(2) } : null;
    });
    if (st) { phase = st.phase; if (st.phase === 'L4' && st.cm >= 0.99) break; }
  } catch { /* frame not ready */ }
}
if (phase !== 'L4') { console.log('NO_L4', phase); await b.close(); process.exit(1); }
await p.waitForTimeout(1200);

await p.screenshot({ path: `scripts/_${TAG}-A-current.png`, clip });
console.log('A current');

await f.evaluate(() => {
  const s = document.createElement('style');
  s.id = 'ab-nofx';
  s.textContent = 'body.wb-l4::before,body.wb-l4::after{display:none!important}';
  document.head.appendChild(s);
});
await p.waitForTimeout(400);
await p.screenshot({ path: `scripts/_${TAG}-B-nooverlay.png`, clip });
console.log('B no-overlay');

await f.evaluate(() => {
  const s = document.createElement('style');
  s.id = 'ab-nofilter';
  s.textContent = '#application-canvas{filter:none!important}';
  document.head.appendChild(s);
});
await p.waitForTimeout(1200);
await p.screenshot({ path: `scripts/_${TAG}-C-raw.png`, clip });
console.log('C raw');

await f.evaluate(() => {
  const s = document.getElementById('ab-nofilter');
  s.textContent = '#application-canvas{filter:contrast(1.3) brightness(0.94) saturate(1.18)!important}';
});
await p.waitForTimeout(900);
await p.screenshot({ path: `scripts/_${TAG}-D-grade1.png`, clip });
console.log('D grade1');

await f.evaluate(() => {
  const s = document.getElementById('ab-nofilter');
  s.textContent = '#application-canvas{filter:contrast(1.55) brightness(0.88) saturate(1.25)!important}';
});
await p.waitForTimeout(900);
await p.screenshot({ path: `scripts/_${TAG}-E-grade2.png`, clip });
console.log('E grade2');

await f.evaluate(() => {
  document.getElementById('ab-nofilter').remove();
  document.getElementById('ab-nofx').remove();
});
await p.waitForTimeout(6000);
const adapt = await f.evaluate(() => {
  try {
    const d = getApplication().graphicsDevice;
    const c = document.getElementById('application-canvas');
    const a = window.__wbAdaptive && window.__wbAdaptive.state ? window.__wbAdaptive.state() : null;
    return { dev: d.width + 'x' + d.height, canvas: c.width + 'x' + c.height, css: c.clientWidth + 'x' + c.clientHeight, adapt: a };
  } catch (e) { return { err: String(e) }; }
});
console.log('adapt', JSON.stringify(adapt));
await p.screenshot({ path: `scripts/_${TAG}-F-late.png`, clip });
console.log('F late');

await b.close();
