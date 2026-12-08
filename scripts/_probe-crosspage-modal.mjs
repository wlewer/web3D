import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/supersplat-gallery', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
// 走 SPA 导航回 3D 展厅
await p.getByText('3D 展厅', { exact:true }).first().click();
await p.waitForTimeout(4000);
console.log('url', p.url());
await p.waitForTimeout(2000);
let card = p.locator('.showcase-card').filter({ hasText: '北京十三陵水库纪念碑' }).first();
for (let i=0;i<15 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(6000);
const info = await p.evaluate(() => {
  const v=document.querySelector('.sg-modal-viewer'); const ifr=document.querySelector('.sg-modal-iframe'); const ov=document.querySelector('.sg-modal-overlay');
  const r=(e)=>{const x=e&&e.getBoundingClientRect();return x&&[Math.round(x.x),Math.round(x.y),Math.round(x.width),Math.round(x.height)];};
  return { viewer:r(v), vpos:v&&getComputedStyle(v).position, iframe:r(ifr), overlay:r(ov), ovz:ov&&getComputedStyle(ov).zIndex };
});
console.log('MODAL', JSON.stringify(info));
await p.screenshot({ path:'scripts/_sc-crosspage.png' });
await b.close();
