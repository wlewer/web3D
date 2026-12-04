import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '北京十三陵水库纪念碑' }).first();
for (let i=0;i<15 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(6000);
const info = await p.evaluate(() => {
  const q=(s)=>[...document.querySelectorAll(s)].map(e=>{const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return {cls:String(e.className).slice(0,60),rect:[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)],pos:cs.position,z:cs.zIndex,op:cs.opacity,disp:cs.display};});
  return { viewer:q('.sg-modal-viewer'), poster:q('.sg-modal-poster'), overlay:q('.sg-modal-overlay'), bar:q('.sg-modal-expanded-bar'), iframe:q('.sg-modal-iframe') };
});
console.log(JSON.stringify(info,null,1));
await b.close();
