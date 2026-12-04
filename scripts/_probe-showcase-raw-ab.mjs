import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
const logs=[]; p.on('pageerror', e=>logs.push(String(e).slice(0,200)));
await p.goto('http://localhost:5173/showcase?rawpref=1', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
for (let i=0;i<20 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(2500);
let f=null;
for (let i=0;i<150 && !f;i++){ await p.waitForTimeout(200); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
console.log('URL', f?decodeURIComponent(f.url()).slice(0,220):null);
const t0=Date.now(); let st=null;
for (let i=0;i<80;i++){
  await p.waitForTimeout(500);
  st = await f.evaluate(() => { const c=document.getElementById('application-canvas'); const oc=window.__wbOctreeFx&&window.__wbOctreeFx.state?window.__wbOctreeFx.state():null; const pg=window.__wbProgressive; return { oc: oc&&{phase:oc.phase,live:oc.liveSplats}, prog: pg&&{installed:pg.installed,last:pg.lastCount}, canvas:c&&[c.width,c.height] }; }).catch(()=>null);
  if (i%10===0) console.log(((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(st));
  if (i>20 && i%5===0) break;
}
await p.screenshot({ path:'scripts/_sc-raw.png' });
console.log('LOGS', JSON.stringify(logs));
await b.close();
