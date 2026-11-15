import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 960 } });
const T0 = () => Date.now() - t0mark.t;
let t0mark = { t: Date.now() };
const mark = () => { t0mark.t = Date.now(); };

page.on('console', (m) => {
  const s = m.text();
  if (/fast-reveal|闩锁|兜底|粗层早揭|粗层就绪|L1 起跑|时间轴标定/i.test(s)) {
    console.log(`  ${String(T0()).padStart(6)}ms ${s.slice(0, 110)}`);
  }
});

async function openCard(keyword) {
  await page.evaluate((kw) => {
    const card = [...document.querySelectorAll('[class*=card]')].filter(c => (c.innerText || '').includes(kw))[0];
    const btn = card && card.querySelector('.sg-card-detail-btn, button');
    (btn || card).click();
  }, keyword);
}
async function waitReveal() {
  const start = Date.now();
  while (Date.now() - start < 90000) {
    const hidden = await page.evaluate(() => {
      const p = document.querySelector('.sg-modal-poster');
      return !p || getComputedStyle(p).opacity === '0';
    }).catch(() => true);
    if (hidden) return T0();
    await page.waitForTimeout(120);
  }
  return -1;
}

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);

console.log('=== 非 LOD（叁月陶艺）===');
mark();
await openCard('叁月陶艺');
const nlReveal = await waitReveal();
console.log(`  → 海报揭示 @ ${nlReveal}ms`);
await page.keyboard.press('Escape');
await page.waitForTimeout(1500);

console.log('=== LOD（国际帆船展厅）===');
mark();
await openCard('国际帆船');
const lodReveal = await waitReveal();
console.log(`  → 海报揭示 @ ${lodReveal}ms`);

await browser.close();
