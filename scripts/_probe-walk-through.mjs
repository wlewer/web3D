import { chromium } from 'playwright';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const p=await b.newPage({viewport:{width:1280,height:720}});
await p.goto('http://127.0.0.1:5173/showcase',{waitUntil:'domcontentloaded'});
await sleep(3000);
await p.evaluate(()=>{const cs=[...document.querySelectorAll('.showcase-card')];(cs.find(x=>/千年处州/.test(x.textContent))||cs[0]).click();});
let f=null;for(let i=0;i<60;i++){await sleep(1500);const x=p.frames().find(y=>/supersplat-viewer26/.test(y.url()));const ok=x&&await x.evaluate(()=>!!(window.__wbCollision&&window.__wbCollision()&&window.__wbWalkTo&&window.__wbCam())).catch(()=>false);if(ok){f=x;break;}}
if(!f) throw new Error('未就绪');
await sleep(5000);
const out=await f.evaluate(async()=>{
  const g=window.__wbGlobal();
  const res={};
  // 进入行走模式
  g.state.cameraMode='walk';
  await new Promise(r=>setTimeout(r,600));
  res.walkAllowed=g.state.walkAllowed; res.mode=g.state.cameraMode;
  const start=window.__wbCam(); res.start=start.p.map(v=>+v.toFixed(2));
  // A) 往 +X 方向穿出边界 40m
  window.__wbWalkTo(start.p[0]+40, start.p[2], start.p[1]);
  await new Promise(r=>setTimeout(r,6000));
  const a=window.__wbCam(); res.afterOut={p:a.p.map(v=>+v.toFixed(2))};
  // B) 回到起点后横穿大厅（内部点）
  window.__wbWalkTo(start.p[0], start.p[2], start.p[1]);
  await new Promise(r=>setTimeout(r,2000));
  const b0=window.__wbCam();
  window.__wbWalkTo(start.p[0]-15, start.p[2], start.p[1]);
  await new Promise(r=>setTimeout(r,6000));
  const c=window.__wbCam(); res.cross={from:b0.p.map(v=>+v.toFixed(2)),to:c.p.map(v=>+v.toFixed(2))};
  res.walkSourcePos = (()=>{try{const m=window.__wbCamMgr();const s=m.walkSource;return s&&s.position?[+s.position.x.toFixed(2),+s.position.y.toFixed(2),+s.position.z.toFixed(2)]:null;}catch(e){return 'n/a';}})();
  return res;
});
console.log(JSON.stringify(out,null,1));
await p.screenshot({path:'.workbuddy/tmp-probe/coll-walls/walk.png'});
await b.close();
