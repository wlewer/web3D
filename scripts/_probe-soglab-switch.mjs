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
await p.waitForTimeout(5000);
// 点击轨道第 5 项切换
const items = p.locator('.gallery-modal-rail-item');
console.log('rail items', await items.count());
await items.nth(4).click();
await p.waitForTimeout(5000);
const after = await p.evaluate(() => { const h=document.querySelector('.sg-rail-host')?.getBoundingClientRect(); const r=document.querySelector('.gallery-modal-rail')?.getBoundingClientRect(); const i=document.querySelector('iframe')?.getBoundingClientRect(); return {host:h&&[h.x,h.y,h.width,h.height], rail:r&&[r.x,r.y,r.width,r.height], iframe:i&&[i.x,i.y,i.width,i.height], src:document.querySelector('iframe')?.src.slice(0,90)}; });
console.log('AFTER_SWITCH', JSON.stringify(after));
await p.screenshot({ path:'scripts/_ui-soglab-switch.png' });
// 关闭
const close = p.locator('button[title]').filter({ hasText: '✕' }).first();
if (await close.count()) { await close.click(); await p.waitForTimeout(1500); }
console.log('CLOSED', await p.evaluate(() => ({ rail: !!document.querySelector('.gallery-modal-rail'), iframe: !!document.querySelector('iframe'), gridCls: document.querySelector('.sg-grid-webp')?.className })));
await p.screenshot({ path:'scripts/_ui-soglab-closed.png' });
await b.close();
