import { chromium } from 'playwright';
const TAG=process.env.TAG||'ladder';
const SCENE=process.env.SCENE||'鹅绒羽绒服';
const b=await chromium.launch({headless:false,args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist']});
const p=await (await b.newContext({viewport:{width:1300,height:850}})).newPage();
await p.goto('http://localhost:5173/showcase',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(3500); await p.mouse.move(650,450);
let card=null; for(let i=0;i<16&&!card;i++){for(const c of await p.locator('.showcase-card').all()){if((await c.innerText()).includes(SCENE)){card=c;break;}} if(!card){await p.mouse.wheel(0,4000);await p.waitForTimeout(1200);}}
if(!card){console.log('NO_CARD');process.exit(1);} await card.click(); await p.waitForSelector('iframe',{timeout:90000});
let f=null;
for(let i=0;i<120&&!f;i++){ await p.waitForTimeout(250); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
if(!f){ console.log('NO_VIEWER_FRAME'); process.exit(1); }
const box=await p.locator('iframe').last().boundingBox();
const clip={x:box.x+2,y:box.y+2,width:box.width-4,height:box.height-4};
const renderN=async(n)=>f.evaluate((N)=>new Promise((res)=>{const app=getApplication();let k=0;const tick=()=>{app.renderNextFrame=true;if(++k<N)requestAnimationFrame(tick);else setTimeout(res,120);};requestAnimationFrame(tick);}),n);
const shot=async(name)=>{await renderN(6);await p.screenshot({path:`scripts/_l1l4-${TAG}-${name}.png`,clip});};
const done={};
for(let i=0;i<400;i++){
  await p.waitForTimeout(120);
  let st=null; try{ st=await f.evaluate(()=>{const s=(window.__wbOctreeFx&&window.__wbOctreeFx.state&&window.__wbOctreeFx.state())||(window.__wbSkeleton&&window.__wbSkeleton.state&&window.__wbSkeleton.state());return s?{phase:s.phase,cm:+Number(s.colorMix||0).toFixed(2),sk:+Number(s.skelScale||0).toFixed(2),pr:+Number(s.progress||0).toFixed(2),pfx:!!(window.__wbPostFx&&window.__wbPostFx.state&&window.__wbPostFx.state().active)}:null;}); }catch{}
  if(!st) continue;
  const ph=st.phase; const key=ph+(ph==='L1'?'':'');
  if(ph==='L1'&&!done.L1){done.L1=1; await shot('L1'); console.log('L1',JSON.stringify(st));}
  if(ph==='L2'&&!done.L2&&st.pr>=0.55){done.L2=1; await shot('L2'); console.log('L2',JSON.stringify(st));}
  if(ph==='L3'&&!done.L3&&st.cm>=0.85){done.L3=1; await shot('L3'); console.log('L3',JSON.stringify(st));}
  if(ph==='L4'&&!done.L4){done.L4=1; await p.waitForTimeout(1200); await shot('L4'); console.log('L4',JSON.stringify(st));}
  if(done.L1&&done.L2&&done.L3&&done.L4) break;
}
if(process.env.LATE){
  await p.waitForTimeout(6000);
  let info=null; try{ info=await f.evaluate(()=>{const d=getApplication().graphicsDevice;const c=document.getElementById('application-canvas');return {dev:d.width+'x'+d.height,canvas:c.width+'x'+c.height,css:c.clientWidth+'x'+c.clientHeight,adapt:window.__wbAdaptive&&window.__wbAdaptive.state?window.__wbAdaptive.state():null,look:window.__wbStageLook&&window.__wbStageLook.state?window.__wbStageLook.state():null,postfx:window.__wbPostFx&&window.__wbPostFx.state?window.__wbPostFx.state():null};}); }catch(e){ info={err:String(e)}; }
  await p.screenshot({path:`scripts/_l1l4-${TAG}-L4late.png`,clip});
  console.log('L4late',JSON.stringify(info));
}
console.log('done',JSON.stringify(done)); await b.close();
