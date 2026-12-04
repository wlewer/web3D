import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport:{width:1440,height:860} });
// 1) 取真实 iframe URL
let p = await ctx.newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
for (let i=0;i<20 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(3500);
const src = await p.evaluate(() => document.querySelector('.sg-modal-iframe, iframe')?.src || '');
console.log('SRC', src.slice(0,300));
await p.close();
for (const [tag, suffix] of [['base',''],['nodust','&wbskel=1']]) {
  const q = await ctx.newPage();
  await q.goto(src + suffix, { waitUntil:'domcontentloaded' });
  let st=null, prev=-1, stable=0;
  const t0=Date.now();
  for (let i=0;i<220;i++){
    await q.waitForTimeout(500);
    st = await q.evaluate(() => { const oc=window.__wbOctreeFx&&window.__wbOctreeFx.state?window.__wbOctreeFx.state():null; return oc?{phase:oc.phase, live:oc.liveSplats, skel:oc.skelScale, dustCap:oc.dustCap}:null; }).catch(()=>null);
    if (i%12===0) console.log(tag, ((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(st));
    if (st && st.live===prev) stable++; else stable=0;
    prev = st?st.live:-1;
    if (st && (st.live>=7900000 || stable>=8)) break;
  }
  console.log(tag,'FINAL',JSON.stringify(st));
  await q.screenshot({ path:`scripts/_sc-dust-${tag}.png` });
  await q.close();
}
await b.close();
