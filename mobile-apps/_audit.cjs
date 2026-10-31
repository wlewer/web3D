const { chromium } = require('playwright');
const MODEL = process.argv[2] || './models/burger.ply';
const POSTER = process.argv[3] || '';
const URL = `http://localhost:8080/viewer.html?content=${encodeURIComponent(MODEL)}&wb=1${POSTER}`;

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  // FPS + 长帧监视器
  await page.evaluate(() => {
    window.__wbFps = []; window.__wbLong = 0;
    var n = 0, last = performance.now(), lastSec = last;
    (function tick() {
      var now = performance.now();
      if (now - last > 250) window.__wbLong++;
      last = now; n++;
      if (now - lastSec >= 1000) { window.__wbFps.push(n); n = 0; lastSec = now; }
      requestAnimationFrame(tick);
    })();
  });

  let firstNonBlack = null, doneAt = null;
  const timeline = [];
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(500);
    const el = (Date.now() - t0) / 1000;
    const buf = await page.screenshot();
    const st = await page.evaluate(() => {
      const s = window.__wbSkeleton ? window.__wbSkeleton.state() : null;
      const rv = window.__wbReveal ? window.__wbReveal.state() : null;
      const c = document.getElementById('application-canvas') || document.querySelector('canvas');
      return {
        phase: s && s.phase, done: s && s.done, revealK: rv && rv.revealK, count: rv && rv.count,
        canvas: c ? c.width + 'x' + c.height : null,
        fps: window.__wbFps ? window.__wbFps[window.__wbFps.length - 1] : null,
        long: window.__wbLong,
        backdrop: !!document.querySelector('[data-wb-backdrop], .sg-modal-poster, #loadingWrap'),
      };
    });
    // 黑屏代理：纯黑 PNG 极小
    const black = buf.length < 30000;
    if (!black && firstNonBlack === null) firstNonBlack = el;
    if (st.done && doneAt === null) doneAt = el;
    timeline.push({ t: +el.toFixed(1), bytes: buf.length, black, ...st });
    if (doneAt !== null && el - doneAt > 6) break;   // 完成后再观察 6s
  }
  console.log('模型:', MODEL, '| poster参数:', POSTER || '(无)');
  console.log('首帧非黑:', firstNonBlack ? firstNonBlack.toFixed(1) + 's' : '未出现（一直黑？）');
  console.log('L4完成:', doneAt ? doneAt.toFixed(1) + 's' : '未完成');
  console.log('--- 时间线（每 0.5s）---');
  timeline.filter((r, i) => i % 2 === 0 || r.done).slice(0, 22).forEach(r => {
    console.log(` t=${String(r.t).padStart(5)}s ${r.black ? 'BLACK' : '     '} fps=${String(r.fps).padStart(3)} long=${String(r.long).padStart(2)} ${r.phase}/${r.revealK}/${r.count} canvas=${r.canvas} backdrop=${r.backdrop}`);
  });
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
