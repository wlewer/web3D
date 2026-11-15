const { chromium } = require('playwright');
const path = require('path');

const outDir = 'D:/HBuilderProjects/web3D/mobile-apps/capacitor-app/debug-screenshots';

const urls = [
  { name: 'viewer-ply', url: 'http://127.0.0.1:8080/viewer.html?content=./models/butterfly.ply&webgl=1&v=2' },
  { name: 'mesh-obj-detail', url: 'http://127.0.0.1:8080/mesh-viewer.html?content=./models/cube.obj&v=2' },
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
    const networkLogs = [];
    page.on('console', msg => console.log(item.name, `[${msg.type()}]`, msg.text()));
    page.on('pageerror', err => console.log(item.name, '[pageerror]', err.message));
    page.on('response', resp => {
      if (resp.status() >= 400) {
        const text = `[network ${resp.status()}] ${resp.url()}`;
        networkLogs.push(text);
        console.log(item.name, text);
      }
    });

    try {
      await page.goto(item.url, { waitUntil: 'networkidle', timeout: 30000 });
      await page.waitForTimeout(8000);
      await page.screenshot({ path: path.join(outDir, `${item.name}.png`), fullPage: false });
    } catch (e) {
      console.log(item.name, '[goto error]', e.message);
    }

    require('fs').writeFileSync(path.join(outDir, `${item.name}-network.json`), JSON.stringify(networkLogs, null, 2));
    await context.close();
  }

  await browser.close();
})();
