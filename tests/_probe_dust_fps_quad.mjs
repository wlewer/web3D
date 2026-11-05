/** #20 复现：quad(wb=1) 尘埃 on/off 的真实帧率（--disable-gpu-vsync）。用法：node tests/_probe_dust_fps_quad.mjs */
/** #20：quad(wb=1) 尘埃 on/off 的**真实帧率**（解除 vsync，不截图） */
import { chromium } from 'playwright';
const C='/static-models/converted/%E7%99%BD%E9%B9%87/meta.json';
const b=await chromium.launch({channel:'chrome',headless:true,args:['--use-angle=d3d11','--use-gl=angle','--enable-unsafe-swiftshader','--disable-webgpu','--no-sandbox','--disable-gpu-vsync','--disable-frame-rate-limit']});
const out=[];
for (const v of ['pts_on','pts_off']) {
  const p=await b.newPage({viewport:{width:1000,height:700}});
  const logs=[]; p.on('console',m=>logs.push(m.text()));
  await p.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=${encodeURIComponent(C)}&webgl=1&wb=1&noanim=1&wbpts=${v==='pts_off'?'0':'1'}`,{waitUntil:'domcontentloaded',timeout:180000});
  for(let i=0;i<180;i++){ await p.waitForTimeout(1000);
    if(await p.evaluate(()=>!!(window.__wbCam&&window.__wbCam().d)).catch(()=>false)) break; }
  const fps=[];
  for (const t of [2,5,9]) {
    await p.waitForTimeout(t===2?2000:(t===5?3000:4000));
    fps.push(await p.evaluate(async ()=>{ let n=0; const t0=performance.now();
      await new Promise(r=>{ const f=()=>{n++; if(performance.now()-t0<2000) requestAnimationFrame(f); else r();}; requestAnimationFrame(f);});
      return +(n/((performance.now()-t0)/1000)).toFixed(1); }));
  }
  const ptsLogs=logs.filter(l=>/wb:points/.test(l)).slice(0,4).map(s=>s.slice(0,100));
  out.push({v,fps,t2:fps[0],t5:fps[1],t9:fps[2],ptsLogs});
  console.log(JSON.stringify({v,fps}));
  await p.close();
}

import fs from 'node:fs';
fs.writeFileSync('D:/HBuilderProjects/web3D/logs/_dust20q2/fps.json',JSON.stringify(out,null,1));
await b.close();
