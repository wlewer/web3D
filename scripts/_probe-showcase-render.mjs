import { chromium } from 'playwright';
/**
 * /showcase 打开模型回归：iframe 必须全屏、海报必须揭、引擎必须出 L4 内容。
 * 覆盖 2026-11-22 事故：整包引入 SG CSS → .sg-modal-viewer 变 relative → iframe 0 高、海报不揭。
 */
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
const errs=[]; p.on('pageerror', e=>errs.push(String(e).slice(0,200)));
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '北京十三陵水库纪念碑' }).first();
for (let i=0;i<20 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(2500);
let f=null;
for (let i=0;i<120 && !f;i++){ await p.waitForTimeout(200); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
const t0=Date.now();
let posterLifted=false, iframeRect=null, inside=null;
for (let i=0;i<80;i++){
  await p.waitForTimeout(500);
  const m = await p.evaluate(() => {
    const ifr=document.querySelector('.sg-modal-iframe');
    const r=ifr&&ifr.getBoundingClientRect();
    const posters=[...document.querySelectorAll('.sg-modal-poster')].filter(e=>{const x=e.getBoundingClientRect();return x.width>0 && x.height>0;});
    return { iframe: r&&[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)], posters: posters.map(e=>({cls:e.className, op:getComputedStyle(e).opacity})) };
  });
  iframeRect = m.iframe;
  posterLifted = m.posters.length===0 || m.posters.every(x=>String(x.cls).includes('fading') || x.op==='0');
  inside = f ? await f.evaluate(() => { const sk=window.__wbSkeleton&&window.__wbSkeleton.state?window.__wbSkeleton.state():null; const oc=window.__wbOctreeFx&&window.__wbOctreeFx.state?window.__wbOctreeFx.state():null; return { skel: sk&&{phase:sk.phase,count:sk.count,frame:sk.contentFrame}, oct: oc&&{phase:oc.phase,count:oc.count,live:oc.liveSplats} }; }).catch(()=>null) : null;
  if (i%6===0) console.log(((Date.now()-t0)/1000).toFixed(0)+'s', JSON.stringify(m), JSON.stringify(inside));
  if (posterLifted && iframeRect && iframeRect[3] > 100 && inside) break;
}
const ok = !!(posterLifted && iframeRect && iframeRect[3] > 100 && inside && ((inside.skel&&inside.skel.count>0) || (inside.oct&&inside.oct.count>0)));
console.log(ok?'PASS':'FAIL', 'posterLifted='+posterLifted, 'iframe='+JSON.stringify(iframeRect), 'inside='+JSON.stringify(inside), 'errs='+JSON.stringify(errs));
await p.screenshot({ path:'scripts/_sc-render-final.png' });
await b.close();
process.exit(ok?0:1);
