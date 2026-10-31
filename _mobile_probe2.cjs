const { chromium } = require('playwright');
const SOFA = 'http://localhost:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fconverted%2F57d65acc-79d3-4837-b61c-b9a05fce4fb1%2Fmeta.json&noui=true&noanim=true&webgl=1&wb=1&camera=%7B%22position%22%3A%5B2.3%2C2%2C6.1%5D%2C%22angles%22%3A%5B-19%2C19%2C0%5D%2C%22distance%22%3A7.17%2C%22fov%22%3A75%2C%22mode%22%3A%22orbit%22%7D';

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  const notes = [];
  page.on('console', m => { const t = m.text(); if (/mobile-guard|上下文|↑|↓/.test(t)) notes.push(t.slice(0, 90)); });

  await page.goto(SOFA, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  // 软渲染只有 ~10FPS，把阈值调低以模拟真机能扛住（否则会（正确地）回落，看不到升档）
  await page.evaluate(() => { if (window.__wbMobileGuard) window.__wbMobileGuard.setMinFps(3); });

  for (let t = 1; t <= 22; t++) {
    await page.waitForTimeout(1000);
    const buf = await page.screenshot();
    const st = await page.evaluate(() => {
      const g = window.__wbMobileGuard || {};
      const ph = window.__wbPhase || {};
      let cv = null;
      try { const c = document.getElementById('application-canvas') || document.querySelector('canvas'); if (c) cv = c.width + 'x' + c.height; } catch (e) {}
      return { guard: g.installed, up: g.upgrades, down: g.downgrades, phase: ph.phase, canvas: cv };
    });
    const black = buf.length < 30000;
    console.log(`t=${String(t).padStart(2)}s bytes=${String(buf.length).padStart(7)} ${black ? '<<<< 黑屏' : ''} ${JSON.stringify(st)}`);
  }
  console.log('--- 守卫日志 ---');
  notes.forEach(n => console.log(' ', n));
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
