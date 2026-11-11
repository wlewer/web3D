import { chromium } from 'playwright';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const p=await b.newPage({viewport:{width:1280,height:720}});
await p.goto('http://127.0.0.1:5173/showcase',{waitUntil:'domcontentloaded'});
await sleep(3000);
await p.evaluate(()=>{const cs=[...document.querySelectorAll('.showcase-card')];(cs.find(x=>/千年处州/.test(x.textContent))||cs[0]).click();});
let f=null;for(let i=0;i<60;i++){await sleep(1500);const x=p.frames().find(y=>/supersplat-viewer26/.test(y.url()));const ok=x&&await x.evaluate(()=>!!(window.__wbCollision&&window.__wbCollision()&&window.__wbWalkTo&&window.__wbCam())).catch(()=>false);if(ok){f=x;break;}}
await sleep(5000);
const res=await f.evaluate(async()=>{
  const g=window.__wbGlobal(); g.state.cameraMode='walk';
  await new Promise(r=>setTimeout(r,600));
  const t0=window.__wbCam().p.slice();
  const track=[];
  window.__wbWalkTo(t0[0]-18, t0[2], t0[1]);   // 横穿 -18m
  for(let i=0;i<24;i++){ await new Promise(r=>setTimeout(r,300)); const c=window.__wbCam(); track.push([+c.p[0].toFixed(2),+c.p[1].toFixed(2),+c.p[2].toFixed(2)]); }
  return {from:t0.map(v=>+v.toFixed(2)), track};
});
console.log('from',JSON.stringify(res.from));
console.log('track',JSON.stringify(res.track));
await b.close();
