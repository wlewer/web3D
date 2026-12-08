import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').filter({ hasText: '北京十三陵水库纪念碑' }).first();
for (let i=0;i<15 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
await p.waitForTimeout(8000);
await p.screenshot({ path:'scripts/_sc-poster-on.png' });
await p.evaluate(() => { document.querySelectorAll('.sg-modal-poster').forEach(e => e.style.display='none'); });
await p.waitForTimeout(800);
await p.screenshot({ path:'scripts/_sc-poster-off.png' });
// 拖拽 iframe 画布，验证 3D 是否活着
await p.mouse.move(720,400); await p.mouse.down(); await p.mouse.move(1000,400,{steps:12}); await p.mouse.up();
await p.waitForTimeout(1200);
await p.screenshot({ path:'scripts/_sc-poster-off-drag.png' });
await b.close();
