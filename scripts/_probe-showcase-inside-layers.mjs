import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
for (let i=0;i<20 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(2500);
let f=null;
for (let i=0;i<150 && !f;i++){ await p.waitForTimeout(200); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
await p.waitForTimeout(30000);
const info = await f.evaluate(() => {
  const keys = Object.keys(window).filter(k => /^__wb|wb[A-Z]/.test(k));
  const st = {};
  for (const k of keys) { try { const o=window[k]; if (o && typeof o.state === 'function') st[k]=o.state(); else if (o && typeof o==='object') st[k]=Object.keys(o).slice(0,10); } catch(e){} }
  const canvases=[...document.querySelectorAll('canvas')].map((c,i)=>{const cs=getComputedStyle(c);const r=c.getBoundingClientRect();return {i,id:c.id,cls:String(c.className).slice(0,40),opacity:cs.opacity,display:cs.display,z:cs.zIndex,rect:[Math.round(r.width),Math.round(r.height)]};});
  const els=[...document.querySelectorAll('[style*="opacity"],[class*="dust"],[class*="fill"],[class*="points"],[class*="skeleton"],[class*="layer"]')].slice(0,20).map(e=>({tag:e.tagName,cls:String(e.className).slice(0,50),op:getComputedStyle(e).opacity,disp:getComputedStyle(e).display}));
  return { keys, st: JSON.parse(JSON.stringify(st)), canvases, els, bodyCls: document.body.className };
}).catch(e=>({err:String(e)}));
console.log(JSON.stringify(info,null,1));
await b.close();
