import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1920,height:1080} })).newPage();
const bad=[];
p.on('response', r => { const u=r.url(); if (r.status()>=400) bad.push(r.status()+' '+decodeURIComponent(u).slice(0,140)); });
await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(9000);
const cards = await p.evaluate(() => [...document.querySelectorAll('.sg-card-webp')].slice(0,12).map(el => {
  const img = el.querySelector('img'); const r=el.getBoundingClientRect();
  const bg = getComputedStyle(el).backgroundImage;
  return { cls: el.className, vis: getComputedStyle(el).visibility, img: img && { src: img.src.slice(-60), w: img.naturalWidth, h: img.naturalHeight, complete: img.complete }, bg: bg.slice(0,40), rect:[Math.round(r.x),Math.round(r.y)] };
}));
console.log('CARDS', JSON.stringify(cards, null, 1));
console.log('BAD', JSON.stringify(bad.slice(0,20), null, 1));
await b.close();
