/** 还原探针改动：把「海报 7」的世界 X 锚点写回拖动前的 16.3805（自动保存会落库） */
import { chromium } from 'playwright';
const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const ID = 'pnl-mvnzuult-002loy';
const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) { await page.waitForTimeout(500); if (!page.url().includes('/admin/login')) break; }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) { await page.waitForTimeout(1000); if (logs.some((l) => l.includes('真高斯渐现完成'))) break; }
await page.waitForTimeout(4000);

console.log('BEFORE', JSON.stringify(await page.evaluate((pid) => window.__scGizmo?.panelAnchor?.(pid), ID)));
await page.locator('.sc-objitem__main', { hasText: '海报 7' }).first().click({ timeout: 8000 });
await page.waitForTimeout(800);
const x = page.locator('.sc-col--right').getByLabel('位置 X').first();
await x.click({ clickCount: 3, timeout: 8000 });
await x.press('Control+a');
await x.fill('16.3805');
await x.press('Enter');
await page.waitForTimeout(2500);
console.log('AFTER', JSON.stringify(await page.evaluate((pid) => window.__scGizmo?.panelAnchor?.(pid), ID)));
console.log('SAVE', await page.evaluate(() => {
  const t = document.querySelector('.sc-savestate, .sc-savebar');
  return t ? t.textContent?.trim().slice(0, 80) : null;
}));
await browser.close();
