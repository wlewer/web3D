import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
for (const vp of [{width:1440,height:860},{width:1920,height:1080}]) {
  const p = await (await b.newContext({ viewport: vp })).newPage();
  await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
  await p.waitForTimeout(7000);
  const info = await p.evaluate(() => {
    const card = document.querySelector('.sg-card-webp'); const ov = card && card.querySelector('.sg-card-overlay'); const t = card && card.querySelector('.sg-card-overlay-title');
    const r = (e) => e && e.getBoundingClientRect();
    return { card: r(card) && [Math.round(r(card).x),Math.round(r(card).y),Math.round(r(card).width),Math.round(r(card).height)], cardPos: card && getComputedStyle(card).position, ovPos: ov && getComputedStyle(ov).position, ov: r(ov) && [Math.round(r(ov).x),Math.round(r(ov).y),Math.round(r(ov).width),Math.round(r(ov).height)], title: t && [Math.round(r(t).x),Math.round(r(t).y),Math.round(r(t).width),Math.round(r(t).height)] };
  });
  console.log(vp.width, JSON.stringify(info));
  // hover card 2 to show fullscreen button inside
  const card2 = p.locator('.sg-card-webp').nth(1); const bb = await card2.boundingBox();
  await p.mouse.move(bb.x + bb.width/2, bb.y + bb.height/2); await p.waitForTimeout(700);
  const btn = await p.evaluate(() => { const el=document.querySelector('.sg-card-detail-btn'); if(!el) return null; const r=el.getBoundingClientRect(); const c=document.querySelector('.sg-card-webp').getBoundingClientRect(); return { btn:[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)], inside: r.bottom <= c.bottom + 1 }; });
  console.log(vp.width,'BTN', JSON.stringify(btn));
  await p.screenshot({ path:`scripts/_ui-soglab-overlay-${vp.width}.png` });
  await p.close();
}
await b.close();
