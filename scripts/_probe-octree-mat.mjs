import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist']});
const p=await (await b.newContext({viewport:{width:1300,height:850}})).newPage();
await p.goto('http://localhost:5173/showcase',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(3500); await p.mouse.move(650,450);
let card=null; for(let i=0;i<14&&!card;i++){for(const c of await p.locator('.showcase-card').all()){if((await c.innerText()).includes('鹅绒羽绒服')){card=c;break;}} if(!card){await p.mouse.wheel(0,4000);await p.waitForTimeout(1200);}}
await card.click(); await p.waitForSelector('iframe',{timeout:90000});
const f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url())); await p.waitForTimeout(12000);
const out=await f.evaluate(()=>{
  const inst=window.__wbOctreeInst; const seen=new Set(); const mats=[];
  const visit=(o,path,depth)=>{ if(!o||depth>5||seen.has(o))return; seen.add(o);
    if(o.material&&o.material.getParameter){const m=o.material; let fx=null,cm=null,tone=null; try{fx=m.getParameter('wbFxOn');cm=m.getParameter('wbColorMix');tone=m.getParameter('wbTone')}catch(e){}; mats.push({path,fx,cm,tone,name:m.name});}
    if(Array.isArray(o)){o.slice(0,5).forEach((v,i)=>visit(v,path+'['+i+']',depth+1));}
    else if(typeof o==='object'){for(const k of Object.keys(o)){ if(/^[a-z]/.test(k)||/render|mat|octree|lod|inst/i.test(k)){ try{visit(o[k],path+'.'+k,depth+1)}catch(e){} } }}
  };
  try{visit(inst,'inst',0);}catch(e){}
  return {mats:mats.slice(0,10), state:window.__wbOctreeFx&&window.__wbOctreeFx.state()?{phase:window.__wbOctreeFx.state().phase,cm:window.__wbOctreeFx.state().colorMix}:null};
});
console.log(JSON.stringify(out).slice(0,2000)); await b.close();
