import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist']});
const p=await (await b.newContext({viewport:{width:1300,height:850}})).newPage();
p.on('console',m=>{const t=m.text();if(/octree-fx|编译|revert/i.test(t))console.log('C',t.slice(0,180));});
await p.goto('http://localhost:5173/showcase',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(3500); await p.mouse.move(650,450);
let card=null; for(let i=0;i<14&&!card;i++){for(const c of await p.locator('.showcase-card').all()){if((await c.innerText()).includes('鹅绒羽绒服')){card=c;break;}} if(!card){await p.mouse.wheel(0,4000);await p.waitForTimeout(1200);}}
await card.click(); await p.waitForSelector('iframe',{timeout:90000});
const f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url())); await p.waitForTimeout(12000);
const out=await f.evaluate(()=>{
  const res={};
  try{ const st=window.__wbOctreeFx&&window.__wbOctreeFx.state&&window.__wbOctreeFx.state(); res.state=st?{patched:st.patched,compiledWithFx:st.compiledWithFx,compiledWithoutFx:st.compiledWithoutFx,compileErrors:st.compileErrors,reverted:st.reverted,fxMats:st.fxMats}:null; }catch(e){res.stateErr=String(e)}
  try{ const inst=window.__wbOctreeInst; res.instKeys=inst?Object.keys(inst).slice(0,30):null; res.instMat=inst&&inst.material?{name:inst.material.name,fx:inst.material.getParameter&&inst.material.getParameter('wbFxOn'),cm:inst.material.getParameter&&inst.material.getParameter('wbColorMix')}:null; }catch(e){res.instErr=String(e)}
  try{ const app=window.__wbGlobal().app; const arr=[]; app.root.findComponents('render').forEach(c=>{ (c.meshInstances||[]).forEach(mi=>{const m=mi.material;if(!m)return;let fx=null,cm=null;try{fx=m.getParameter&&m.getParameter('wbFxOn');cm=m.getParameter&&m.getParameter('wbColorMix')}catch(e){}; if(fx!=null||cm!=null)arr.push({n:m.name,fx,cm});});}); res.mats=arr.slice(0,8); }catch(e){res.matErr=String(e)}
  return res;
});
console.log(JSON.stringify(out).slice(0,1600));
await b.close();
