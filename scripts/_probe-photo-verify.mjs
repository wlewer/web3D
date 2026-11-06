import { chromium } from 'playwright';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const p=await b.newPage({viewport:{width:1280,height:720}});
await p.goto('http://127.0.0.1:5173/showcase',{waitUntil:'domcontentloaded'});
await sleep(3000);
await p.evaluate(()=>{const cs=[...document.querySelectorAll('.showcase-card')];(cs.find(x=>/上海展览中心/.test(x.textContent))||cs[0]).click();});
let f=null;for(let i=0;i<50;i++){await sleep(1500);const x=p.frames().find(y=>/supersplat-viewer26/.test(y.url()));const ok=x&&await x.evaluate(()=>!!(window.__wbCam&&window.__wbCam())).catch(()=>false);if(ok){f=x;break;}}
await sleep(6000);
const out=await f.evaluate(async()=>{
  const g=window.__wbGlobal();
  const before=JSON.stringify(window.__wbCam());
  const cap=await window.captureFrame({width:768,height:768,supersample:2});
  const after=JSON.stringify(window.__wbCam());
  // 把截到的 RGBA 转 canvas 求平均亮度
  const bin=atob(cap.data); const u8=new Uint8Array(bin.length); for(let i=0;i<bin.length;i++)u8[i]=bin.charCodeAt(i);
  const cv=document.createElement('canvas'); cv.width=cap.width; cv.height=cap.height;
  const cx=cv.getContext('2d'); cx.putImageData(new ImageData(new Uint8ClampedArray(u8.buffer),cap.width,cap.height),0,0);
  const d=cx.getImageData(0,0,cap.width,cap.height).data;
  let s=0,min=255,max=0; for(let i=0;i<d.length;i+=4){const y=d[i]*.299+d[i+1]*.587+d[i+2]*.114;s+=y;if(y<min)min=y;if(y>max)max=y;}
  return {size:[cap.width,cap.height], bytes:cap.data.length, mean:+(s/(d.length/4)).toFixed(1), min:+min.toFixed(0), max:+max.toFixed(0),
    camBefore:before, camAfter:after, camSame: before===after,
    canvasStillRendering:(()=>{try{return !!g.app.renderNextFrame||!g.app.autoRender;}catch(e){return '?'}})()};
});
console.log(JSON.stringify(out,null,1));
await b.close();
