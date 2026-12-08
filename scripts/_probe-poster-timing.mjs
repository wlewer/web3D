import { chromium } from 'playwright';
const MODELS = (process.env.MODELS || '雅鹿展台,车八岭吊桥清涧').split(',');
const b = await chromium.launch({ headless:false, args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
for (const name of MODELS){
  const ctx=await b.newContext({viewport:{width:1200,height:800}}); const p=await ctx.newPage();
  const t0=Date.now();
  await p.goto('http://localhost:5173/showcase',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(3500);
  let card=null; for (const c of await p.locator('.showcase-card').all()){ if((await c.innerText().catch(()=>'')).includes(name)){card=c;break;} }
  if(!card){console.log(name,'NO_CARD'); await ctx.close(); continue;}
  await card.click();
  let f=null; for(let i=0;i<300&&!f;i++){ await p.waitForTimeout(100); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
  const tFrame=Date.now();
  let tL1=null, tPosterGone=null, tFirstContent=null;
  for(let i=0;i<300;i++){
    await p.waitForTimeout(100);
    const s = await p.evaluate(()=>{
      const ps=[...document.querySelectorAll('.sg-modal-poster')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0;});
      const gone = ps.length===0 || ps.every(e=>String(e.className).includes('fading')||getComputedStyle(e).opacity==='0');
      return {gone};
    }).catch(()=>({gone:false}));
    if (s.gone && tPosterGone==null) tPosterGone=Date.now();
    if (f){
      const st = await f.evaluate(()=>{
        const ph=(window.__wbPhase||{}).phase;
        const pt=window.__wbPoints&&window.__wbPoints.state?window.__wbPoints.state():null;
        const sk=window.__wbSkeleton&&window.__wbSkeleton.state?window.__wbSkeleton.state():null;
        const oc=window.__wbOctreeFx&&window.__wbOctreeFx.state?window.__wbOctreeFx.state():null;
        return {ph, rev: pt&&pt.revealed, skc: sk&&sk.count, occ: oc&&oc.count, live: oc&&oc.liveSplats};
      }).catch(()=>null);
      if (st){
        if (!tL1 && (st.ph==='L1'||st.ph==='L2'||st.ph==='L3'||st.ph==='L4')) tL1=Date.now();
        const content = (st.rev>5000)||(st.skc>5000)||(st.occ>0)||(st.live>0);
        if (content && !tFirstContent) tFirstContent=Date.now();
      }
    }
    if (tPosterGone && tFirstContent && tL1) break;
  }
  const rel=(t)=>t?((t-tFrame)/1000).toFixed(2):'—';
  console.log(name, `帧出现=${rel(tFrame)}s | 首次内容=${rel(tFirstContent)}s | 首个相位=${rel(tL1)}s | 海报撤=${rel(tPosterGone)}s | 撤海报比内容晚 ${tPosterGone&&tFirstContent?((tPosterGone-tFirstContent)/1000).toFixed(2):'—'}s`);
  await ctx.close();
}
await b.close();
