/** #20 复现：quad(wb=1) 尘埃 on/off 的可见度（litRatio/meanLuma，封顶模式截图）。用法：node tests/_probe_dust_lit_quad.mjs */
/** #20 只读：quad 路线（webgl=1）尘埃层 on/off 对可见度/帧率的影响 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';
const OUT='D:/HBuilderProjects/web3D/logs/_dust20q'; fs.mkdirSync(OUT,{recursive:true});
const CONTENT='/static-models/converted/%E7%99%BD%E9%B9%87/meta.json'; // 单级 SOG ⇒ quad 路线
const rows=[];
const b=await chromium.launch({channel:'chrome',headless:true,args:['--use-angle=d3d11','--use-gl=angle','--enable-unsafe-swiftshader','--disable-webgpu','--no-sandbox']});
for (const variant of ['dust_on','dust_off']) {
  const p=await b.newPage({viewport:{width:1280,height:800}});
  const logs=[]; p.on('console',m=>logs.push(m.text()));
  const url=`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=${CONTENT}&webgl=1&wb=1&noanim=1&wbpts=${variant==='dust_off'?'0':'1'}`;
  await p.goto(url,{waitUntil:'domcontentloaded',timeout:180000});
  for(let i=0;i<180;i++){ await p.waitForTimeout(1000);
    const ok=await p.evaluate(()=>!!(window.__wbCam&&window.__wbCam().d)).catch(()=>false); if(ok) break; }
  for (const t of [2,6,12]) {
    await p.waitForTimeout(t===2?2000:(t===6?4000:6000));
    const fps=await p.evaluate(async ()=>{ let n=0; const t0=performance.now();
      await new Promise(r=>{ const f=()=>{n++; if(performance.now()-t0<1500) requestAnimationFrame(f); else r();}; requestAnimationFrame(f);});
      return +(n/((performance.now()-t0)/1000)).toFixed(1); });
    const buf=await p.screenshot({timeout:90000}); const png=PNG.sync.read(buf); const d=png.data;
    let lit=0,sum=0; for(let i=0;i<d.length;i+=4){ const m=Math.max(d[i],d[i+1],d[i+2]); if(m>24) lit++; sum+=(d[i]+d[i+1]+d[i+2])/3; }
    const n=d.length/4;
    rows.push({variant,t_sec:t,fps,litRatio:+(lit/n).toFixed(4),meanLuma:+(sum/n).toFixed(1),
      ptsOn:logs.filter(l=>l.includes('POINTS 层')||l.includes('no-centers')||l.includes('mode-src')).slice(0,2)});
    fs.writeFileSync(`${OUT}/shot_${variant}_t${t}.png`,buf);
  }
  await p.close();
}
fs.writeFileSync(`${OUT}/ab.json`,JSON.stringify(rows,null,1));
console.log(JSON.stringify(rows.map(({ptsOn,...r})=>r),null,1));
console.log('--- pts 日志 sample:', JSON.stringify(rows[0].ptsOn));
await b.close();
