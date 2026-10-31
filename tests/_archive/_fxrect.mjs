import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 720 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
const cards = page.locator('[class*=card]');
const n = await cards.count();
let found = false;
for (let c = 0; c < n && !found; c++) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(400);
  const card = cards.nth(c);
  const btn = card.locator('.sg-card-detail-btn, button').first();
  if (await btn.count()) await btn.click(); else await card.click();
  await page.waitForTimeout(6000);
  found = await page.evaluate(() => !!document.querySelector('iframe')?.contentDocument?.querySelector('#wb-fx-panel'));
}
if (!found) { console.log('未找到高斯模型'); await browser.close(); process.exit(0); }
await page.waitForTimeout(20000);   // 等海报撤走、列出现
const measure = () => page.evaluate(() => {
  const rc = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; };
  const dur = document.querySelector('iframe')?.contentDocument?.querySelector('#wb-fx-dur');
  const orbit = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '环绕 Orbit');
  const col = orbit?.parentElement;
  const d = rc(dur), c2 = rc(col);
  return { dur: d, col: c2, overlap: !!(d && c2 && c2[0] < d[1] && d[1] > c2[0]), top: col?.style.top };
});
console.log('=== 基线（无偏移） ===');
console.log(JSON.stringify(await measure()));
// 注入 49px 偏移：iframe 下移，模拟用户机器的 modal 结构
await page.evaluate(() => {
  const f = document.querySelector('iframe.sg-modal-iframe');
  f.style.marginTop = '49px';
});
await page.waitForTimeout(1800);   // 等 1s 轮询重新定位
console.log('=== 注入 iframe 下移 49px 后（用户场景复现） ===');
console.log(JSON.stringify(await measure()));
await page.screenshot({ path: 'tests/_fx_v6.png' });
await browser.close();
