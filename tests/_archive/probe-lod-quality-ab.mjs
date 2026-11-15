import { chromium } from 'playwright';
const BASE = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html';
const ORIG = '/static-models/supersplat/70d702d0/lod-meta.json';
const HQ2  = '/static-models/supersplat/70d702d0-hq2/lod-meta.json';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });

function decodeRGBA(b64){const buf=Buffer.from(b64,'base64');return new Uint8Array(buf.buffer,buf.byteOffset,buf.byteLength);}
function grayLapVar(rgba,w,h){const g=new Float32Array(w*h);for(let i=0;i<w*h;i++)g[i]=0.299*rgba[i*4]+0.587*rgba[i*4+1]+0.114*rgba[i*4+2];let s=0,s2=0,n=0;for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){const i=y*w+x;const lap=g[i-1]+g[i+1]+g[i-w]+g[i+w]-4*g[i];s+=lap;s2+=lap*lap;n++;}const m=s/n;return s2/n-m*m;}
function meanLum(rgba,w,h){let s=0;for(let i=0;i<w*h;i++)s+=0.299*rgba[i*4]+0.587*rgba[i*4+1]+0.114*rgba[i*4+2];return s/(w*h);}
async function loadWait(page,url){await page.goto(url,{waitUntil:'domcontentloaded'});for(let i=0;i<60;i++){const ok=await page.evaluate(()=>{const f=window.__wbOctreeFx?.state?.();return f&&f.count>0&&f.progress>=1&&(f.pendingNow||0)===0;});if(ok)return;await page.waitForTimeout(1000);}}
async function shot(page){const c=await page.evaluate(()=>window.captureFrame({width:512,height:512}));const rgba=decodeRGBA(c.data);return{var:grayLapVar(rgba,512,512),lum:meanLum(rgba,512,512)};}
async function zoomUntil(page,target,max){await page.mouse.move(600,360);await page.mouse.click(600,360);for(let k=0;k<max;k++){const d=await page.evaluate(()=>window.getCameraState().distance);if(d<=target)break;await page.mouse.wheel(0,-150);await page.waitForTimeout(120);}await page.waitForTimeout(1500);}

const page = await b.newPage({ viewport: { width: 1200, height: 720 } });
for (const [name,url] of [['ORIG(effort4)','ORIG'],['HQ2(effort8)','HQ2']]) {
  const u = name.startsWith('ORIG') ? ORIG : HQ2;
  await loadWait(page, `${BASE}?content=${encodeURIComponent(u)}&noui=1&wb=1&debug=1`);
  const d0 = await page.evaluate(() => window.getCameraState().distance);
  await zoomUntil(page, 13, 20);
  const d1 = await page.evaluate(() => window.getCameraState().distance);
  const s = await shot(page);
  const st = await page.evaluate(()=>{const f=window.__wbOctreeFx?.state?.();return f?{p:+f.progress.toFixed(2),count:f.count,pend:f.pendingNow}:null;});
  console.log(`[${name}] home=${d0.toFixed(1)} near=${d1.toFixed(1)} var=${s.var.toFixed(1)} lum=${s.lum.toFixed(1)} state=${JSON.stringify(st)}`);
}
await b.close();
