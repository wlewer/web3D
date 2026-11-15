const { chromium } = require('playwright');

const MODEL = process.argv[2] || './models/burger.ply';
const URL = `http://localhost:8080/viewer.html?content=${encodeURIComponent(MODEL)}&wb=1`;

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  const marks = [];
  page.on('console', m => {
    const t = m.text();
    if (/wb:|首帧|poster|海报|上下文|升档|↑|↓/.test(t)) marks.push(`${(Date.now() - t0).toString().padStart(5)}ms ${t.slice(0, 96)}`);
  });
  const t0 = Date.now();
  await page.goto(URL, { waitUntil: 'domcontentloaded' });

  // 埋一个帧时长监视器（在页面里）：>250ms 视为长帧/卡死
  await page.evaluate(() => {
    window.__wbLong = [];
    let last = performance.now();
    (function tick() {
      const now = performance.now();
      const dt = now - last; last = now;
      if (dt > 250) window.__wbLong.push(Math.round(dt));
      requestAnimationFrame(tick);
    })();
  });

  const snap = async (label) => {
    const info = await page.evaluate(() => {
      const q = window.__wbPerfQ || {};
      const ph = window.__wbPhase || {};
      const rv = window.__wbReveal && window.__wbReveal.state ? window.__wbReveal.state() : null;
      let canvas = null;
      try { const c = document.getElementById('application-canvas') || document.querySelector('canvas'); if (c) canvas = c.width + 'x' + c.height; } catch (e) {}
      const poster = !!document.querySelector('.sg-modal-poster, #loadingWrap[data-poster], [data-wb-poster]');
      return {
        phase: ph.phase || null, revealK: rv && rv.revealK, count: rv && rv.count, done: rv && rv.done,
        perf: { base: q.baselineWidth, upgraded: q.upgraded, posterGuard: q.posterGuard, touchGuard: q.touchGuard, mode: q.mode },
        canvas, poster, long: (window.__wbLong || []).length,
      };
    });
    console.log(`${label} ${JSON.stringify(info)}`);
  };

  for (const t of [2, 4, 7, 11, 16, 24, 34]) {
    await page.waitForTimeout(t * 1000 - (Date.now() - t0));
    await snap(`t=${String(t).padStart(2)}s`);
  }
  console.log('--- 关键日志 ---');
  marks.slice(0, 18).forEach(m => console.log(' ', m));
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
