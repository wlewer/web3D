import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
const errs=[]; p.on('pageerror',e=>errs.push(String(e).slice(0,200)));
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '北京十三陵水库纪念碑' }).first();
for (let i=0;i<15 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(6000);
const btns = await p.locator('.sg-modal-engine-btn').allInnerTexts();
console.log('engineBtns', JSON.stringify(btns));
const spark = p.locator('.sg-modal-engine-btn').filter({ hasText: 'Spark' }).first();
console.log('sparkCount', await spark.count());
if (await spark.count()) {
  await spark.click();
  await p.waitForTimeout(12000);
  const info = await p.evaluate(() => {
    const c=document.querySelector('canvas'); const r=c&&c.getBoundingClientRect();
    return { canvas: c && [c.width,c.height,Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)], iframe: !!document.querySelector('.sg-modal-iframe'), poster: document.querySelector('.sg-modal-poster') && getComputedStyle(document.querySelector('.sg-modal-poster')).opacity, loading: document.querySelector('.sg-modal-loading')?.textContent?.slice(0,60) };
  });
  console.log('SPARK', JSON.stringify(info), 'ERR', JSON.stringify(errs));
  await p.screenshot({ path:'scripts/_sc-spark.png' });
}
await b.close();
