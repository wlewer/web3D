import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
// 只给 viewer iframe 加 wbskel=1（禁用 L4 尘埃），其它参数不动
await p.route('**/supersplat-viewer26/index.html**', (route) => {
  const u = route.request().url();
  const url = u.includes('wbskel=') ? u : u + (u.includes('?') ? '&' : '?') + 'wbskel=1';
  route.continue({ url });
});
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
for (let i=0;i<20 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(2500);
let f=null;
for (let i=0;i<150 && !f;i++){ await p.waitForTimeout(200); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
const t0=Date.now(); let st=null, prev=-1, stable=0;
for (let i=0;i<200;i++){
  await p.waitForTimeout(500);
  st = await f.evaluate(() => { const oc=window.__wbOctreeFx.state(); return { phase:oc.phase, live:oc.liveSplats, skelScale:oc.skelScale, dustPx:oc.dustPx, dustCap:oc.dustCap }; }).catch(()=>null);
  if (i%10===0) console.log(((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(st));
  if (st && st.live === prev) stable++; else stable=0;
  prev = st?st.live:-1;
  if (st && (st.live >= 7900000 || stable >= 6)) break;
}
console.log('FINAL', ((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(st), 'urlWbskel', f.url().includes('wbskel=1'));
await p.screenshot({ path:'scripts/_sc-lod-nodust.png' });
await b.close();
