import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1920,height:1080} })).newPage();
await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(7000);
const info = await p.evaluate(() => {
  const card = document.querySelector('.sg-card-webp');
  const ov = card && card.querySelector('.sg-card-overlay');
  const title = card && card.querySelector('.sg-card-overlay-title');
  const cs = (e) => e ? { pos: getComputedStyle(e).position, bottom: getComputedStyle(e).bottom, left: getComputedStyle(e).left, right: getComputedStyle(e).right, z: getComputedStyle(e).zIndex, pe: getComputedStyle(e).pointerEvents, bg: getComputedStyle(e).backgroundColor } : null;
  let rules = [];
  for (const sh of document.styleSheets) { try { for (const r of sh.cssRules) { if (r.selectorText && r.selectorText.includes('sg-card-overlay')) rules.push(r.selectorText + ' { ' + r.style.cssText.slice(0,120) + ' }'); } } catch (e) {} }
  return {
    cardCls: card && card.className, cardRect: card && card.getBoundingClientRect().toJSON(), cardPos: card && getComputedStyle(card).position, cardH: card && getComputedStyle(card).height,
    ovCls: ov && ov.className, ov: cs(ov), ovRect: ov && ov.getBoundingClientRect().toJSON(), ovParent: ov && ov.parentElement.className,
    titleRect: title && title.getBoundingClientRect().toJSON(),
    rules: rules.slice(0,6),
    sheets: [...document.styleSheets].map(s=>s.href&&s.href.split('/').pop()).filter(Boolean).slice(0,20),
  };
});
console.log(JSON.stringify(info, null, 1));
await b.close();
