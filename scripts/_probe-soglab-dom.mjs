import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(6000);
const t = p.getByText('北京十三陵水库纪念碑', { exact:true }).first();
const box = await t.boundingBox();
await p.mouse.move(box.x + box.width/2, box.y - 130);
await p.waitForTimeout(900);
// 找该卡范围内的「全屏预览」按钮，点它
const btn = p.getByText('全屏预览').first();
await btn.click();
await p.waitForTimeout(5000);
const info = await p.evaluate(() => {
  const grid = document.querySelector('.sg-grid-webp');
  const kids = grid ? [...grid.children].map((el, i) => {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    const ifr = el.querySelector('iframe');
    const img = el.querySelector('img,canvas,[style*="background-image"]');
    return { i, cls: String(el.className).slice(0,90), vis: cs.visibility, disp: cs.display, rect: [Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)], iframe: ifr ? ifr.src.slice(0,80) : null, txt: (el.textContent||'').trim().slice(0,30) };
  }) : null;
  const exp = document.querySelector('.sg-card-webp-expanded');
  const chain = []; let e = exp; while (e && chain.length < 6) { chain.push(String(e.className).slice(0,90)); e = e.parentElement; }
  const ifr = document.querySelector('iframe');
  const ifrChain = []; e = ifr; while (e && ifrChain.length < 6) { ifrChain.push(String(e.className||e.tagName).slice(0,90)); e = e.parentElement; }
  return { gridCls: grid && grid.className, kids, expChain: chain, ifrChain, expandedIframeRect: ifr ? ifr.getBoundingClientRect().toJSON() : null };
});
console.log(JSON.stringify(info, null, 1));
await p.screenshot({ path:'scripts/_ui-soglab-dom.png' });
await b.close();
