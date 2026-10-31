const { chromium } = require('playwright');

const SOFA = 'http://localhost:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fconverted%2F57d65acc-79d3-4837-b61c-b9a05fce4fb1%2Fmeta.json&noui=true&noanim=true&webgl=1&wb=1&camera=%7B%22position%22%3A%5B2.3%2C2%2C6.1%5D%2C%22angles%22%3A%5B-19%2C19%2C0%5D%2C%22distance%22%3A7.17%2C%22fov%22%3A75%2C%22mode%22%3A%22orbit%22%7D';

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },       // iPhone 13 逻辑分辨率
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', m => { const t = m.text(); if (/Failed to compile|undeclared|l-value|ERROR/i.test(t)) errs.push(t.slice(0, 130)); });

  await page.goto(SOFA, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);

  const marks = [3, 6, 9, 13, 18, 24, 32, 42];
  let prev = 0;
  for (const t of marks) {
    await page.waitForTimeout((t - prev) * 1000);
    prev = t;
    const buf = await page.screenshot();
    const st = await page.evaluate(() => {
      try {
        const s = window.__wbReveal.state();
        const sk = window.__wbSkeleton ? window.__wbSkeleton.state() : null;
        return {
          revealK: s.revealK, count: s.count, done: s.done, frames: s.frames, dataReady: s.dataReady,
          phase: sk && sk.phase, tone: sk && +Number(sk.tone).toFixed(2), skel: sk && +Number(sk.skelScale).toFixed(3),
          loop: window.__wbLoop ? window.__wbLoop.forced() : null,
        };
      } catch (e) { return { err: e.message.slice(0, 60) }; }
    });
    // 纯黑画面 PNG 极小；有画面则大
    console.log(`t=${t}s bytes=${String(buf.length).padStart(7)} ${buf.length < 30000 ? '<<<< 疑似黑屏' : '有画面'} | ${JSON.stringify(st)}`);
  }
  console.log('GLSL错误:', errs.length ? errs[0] : '无');
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
