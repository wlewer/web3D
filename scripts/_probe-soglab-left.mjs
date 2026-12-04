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
const info = await p.evaluate(() => {
  const pick = (x,y) => {
    const el = document.elementFromPoint(x,y); if (!el) return null;
    const chain=[]; let e=el; while(e && chain.length<8){ chain.push({tag:e.tagName,id:e.id,cls:String(e.className||'').slice(0,90),z:getComputedStyle(e).zIndex,pos:getComputedStyle(e).position}); e=e.parentElement; }
    return chain;
  };
  return { left: pick(400,400), mid: pick(600,600), right: pick(1200,400), topbar: pick(200,300) };
});
console.log(JSON.stringify(info, null, 1));
await b.close();
