/* 验证 poster 预览图在加载中是否显示（swiftshader 能显示普通图，验证加载中非黑屏） */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'tests', 'artifacts', 'screenshots');
fs.mkdirSync(OUT_DIR, { recursive: true });
const URL = process.argv[2] || 'http://localhost:8000/app/streamed-sog/';

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  const logs = [];
  page.on('console', m => {
    const t = m.text().slice(0, 200);
    if (/poster|progress|Renderer|loaded|ready|firstFrame|webgl/i.test(t)) logs.push(`[${m.type()}] ${t}`);
  });
  page.on('pageerror', e => logs.push('[pageerror] ' + e.message.slice(0, 200)));

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 45000 });

  // 分阶段检查 poster 元素状态和页面截图
  for (let i = 1; i <= 4; i++) {
    await page.waitForTimeout(4000);
    const st = await page.evaluate(() => {
      const ifr = document.querySelector('#viewer');
      if (!ifr || !ifr.contentDocument) return { iframe: false };
      const doc = ifr.contentDocument;
      const poster = doc.getElementById('poster');
      if (!poster) return { iframe: true, poster: false, bodyChildren: doc.body.children.length };
      const style = getComputedStyle(poster);
      return {
        iframe: true, poster: true,
        display: style.display,
        opacity: style.opacity,
        filter: style.filter,
        bg: style.backgroundImage.slice(0, 60)
      };
    });
    console.log(`\n[${i * 4}s] poster 状态:`, JSON.stringify(st));
    // 截图整个页面
    await page.screenshot({ path: path.join(OUT_DIR, 'poster_' + i + '.png') });
  }

  console.log('\n===== 关键日志 =====');
  logs.slice(0, 20).forEach(l => console.log('  ' + l));
  await browser.close();
})();
