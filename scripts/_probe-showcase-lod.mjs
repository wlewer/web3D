import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
const logs=[];
p.on('pageerror', e => logs.push('PAGEERROR '+String(e).slice(0,200)));
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
for (let i=0;i<20 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
console.log('card', await card.count());
await card.click();
await p.waitForTimeout(2500);
let f=null;
for (let i=0;i<150 && !f;i++){ await p.waitForTimeout(200); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
console.log('frame', f ? decodeURIComponent(f.url()).slice(0,180) : null);
let last=null;
for (let i=0;i<200;i++){
  await p.waitForTimeout(500);
  last = f ? await f.evaluate(() => { const c=document.getElementById('application-canvas'); const oc=window.__wbOctreeFx&&window.__wbOctreeFx.state?window.__wbOctreeFx.state():null; return { phase: oc&&oc.phase, count: oc&&oc.count, live: oc&&oc.liveSplats, contentFrame: oc&&oc.contentFrame, canvas: c&&[c.width,c.height] }; }).catch(()=>null) : null;
  if (last && last.phase === 'L4' && last.live > 100000) break;
}
const rect = await p.evaluate(() => { const i=document.querySelector('.sg-modal-iframe, iframe'); if(!i) return null; const r=i.getBoundingClientRect(); return [Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)]; });
console.log('IFRAME', JSON.stringify(rect), 'STATE', JSON.stringify(last), 'ERR', JSON.stringify(logs));
await p.screenshot({ path:'scripts/_sc-lod-modal.png' });
await b.close();
