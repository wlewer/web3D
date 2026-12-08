import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '北京十三陵水库纪念碑' }).first();
for (let i=0;i<15 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(8000);
const before = await p.evaluate(() => {
  const ps=[...document.querySelectorAll('.sg-modal-poster')].map(e=>{const cs=getComputedStyle(e);const img=e.querySelector('img');return {cls:e.className,op:cs.opacity,disp:cs.display,bg:cs.backgroundColor,img: img&&{op:getComputedStyle(img).opacity,vis:getComputedStyle(img).visibility,src:img.src.slice(-40)}};});
  return ps;
});
console.log('POSTERS', JSON.stringify(before,null,1));
// 拖拽画布中心
await p.mouse.move(720,400); await p.mouse.down(); await p.mouse.move(980,400,{steps:10}); await p.mouse.up();
await p.waitForTimeout(1500);
const st = await p.evaluate(() => { const c=document.querySelector('#application-canvas'); const cs=c&&getComputedStyle(c); return { canvas: !!c, pe: cs&&cs.pointerEvents, z: cs&&cs.zIndex }; });
console.log('CANVAS', JSON.stringify(st));
await p.screenshot({ path:'scripts/_sc-after-drag.png' });
await b.close();
