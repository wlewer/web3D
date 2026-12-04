// 真入口回归（LOD 模型）：L1-L3 揭幕仍生效，L4 必须原色（无 filter / 无 postfx）
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1 })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 20 && !card; i++) {
  const hit = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
  if (await hit.count().catch(() => 0)) card = hit;
  else { await p.mouse.wheel(0, 3000); await p.waitForTimeout(800); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 500 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
const seen = {};
let shotL3 = false;
for (let i = 0; i < 500; i++) {
  await p.waitForTimeout(250);
  const s = await f.evaluate(() => {
    try {
      const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
      const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
      const st = oc || sk || {};
      const c = document.getElementById('application-canvas');
      return {
        phase: st.phase || '', live: st.liveSplats || st.count || 0,
        cls: document.body.className,
        filter: c ? (c.style.filter || getComputedStyle(c).filter) : '',
        grade: window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state().grade : null,
        postfx: window.__wbPostFx ? { installed: window.__wbPostFx.installed, reason: window.__wbPostFx.reason } : null,
        after: getComputedStyle(document.body, '::after').content,
      };
    } catch (e) { return { err: String(e) }; }
  }).catch(() => null);
  if (s && s.phase && !seen[s.phase]) {
    seen[s.phase] = true;
    console.log('PHASE', s.phase, JSON.stringify(s));
    if (s.phase === 'L3' && !shotL3) { shotL3 = true; await p.screenshot({ path: 'scripts/_tone-lod-L3.png' }); }
  }
  if (s && s.phase === 'L4') { await p.waitForTimeout(3500); await p.screenshot({ path: 'scripts/_tone-lod-L4.png' }); console.log('FINAL', JSON.stringify(s)); break; }
}
await b.close();
