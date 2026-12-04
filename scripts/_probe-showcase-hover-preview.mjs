import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
const card = p.locator('.showcase-card').filter({ hasText: '延安黄土山谷' }).first();
const bb = await card.boundingBox();
await p.mouse.move(bb.x + bb.width/2, bb.y + bb.height/2);
await p.waitForTimeout(8000);
const info = await p.evaluate(() => {
  const c=document.querySelector('.showcase-card');
  const ifr=c&&c.querySelector('iframe'); const cv=c&&c.querySelector('canvas'); const r=(e)=>e&&e.getBoundingClientRect();
  return { iframe: ifr&&{src:ifr.src.slice(0,100), rect:r(ifr)&&[Math.round(r(ifr).width),Math.round(r(ifr).height)]}, canvas: cv&&[cv.width,cv.height], poster: c&&getComputedStyle(c).backgroundImage.slice(0,60) };
});
console.log(JSON.stringify(info,null,1));
await p.screenshot({ path:'scripts/_sc-hover.png' });
await b.close();
