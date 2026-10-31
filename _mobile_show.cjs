const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  await page.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(6000);

  // ① 移动端卡片长什么样：列出可点元素文本
  const cards = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('*').forEach(el => {
      const t = el.textContent ? el.textContent.trim() : '';
      if (t && t.length < 40 && el.children.length <= 3 && /沙发|模型|流式|伊娃|千岛|国庆|花园/.test(t)) out.push(t.slice(0, 24));
    });
    return [...new Set(out)].slice(0, 12);
  });
  console.log('卡片候选:', JSON.stringify(cards));

  // ② 点第一张卡片（用坐标点击，绕过布局差异）
  const box = await page.evaluate(() => {
    const el = [...document.querySelectorAll('*')].find(x => {
      const t = x.textContent ? x.textContent.trim() : '';
      return t && t.includes('其域-沙发') && x.getBoundingClientRect().width > 40;
    });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + Math.min(r.width / 2, 100), y: r.y + Math.min(r.height / 2, 60) };
  });
  console.log('点击坐标:', JSON.stringify(box));
  if (box) { await page.mouse.click(box.x, box.y); }
  await page.waitForTimeout(5000);

  const snap = async (label) => {
    const buf = await page.screenshot();
    const info = await page.evaluate(() => {
      const f = document.querySelector('iframe');
      const poster = document.querySelector('.sg-modal-poster');
      const loading = document.querySelector('.sg-modal-loading');
      let st = null;
      try { if (f && f.contentWindow.__wbReveal) { const s = f.contentWindow.__wbReveal.state(); st = { revealK: s.revealK, count: s.count, done: s.done, frames: s.frames }; } } catch (e) {}
      return { hasIframe: !!f, iframeSrc: f ? f.src.slice(0, 60) : null, poster: !!poster, loadingBar: !!loading, st };
    });
    console.log(`${label}: bytes=${buf.length} ${buf.length < 30000 ? '<<<< 黑屏' : '有画面'} | ${JSON.stringify(info)}`);
  };
  await snap('t+5s ');
  await page.waitForTimeout(8000); await snap('t+13s');
  await page.waitForTimeout(12000); await snap('t+25s');
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
