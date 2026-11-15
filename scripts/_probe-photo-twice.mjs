import { chromium } from 'playwright';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const p=await b.newPage({viewport:{width:800,height:600}});
await p.goto('http://127.0.0.1:5173/showcase',{waitUntil:'domcontentloaded'});
await sleep(3000);
await p.evaluate(()=>{const cs=[...document.querySelectorAll('.showcase-card')];(cs.find(x=>/上海展览中心/.test(x.textContent))||cs[0]).click();});
let f=null;for(let i=0;i<50;i++){await sleep(1500);const x=p.frames().find(y=>/supersplat-viewer26/.test(y.url()));const ok=x&&await x.evaluate(()=>!!(window.__wbCam&&window.__wbCam())).catch(()=>false);if(ok){f=x;break;}}
await sleep(5000);
const out=await f.evaluate(async()=>{
  const g=window.__wbGlobal(); const before=JSON.stringify(window.__wbCam());
  const r={};
  for(let k=1;k<=2;k++){
    const cap=await window.captureFrame({width:384,height:384,supersample:2});
    const bin=atob(cap.data); const u8=new Uint8Array(bin.length); for(let i=0;i<bin.length;i++)u8[i]=bin.charCodeAt(i);
    const cv=document.createElement('canvas');cv.width=cap.width;cv.height=cap.height;const cx=cv.getContext('2d');
    cx.putImageData(new ImageData(new Uint8ClampedArray(u8.buffer),cap.width,cap.height),0,0);
    const d=cx.getImageData(0,0,cap.width,cap.height).data;let s=0;for(let i=0;i<d.length;i+=4)s+=(d[i]*.299+d[i+1]*.587+d[i+2]*.114);
    r['cap'+k]={bytes:cap.data.length,mean:+(s/(d.length/4)).toFixed(1),rt:!!g.camera.camera.renderTarget};
  }
  r.camSame = before===JSON.stringify(window.__wbCam());
  r.mode = g.state.cameraMode;
  return r;
});
console.log(JSON.stringify(out,null,1));
await b.close();
