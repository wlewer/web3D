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
const t0=Date.now(); let st=null;
for (let i=0;i<180;i++){
  await p.waitForTimeout(500);
  st = f ? await f.evaluate(() => { const c=document.getElementById('application-canvas'); const oc=window.__wbOctreeFx&&window.__wbOctreeFx.state?window.__wbOctreeFx.state():null; return { phase: oc&&oc.phase, count: oc&&oc.count, live: oc&&oc.liveSplats, contentFrame: oc&&oc.contentFrame, canvas: c&&[c.width,c.height] }; }).catch(()=>null) : null;
  if (i%10===0) console.log(((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(st));
  if (st && st.live >= 7500000) break;
}
console.log('FINAL', ((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(st));
// 读整页画布亮度（采样 iframe 内 canvas via toDataURL 同源不可取；用元素截图）
await p.screenshot({ path:'scripts/_sc-lod-final.png' });
await b.close();
