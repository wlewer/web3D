// 排查：父页点「飞行」后，引擎已 fly 但按钮高亮仍停在「环绕」。
// 记录父页收到的每条 wb:camera-mode（含 source 是否 == 当前 iframe contentWindow），
// 以及按钮背景色随时间的变化。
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
await page.evaluate(() => {
  window.__msg = [];
  window.addEventListener('message', (e) => {
    const d = e.data;
    const t = typeof d === 'string' ? d.slice(0, 40) : d && d.type;
    if (t === 'wb:camera-mode' || (typeof d === 'string' && d.includes('camera'))) {
      const fr = document.querySelector('iframe');
      window.__msg.push({ t, mode: d && d.mode, err: d && d.error, sameWin: !!fr && e.source === fr.contentWindow });
    }
  });
});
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
// 读 inline 样式（React 写入真值）。不能读 getComputedStyle：过渡在重负载下可能冻结在 t=0，
// 计算值会一直停在旧色，造成「高亮不动」的假象（见 tests/out/ui-zoom-*.png 截图真值）。
const dump = () => page.evaluate(() => Array.from(document.querySelectorAll('button[aria-label^="环绕"],button[aria-label^="飞行"]'))
  .map((el) => `${el.getAttribute('aria-label')}=${el.style.background}`));
const f = await waitReveal();
await sleep(2000);
console.log('打开后按钮：', JSON.stringify(await dump()));
await page.locator('button[aria-label^="飞行"]').first().click();
for (let i = 0; i < 8; i += 1) {
  await sleep(400);
  const eng = await f.evaluate(() => { try { return window.__wbCam().mode; } catch { return null; } }).catch(() => null);
  console.log(`  +${(i + 1) * 0.4}s engine=${eng} 按钮=${JSON.stringify(await dump())}`);
}
const msgs = await page.evaluate(() => window.__msg);
console.log('父页收到 wb:camera-mode：', JSON.stringify(msgs));
await browser.close();
