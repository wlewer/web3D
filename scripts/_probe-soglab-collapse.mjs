import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(6000);
const t = p.getByText('北京十三陵水库纪念碑', { exact:true }).first();
const box = await t.boundingBox();
await p.mouse.move(box.x + box.width/2, box.y - 130);
await p.waitForTimeout(700);
await p.getByText('全屏预览').first().click();
await p.waitForTimeout(2500);
const rect = () => p.evaluate(() => { const h=document.querySelector('.sg-rail-host')?.getBoundingClientRect(); const r=document.querySelector('.gallery-modal-rail')?.getBoundingClientRect(); return { host:h&&[Math.round(h.x),Math.round(h.y),Math.round(h.width),Math.round(h.height)], rail:r&&[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)] }; });
console.log('COLLAPSED', JSON.stringify(await rect()));
await p.screenshot({ path:'scripts/_sog-rail-collapsed.png' });
// hover 折叠条
const h = await p.locator('.sg-rail-host').boundingBox();
await p.mouse.move(h.x + h.width/2, h.y + h.height/2);
await p.waitForTimeout(1000);
console.log('EXPANDED', JSON.stringify(await rect()));
await p.screenshot({ path:'scripts/_sog-rail-expanded.png' });
// 移开鼠标，等自动收起
await p.mouse.move(900, 300);
await p.waitForTimeout(2200);
console.log('AUTO_COLLAPSED', JSON.stringify(await rect()));
await p.screenshot({ path:'scripts/_sog-rail-auto-collapsed.png' });
await b.close();
