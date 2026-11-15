// 一次性：给白色高保真样稿出 4 张截图（file:// 直开，不需要后台登录）
import pw from 'playwright-core';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const file = path.resolve('../../docs/04-开发文档/assets/upload-wizard-v2-white.html');
const out = path.resolve('tests/out');
const browser = await pw.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1260, height: 1100 }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
const failed = [];
page.on('pageerror', (e) => failed.push(String(e)));
for (const n of [1, 2, 3, 4]) {
  await page.evaluate((k) => window.__show(k), n);
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(out, `wizard-mockup-white-step${n}.png`), fullPage: true });
}
// 手机竖屏视口也能出图（第 2 步）
await page.evaluate(() => window.__show(2));
await page.locator('#devseg span').nth(1).click();
await page.waitForTimeout(120);
await page.screenshot({ path: path.join(out, 'wizard-mockup-white-step2-portrait.png'), fullPage: true });
console.log(failed.length ? `FAIL pageerror: ${failed.join(' | ')}` : 'PASS 5 shots');
await browser.close();
