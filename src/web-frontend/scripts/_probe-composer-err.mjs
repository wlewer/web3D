// EffectComposer 集成运行时报错捕获：加载 SOG 预设，收集 console.error / pageerror。
// 目的：确认 composer.render() 替换 spark.render() 后无运行时异常（着色器/OutputPass/RT 尺寸等）。
import { chromium } from 'playwright';

const PAGE_URL = 'http://localhost:5173/test/spark-lod-demo';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

const errors = [];
const warns = [];
page.on('console', (msg) => {
  const t = msg.type();
  if (t === 'error') errors.push(msg.text());
  else if (t === 'warning') warns.push(msg.text());
});
page.on('pageerror', (err) => errors.push('PAGEERROR: ' + err.message));

await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('button:has-text("SOG包 西红柿首富")', { timeout: 30000 });
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('SOG包 西红柿首富'));
  btn?.click();
});
console.log('[err-probe] 已点击预设，等待加载…');

const deadline = Date.now() + 180000;
while (Date.now() < deadline) {
  const done = await page.evaluate(() => (window).__wbRamp?.done === true || /泼溅接管/.test(document.body.innerText)).catch(() => false);
  if (done) { console.log('[err-probe] 加载完成'); break; }
  await new Promise((r) => setTimeout(r, 1000));
}
await new Promise((r) => setTimeout(r, 2000));

// 额外确认：渲染若干帧，捕获延迟报错（composer.render 在 rAF 内持续调用）
await new Promise((r) => setTimeout(r, 1500));

console.log('=== console.error 数量:', errors.length, '===');
errors.slice(0, 30).forEach((e, i) => console.log(`  [E${i}] ${e.slice(0, 220)}`));
console.log('=== console.warning 数量:', warns.length, '（节选前 8）===');
warns.slice(0, 8).forEach((w, i) => console.log(`  [W${i}] ${w.slice(0, 200)}`));

const fs = await import('node:fs');
fs.writeFileSync('D:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots/composer-err.json', JSON.stringify({ errors, warns: warns.slice(0, 20) }, null, 2));
await browser.close();
console.log('[err-probe] done');
