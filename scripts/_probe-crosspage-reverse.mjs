import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
await p.getByText('官网模型', { exact:true }).first().click();
await p.waitForTimeout(5000);
await p.getByText('3D 展厅', { exact:true }).first().click();
await p.waitForTimeout(4000);
let card = p.locator('.showcase-card').filter({ hasText: '北京十三陵水库纪念碑' }).first();
for (let i=0;i<15 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(6000);
const info = await p.evaluate(() => {
  const vs=[...document.querySelectorAll('.sg-modal-viewer')].map(e=>{const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return {cls:e.className,rect:[Math.round(r.width),Math.round(r.height)],pos:cs.position,disp:cs.display};});
  const ifr=document.querySelector('.sg-modal-iframe'); const r=ifr&&ifr.getBoundingClientRect();
  const ov=document.querySelector('.sg-modal-overlay');
  return { viewers:vs, iframe:r&&[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)], ovz:ov&&getComputedStyle(ov).zIndex };
});
console.log(JSON.stringify(info,null,1));
await p.screenshot({ path:'scripts/_sc-crosspage-reverse.png' });
await b.close();
