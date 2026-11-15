// 基线取证：同一个 ?camera= 负载，带 mode:"fly" 时引擎打开即 fly（证明透传模式会决定起始操控），
// 去掉 mode 时打开即 orbit。直接加载引擎 iframe URL，不经过 showccase 交互。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: '欧式客厅房' }).first().click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const src = await iframeEl.getAttribute('src');
const abs = new URL(src, 'http://127.0.0.1:5173');
const camJson = JSON.parse(abs.searchParams.get('camera'));
console.log('当前 ?camera=', JSON.stringify(camJson));

const probeOnce = async (label, withMode) => {
  const u = new URL(abs.toString());
  u.searchParams.set('camera', JSON.stringify(withMode ? { ...camJson, mode: 'fly' } : camJson));
  const p2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await p2.goto(u.toString(), { waitUntil: 'domcontentloaded' });
  const series = [];
  for (let i = 0; i < 30; i += 1) {
    const out = await p2.evaluate(() => {
      try { const c = window.__wbCam && window.__wbCam(); return c ? { mode: c.mode, d: +c.d.toFixed(3) } : null; } catch { return null; }
    }).catch(() => null);
    if (out) series.push(out);
    await sleep(3000);
  }
  const uniq = [];
  for (const s of series) if (!uniq.length || uniq[uniq.length - 1].mode !== s.mode || uniq[uniq.length - 1].d !== s.d) uniq.push(s);
  console.log(label, '时间线:', JSON.stringify(uniq));
  await p2.close();
};
await probeOnce('带 mode:"fly"：', true);
await probeOnce('不带 mode  ：', false);
await browser.close();
