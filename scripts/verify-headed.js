/* 有头模式用真实 GPU 渲染，截图确认"萎缩一团"是否相机对焦问题 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const OUT_DIR = path.join(__dirname, '..', 'tests', 'artifacts', 'screenshots');
fs.mkdirSync(OUT_DIR, { recursive: true });
const URL = process.argv[2] || 'http://localhost:8000/app/streamed-sog/';
const WAIT = parseInt(process.argv[3] || '35000', 10);

(async () => {
  const browser = await chromium.launch({ headless: false, args: ['--use-angle=gl'] });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const logs = [];
  page.on('console', m => {
    const t = m.text().slice(0, 220);
    if (/Renderer|webgl|webgpu|firstFrame|frame|camera|default|calcAabb|error|Error|splat|budget|ready/i.test(t)) {
      logs.push(`[${m.type()}] ${t}`);
    }
  });
  page.on('pageerror', e => logs.push('[pageerror] ' + e.message.slice(0, 250)));

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  for (let i = 1; i <= 4; i++) {
    await page.waitForTimeout(WAIT / 4);
    await page.screenshot({ path: path.join(OUT_DIR, `headed_${i}.png`) });
    console.log(`截图 ${i} 完成`);
  }
  console.log('\n===== 日志 =====');
  logs.slice(0, 25).forEach(l => console.log('  ' + l));
  await browser.close();
})();
