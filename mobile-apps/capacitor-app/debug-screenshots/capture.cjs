const { chromium } = require('playwright');
const path = require('path');

const outDir = 'D:/HBuilderProjects/web3D/mobile-apps/capacitor-app/debug-screenshots';

const urls = [
  { name: 'viewer-streaming', url: 'http://127.0.0.1:8080/viewer.html?content=./models/streaming/four-models/meta.json&webgl=1&v=2' },
  { name: 'spark-ply', url: 'http://127.0.0.1:8080/spark-viewer.html?content=./models/butterfly.ply&v=2' },
  { name: 'mesh-glb', url: 'http://127.0.0.1:8080/mesh-viewer.html?content=./models/demo.glb&v=2' },
  { name: 'mesh-obj', url: 'http://127.0.0.1:8080/mesh-viewer.html?content=./models/cube.obj&v=2' },
];

(async () => {
  const browser = await chromium.launch({ headless: true });
  const results = [];

  for (const item of urls) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const logs = [];
    page.on('console', msg => {
      const text = `[${msg.type()}] ${msg.text()}`;
      logs.push(text);
      console.log(item.name, text);
    });
    page.on('pageerror', err => {
      const text = `[pageerror] ${err.message}`;
      logs.push(text);
      console.log(item.name, text);
    });

    try {
      await page.goto(item.url, { waitUntil: 'networkidle', timeout: 30000 });
      await page.waitForTimeout(5000);
      await page.screenshot({ path: path.join(outDir, `${item.name}.png`), fullPage: false });
      const title = await page.title().catch(() => '');
      results.push({ name: item.name, title, errors: logs.filter(l => l.includes('error') || l.includes('Error') || l.includes('pageerror')) });
    } catch (e) {
      results.push({ name: item.name, title: '', errors: [`[goto error] ${e.message}`] });
    }
    await context.close();
  }

  await browser.close();

  require('fs').writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  console.log('\n=== SUMMARY ===');
  for (const r of results) {
    console.log(`\n${r.name}: ${r.title || '(no title)'}`);
    for (const e of r.errors) console.log('  ' + e);
  }
})();
