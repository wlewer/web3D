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
await p.waitForTimeout(6000);
const rects = await p.evaluate(() => {
  const q = (s) => { const e=document.querySelector(s); if(!e) return null; const r=e.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)}; };
  return { host:q('.sg-rail-host'), rail:q('.gallery-modal-rail'), list:q('.gallery-modal-rail-list'), item:q('.gallery-modal-rail-item'), iframe:q('iframe') };
});
console.log(JSON.stringify(rects));
await p.screenshot({ path:'scripts/_ui-soglab-fixed.png' });
await b.close();
