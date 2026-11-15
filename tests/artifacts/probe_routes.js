const { chromium } = require('playwright');
const path = require('path');
const OUT_DIR = __dirname; // 截图写入本脚本所在目录 tests/artifacts/

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];

  // 收集 console errors 和 page errors
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push('[console] ' + msg.text().slice(0, 200));
  });
  page.on('pageerror', err => {
    errors.push('[pageerror] ' + err.message.slice(0, 200));
  });

  for (const url of ['http://localhost:5173/showcase', 'http://localhost:5173/app/streamed-sog/', 'http://localhost:5173/gallery', 'http://localhost:5173/']) {
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 15000 });
      await page.waitForTimeout(2000);
      const path = page.url();
      const text = await page.evaluate(() => document.body?.innerText?.slice(0, 300) || '');
      console.log(`=== ${url} ===`);
      console.log(`  navigated: ${path}`);
      console.log(`  content: ${text.replace(/\n+/g, ' | ').slice(0, 250)}`);
      const fname = url.replace(/[/:]/g, '_').replace(/^_+/, '');
      await page.screenshot({ path: path.join(OUT_DIR, `probe_${fname}.png`) });
    } catch (e) {
      console.log(`=== ${url} FAILED: ${e.message.slice(0, 200)} ===`);
    }
  }

  if (errors.length) {
    console.log('\n=== Console errors collected ===');
    errors.slice(0, 10).forEach(e => console.log('  ' + e));
  }
  await browser.close();
})();