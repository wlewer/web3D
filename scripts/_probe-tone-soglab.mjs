// 3D-SOG 实验入口真路径：北京十三陵水库纪念碑 → 点开 → 成片色调/覆盖层检查
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1 })).newPage();
await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card = null;
for (let i = 0; i < 20 && !card; i++) {
  const hit = p.getByText('北京十三陵水库纪念碑', { exact: true }).first();
  if (await hit.count().catch(() => 0)) card = hit;
  else { await p.mouse.wheel(0, 3000); await p.waitForTimeout(800); }
}
if (!card) { console.log('NO_CARD'); await p.screenshot({ path: 'scripts/_tone-soglab-list.png' }); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 500 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_FRAME'); await b.close(); process.exit(2); }
console.log('IFRAME', decodeURIComponent(f.url()).slice(0, 220));
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(300);
  const ok = await f.evaluate(() => { const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null; return !!(sk && sk.contentFrame); }).catch(() => false);
  if (ok) break;
}
await p.waitForTimeout(4000);
const info = await f.evaluate(() => {
  const c = document.getElementById('application-canvas');
  const all = [...document.querySelectorAll('body *')].filter(el => { const s = getComputedStyle(el); return s.filter && s.filter !== 'none' && el.id !== 'application-canvas'; }).slice(0, 5).map(el => el.id || el.className || el.tagName);
  return {
    cls: document.body.className,
    filter: c.style.filter || getComputedStyle(c).filter,
    after: getComputedStyle(document.body, '::after').content,
    before: getComputedStyle(document.body, '::before').content,
    look: window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state() : null,
    postfx: window.__wbPostFx ? { installed: window.__wbPostFx.installed, reason: window.__wbPostFx.reason } : null,
    otherFiltered: all,
  };
});
console.log('INFO', JSON.stringify(info));
await p.screenshot({ path: 'scripts/_tone-soglab.png' });
await b.close();
