import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
for (let i=0;i<20 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(25000);
const info = await p.evaluate(() => {
  const out=[];
  document.querySelectorAll('canvas').forEach((c,i)=>{
    const r=c.getBoundingClientRect(); const cs=getComputedStyle(c);
    out.push({ i, id:c.id, cls:String(c.className).slice(0,60), rect:[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)], opacity:cs.opacity, display:cs.display, z:cs.zIndex, pe:cs.pointerEvents, parent:String(c.parentElement&&c.parentElement.className).slice(0,60) });
  });
  return out;
});
console.log('CANVASES', JSON.stringify(info, null, 1));
await p.screenshot({ path:'scripts/_sc-overlay-before.png' });
// 隐藏所有非 iframe 的父页 canvas
await p.evaluate(() => { document.querySelectorAll('canvas').forEach(c => { if (c.closest('iframe')) return; c.style.display='none'; }); });
await p.waitForTimeout(800);
await p.screenshot({ path:'scripts/_sc-overlay-after.png' });
await b.close();
