import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist']});
const p=await (await b.newContext({viewport:{width:1300,height:850}})).newPage();
await p.goto('http://localhost:5173/showcase',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(3500); await p.mouse.move(650,450);
let card=null; for(let i=0;i<14&&!card;i++){for(const c of await p.locator('.showcase-card').all()){if((await c.innerText()).includes('丽水世界摄影')){card=c;break;}} if(!card){await p.mouse.wheel(0,4000);await p.waitForTimeout(1200);}}
if(!card){console.log('NO_CARD');process.exit(1);} await card.click(); await p.waitForSelector('iframe',{timeout:90000});
let f=null; for(let i=0;i<40&&!f;i++){f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url())&&/content=/.test(fr.url()))||null; if(!f) await p.waitForTimeout(1000);} if(!f){console.log('NO_FRAME');process.exit(1);} await p.waitForTimeout(45000);
const out=await f.evaluate(async()=>{
  const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
  const g=window.__wbGlobal(); const cm=window.__wbCamMgr&&window.__wbCamMgr();
  g.events.fire('inputEvent','toggleWalk'); await sleep(1200);
  const cam=cm&&cm.camera; if(!cam) return {err:'no-cam'};
  const yaw=cam.angles.y*Math.PI/180; const pos=cam.position;
  const tx=pos.x - Math.sin(yaw)*5, tz=pos.z - Math.cos(yaw)*5;
  const v=pos.clone(); v.x=tx; v.y=pos.y-1.5+0.3; v.z=tz;
  g.events.fire('navigateTo', v, null, 1);
  await sleep(800);
  const dbg=window.__wbPlanWalkPath&&window.__wbPlanWalkPath.debug?window.__wbPlanWalkPath.debug():null;
  const ws=cm.walkSource; const path=ws&&ws._path?ws._path.slice(0,10).map(q=>[+q.x.toFixed(1),+q.z.toFixed(1)]):null;
  const s0={x:+pos.x.toFixed(2),z:+pos.z.toFixed(2)};
  await sleep(3000);
  const s1={x:+pos.x.toFixed(2),z:+pos.z.toFixed(2)};
  return {dbg,pathN:ws&&ws._path?ws._path.length:null,path,moved:+Math.hypot(s1.x-s0.x,s1.z-s0.z).toFixed(2),mode:g.state.cameraMode};
});
console.log(JSON.stringify(out).slice(0,1200)); await b.close();
