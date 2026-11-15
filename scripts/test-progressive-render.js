/* 关键验证：单级 SOG 是否"边渲染边显示"（渐进）
   方法：拦截 webp 请求，人为分批延迟放行，观察画面是否逐批渲染 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'tests', 'artifacts', 'screenshots');
fs.mkdirSync(OUT_DIR, { recursive: true });

const VIEWER = 'http://localhost:8000/app/supersplat-viewer26/index.html';
const MODEL = '/supersplat-models/8c77631c/meta.json'; // 石头绿植园 500万点单级

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=gl'] });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const events = [];
  const t0 = Date.now();
  const now = () => Date.now() - t0;

  page.on('console', m => {
    const txt = m.text();
    if (/Renderer|first-frame|ready|loaded|progress|LOD|splat|budget|error|stream|frame/i.test(txt)) {
      events.push(`+${now()}ms [${m.type()}] ${txt.slice(0, 120)}`);
    }
  });
  page.on('pageerror', e => events.push(`+${now()}ms [pageerror] ${e.message.slice(0, 150)}`));

  // 拦截 webp：每 2 秒放行 1 个（人为制造"分批到达"），观察是否边到边渲
  let webpCount = 0;
  const webpPending = new Set();
  await page.route(/\.webp(\?|$)/, async (route) => {
    webpCount++;
    const idx = webpCount;
    events.push(`+${now()}ms [WEBP-${idx}] 请求开始 ${route.request().url().split('/').pop()}`);
    webpPending.add(route);
    // 每 2.5s 放行 1 个
    setTimeout(() => {
      webpPending.delete(route);
      events.push(`+${now()}ms [WEBP-${idx}] 放行 → 继续下载`);
      route.continue();
    }, idx * 2500);
  });

  const url = `${VIEWER}?content=${encodeURIComponent(MODEL)}&webgl`;
  console.log('>> 限速加载(每2.5s放行1个webp):', MODEL);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

  // 每 3 秒截图一次，观察画面是否随 webp 分批出现
  for (let i = 1; i <= 8; i++) {
    await page.waitForTimeout(3000);
    await page.screenshot({ path: path.join(OUT_DIR, `prog_${i}.png`) });
    events.push(`+${now()}ms [SCREENSHOT-${i}]`);
  }

  console.log('\n===== 时间线 =====');
  events.forEach(e => console.log('  ' + e));
  await browser.close();
})();
