const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto('http://localhost:8080/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);

  // 列出画廊里的可点卡片
  const cards = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('*').forEach(el => {
      const t = (el.textContent || '').trim();
      if (!t || t.length > 30) return;
      const r = el.getBoundingClientRect();
      if (r.width > 60 && r.height > 30 && /ply|spz|glb|burger|butterfly|cat|dessert|dino|ferrari/i.test(t)) out.push({ t: t.slice(0, 22), x: r.x + r.width / 2, y: r.y + r.height / 2 });
    });
    return out.slice(0, 6);
  });
  console.log('画廊卡片:', JSON.stringify(cards.map(c => c.t)));
  if (!cards.length) { console.log('未找到卡片（画廊可能需后端/登录）'); await browser.close(); return; }

  await page.mouse.click(cards[0].x, cards[0].y);
  console.log('已点击:', cards[0].t, '| 当前 URL:', page.url().slice(0, 90));

  // 观察跳转后的加载：首帧非黑、四层阶段、完成时间、海报
  let firstNonBlack = null, doneAt = null;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(500);
    const el = (Date.now() - t0) / 1000;
    let st = null;
    try {
      st = await page.evaluate(() => {
        const s = window.__wbSkeleton ? window.__wbSkeleton.state() : null;
        const rv = window.__wbReveal ? window.__wbReveal.state() : null;
        const c = document.getElementById('application-canvas');
        return { phase: s && s.phase, done: s && s.done, count: rv && rv.count, revealK: rv && rv.revealK, canvas: c ? c.width + 'x' + c.height : null, url: location.pathname };
      });
    } catch (e) { st = { err: 'nav' }; }
    const buf = await page.screenshot();
    const black = buf.length < 30000;
    if (!black && firstNonBlack === null) firstNonBlack = el;
    if (st && st.done && doneAt === null) { doneAt = el; console.log(`L4 完成于 ${doneAt.toFixed(1)}s`, JSON.stringify(st)); break; }
    if (st && st.err) continue;
  }
  console.log('首帧非黑:', firstNonBlack ? firstNonBlack.toFixed(1) + 's' : '未出现（黑屏？）');
  console.log('L4 完成:', doneAt ? doneAt.toFixed(1) + 's' : '未完成/未进入 viewer');
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
