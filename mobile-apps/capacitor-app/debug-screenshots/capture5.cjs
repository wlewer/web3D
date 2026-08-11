const { chromium } = require('playwright');
const path = require('path');

const outDir = 'D:/HBuilderProjects/web3D/mobile-apps/capacitor-app/debug-screenshots';

const urls = [
  { name: 'viewer-fourmodels', url: 'http://127.0.0.1:8080/viewer.html?content=./models/four-models.ply&webgl=1&v=20260810b', wait: 10000 },
  { name: 'viewer-burger', url: 'http://127.0.0.1:8080/viewer.html?content=./models/burger.ply&webgl=1&v=20260810b', wait: 10000 },
  { name: 'gallery-final', url: 'http://127.0.0.1:8080/index.html?v=20260810b', wait: 3000 },
];

(async () => {
  const browser = await chromium.launch({ headless: true });

  for (const item of urls) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    page.on('console', msg => console.log(item.name, `[${msg.type()}]`, msg.text()));
    page.on('pageerror', err => console.log(item.name, '[pageerror]', err.message));

    try {
      await page.goto(item.url, { waitUntil: 'networkidle', timeout: 30000 });
      await page.waitForTimeout(item.wait || 6000);
      await page.screenshot({ path: path.join(outDir, `${item.name}.png`), fullPage: false });
    } catch (e) {
      console.log(item.name, '[goto error]', e.message);
    }
    await context.close();
  }

  await browser.close();
})();
