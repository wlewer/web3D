import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
for (let i=0;i<20 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(2500);
let f=null;
for (let i=0;i<150 && !f;i++){ await p.waitForTimeout(200); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
const t0=Date.now(); let st=null, stable=0, prev=-1;
for (let i=0;i<240;i++){
  await p.waitForTimeout(500);
  st = await f.evaluate(() => { const oc=window.__wbOctreeFx.state(); return { phase:oc.phase, count:oc.count, live:oc.liveSplats, done:oc._doneN, expect:oc._coarseExpect, streamBusy:oc.streamBusy, liveM:+(oc.liveSplats/1e6).toFixed(2) }; }).catch(()=>null);
  if (i%8===0) console.log(((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(st));
  if (st && st.live === prev && !st.streamBusy) stable++; else stable=0;
  prev = st ? st.live : -1;
  if (st && (st.live >= 7900000 || stable >= 6)) break;
}
console.log('STOP', ((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(st));
await p.screenshot({ path:'scripts/_sc-lod-stable.png' });
await b.close();
