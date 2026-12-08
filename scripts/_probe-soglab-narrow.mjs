import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
for (const vp of [{width:800,height:900},{width:1024,height:768}]) {
  const p = await (await b.newContext({ viewport: vp })).newPage();
  await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
  await p.waitForTimeout(6000);
  const t = p.getByText('北京十三陵水库纪念碑', { exact:true }).first();
  const box = await t.boundingBox();
  await p.mouse.move(box.x + box.width/2, box.y - 100);
  await p.waitForTimeout(600);
  const btn = p.getByText('全屏预览').first();
  if (await btn.count()) await btn.click();
  await p.waitForTimeout(5000);
  const info = await p.evaluate(() => { const h=document.querySelector('.sg-rail-host')?.getBoundingClientRect(); const r=document.querySelector('.gallery-modal-rail')?.getBoundingClientRect(); return { host:h&&[Math.round(h.x),Math.round(h.y),Math.round(h.width),Math.round(h.height)], rail:r&&[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)], media: matchMedia('(max-width:900px)').matches }; });
  console.log(vp.width, JSON.stringify(info));
  await p.screenshot({ path:`scripts/_ui-soglab-full-${vp.width}.png` });
  await p.close();
}
await b.close();
