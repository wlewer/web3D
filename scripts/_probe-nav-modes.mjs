/** 回归：walk/fly 单击仍走 navigateTo（本次拾取改动不得影响） */
import { chromium } from 'playwright';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const p=await b.newPage({viewport:{width:1280,height:720}});
await p.goto('http://127.0.0.1:5173/showcase',{waitUntil:'domcontentloaded'});
await sleep(3000);
await p.evaluate(()=>{const cs=[...document.querySelectorAll('.showcase-card')];(cs.find(x=>/千年处州/.test(x.textContent))||cs[0]).click();});
let f=null;for(let i=0;i<60;i++){await sleep(1500);const x=p.frames().find(y=>/supersplat-viewer26/.test(y.url()));const ok=x&&await x.evaluate(()=>!!(window.__wbCam&&window.__wbCam())).catch(()=>false);if(ok){f=x;break;}}
await sleep(8000);
const off=await p.evaluate(()=>{const r=document.querySelector('iframe').getBoundingClientRect();return{left:r.left,top:r.top};});
const run=async(mode)=>{
  await f.evaluate((m)=>{const g=window.__wbGlobal(); window.__probeLog=[]; if(!g.__hooked){g.__hooked=true;const o=g.events.fire.bind(g.events);g.events.fire=(n,...a)=>{if(/^(navigateTo|pick|orbitTarget:set|cameraMode:changed)$/.test(n))window.__probeLog.push(n);return o(n,...a);};} g.state.cameraMode=m;},mode);
  await sleep(800);
  const X=off.left+640, Y=off.top+520;
  await p.mouse.move(X,Y); await p.mouse.down(); await sleep(40); await p.mouse.up();
  await sleep(1200);
  const r=await f.evaluate(()=>({log:window.__probeLog.slice(), mode:window.__wbGlobal().state.cameraMode, walkAllowed:window.__wbGlobal().state.walkAllowed}));
  console.log(mode,'->',JSON.stringify(r));
};
await run('walk');
await run('fly');
await b.close();
