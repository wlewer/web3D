import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
const logs = [];
p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(m.type()+': '+m.text().slice(0,200)); });
await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(7000);
await p.screenshot({ path:'scripts/_ui-soglab-1-grid.png' });
const grid = await p.evaluate(() => ({
  iframes: [...document.querySelectorAll('iframe')].map(f => ({ src: (f.src||'').slice(0,80), rect: f.getBoundingClientRect().toJSON(), display: getComputedStyle(f).display, z: getComputedStyle(f).zIndex })),
  cards: document.querySelectorAll('[class*="card"]').length,
  bodyCls: document.body.className,
}));
console.log('GRID', JSON.stringify(grid, null, 1));
// hover card and click full preview
const t = p.getByText('北京十三陵水库纪念碑', { exact:true }).first();
const box = await t.boundingBox();
await p.mouse.move(box.x + box.width/2, box.y - 130);
await p.waitForTimeout(1000);
await p.screenshot({ path:'scripts/_ui-soglab-2-hover.png' });
const full = p.getByText('全屏预览').first();
if (await full.count()) { await full.click(); console.log('clicked full'); } else console.log('no full btn');
await p.waitForTimeout(6000);
await p.screenshot({ path:'scripts/_ui-soglab-3-full.png' });
const fullInfo = await p.evaluate(() => ({
  iframes: [...document.querySelectorAll('iframe')].map(f => { const r=f.getBoundingClientRect(); return { src:(f.src||'').slice(0,70), x:Math.round(r.x), y:Math.round(r.y), w:Math.round(r.width), h:Math.round(r.height), display:getComputedStyle(f).display, vis:getComputedStyle(f).visibility, z:getComputedStyle(f).zIndex }; }),
  canvases: [...document.querySelectorAll('canvas')].map(c => { const r=c.getBoundingClientRect(); return { id:c.id, x:Math.round(r.x), y:Math.round(r.y), w:Math.round(r.width), h:Math.round(r.height), z:getComputedStyle(c).zIndex }; }),
  overlays: [...document.querySelectorAll('[class*="modal"],[class*="overlay"],[class*="fullscreen"],[class*="preview"]')].slice(0,12).map(e => ({ cls:e.className.toString().slice(0,80), rect:e.getBoundingClientRect().toJSON(), z:getComputedStyle(e).zIndex, pos:getComputedStyle(e).position })),
}));
console.log('FULL', JSON.stringify(fullInfo, null, 1));
console.log('LOGS', JSON.stringify(logs.slice(-15), null, 1));
await b.close();
