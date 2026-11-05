// 验证「切 L1↔L4 重载 iframe 后模式被打回飞行」是否已消失：
//   选一个 DB 里 mode/cm = fly 的模型（默认 欧式客厅房），流程：
//   打开 → 记引擎模式 → 点「飞行」→ 点 L1/L4 开关（iframe 重载）→ 等揭幕完 → 记引擎模式。
//   预期（修复后）：每次重载都回到 orbit；修复前重载回来是 fly。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = process.argv[2] || '欧式客厅房';
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: KEY }).first().click();
await page.waitForSelector('iframe', { timeout: 60000 });

const waitReveal = async () => {
  for (let i = 0; i < 150; i += 1) {
    const el = await page.$('iframe');
    const f = el && await el.contentFrame();
    const s = f && await f.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
    if (s && s.done) return f;
    await sleep(1000);
  }
  const el = await page.$('iframe');
  return el && await el.contentFrame();
};
const mode = async (f) => (f ? f.evaluate(() => { try { return window.__wbCam().mode; } catch { return null; } }).catch(() => null) : null);
// 读 inline 样式（React 真值）。getComputedStyle 在重负载下可能因过渡冻结而停在旧色。
const uiMode = () => page.evaluate(() => {
  const btn = Array.from(document.querySelectorAll('button[aria-label^="环绕"],button[aria-label^="飞行"]'))
    .find((el) => (el.style.background || '').includes('255, 138, 0'));
  return btn ? btn.getAttribute('aria-label') : null;
});

let f = await waitReveal();
await sleep(2000);
const src0 = await (await page.$('iframe')).getAttribute('src');
console.log('0) 打开：engine=' + await mode(f), 'ui=' + await uiMode());
console.log('   ?camera=', new URL(src0, 'http://x').searchParams.get('camera'));

await page.locator('button[aria-label^="飞行"]').first().click();
await sleep(1200);
console.log('1) 点「飞行」：engine=' + await mode(f), 'ui=' + await uiMode());

await page.locator('button[aria-label^="Render mode"]').first().click();
await sleep(1500);
f = await waitReveal();
await sleep(2500);
const src1 = await (await page.$('iframe')).getAttribute('src');
console.log('2) 切 L1↔L4 重载后：engine=' + await mode(f), 'ui=' + await uiMode());
console.log('   ?camera=', new URL(src1, 'http://x').searchParams.get('camera'));
await browser.close();
