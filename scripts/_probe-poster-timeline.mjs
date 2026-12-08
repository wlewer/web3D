import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '北京十三陵水库纪念碑' }).first();
for (let i=0;i<15 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
let f=null;
for (let i=0;i<100 && !f;i++){ await p.waitForTimeout(200); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
const t0=Date.now();
for (let i=0;i<14;i++){
  await p.waitForTimeout(2500);
  const info = await p.evaluate(() => {
    const ps=[...document.querySelectorAll('.sg-modal-poster')].filter(e=>e.getBoundingClientRect().width>0);
    const el=ps[0]; const cs=el&&getComputedStyle(el);
    return { posters: ps.length, cls: el&&el.className, op: cs&&cs.opacity, disp: cs&&cs.display };
  });
  const st = f ? await f.evaluate(() => { const sk=window.__wbSkeleton&&window.__wbSkeleton.state?window.__wbSkeleton.state():null; const ph=window.__wbPhase; const pt=window.__wbPoints; const liv=window.__wbLiveSplats; return { phase:sk&&sk.phase, count:sk&&sk.count, frame:sk&&sk.contentFrame, installed:sk&&sk.installed, revealK: ph&&ph.revealK, points: pt&&{dead:pt.dead,reason:pt.reason,alpha:pt.alpha}, live: liv }; }).catch(()=>null) : null;
  console.log(((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(info), JSON.stringify(st));
  if (info.posters===0) break;
}
await p.screenshot({ path:'scripts/_sc-poster-timeline.png' });
await b.close();
