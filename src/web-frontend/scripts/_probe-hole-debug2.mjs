import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript(() => { try { localStorage.setItem('wb:fxdur', '30'); } catch (e) {} });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 30000 });
await page.locator('.showcase-card', { hasText: '西红柿' }).first().click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 30000 });
const frame = await iframeEl.contentFrame();
let s = null;
for (let i = 0; i < 60; i += 1) { s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
await page.mouse.click(1247, 386);   // 圆钮（洞内）
await sleep(1200);
const dbg = await page.evaluate(() => {
  const f = document.querySelector('iframe');
  const fr = f.getBoundingClientRect();
  const doc = f.contentDocument;
  const probe = (elIframe) => {
    const ir = elIframe.getBoundingClientRect();
    const x = fr.left + ir.left + ir.width / 2, y = fr.top + ir.top + ir.height / 2;
    const stack = document.elementsFromPoint(x, y).map((e) => {
      const tag = (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : '');
      const pe = getComputedStyle(e).pointerEvents;
      const clip = e.style && e.style.clipPath ? 'CLIP' : '';
      return `${tag || e.tagName}(pe=${pe}${clip})`;
    });
    return { x: +x.toFixed(0), y: +y.toFixed(0), stack: stack.slice(0, 5) };
  };
  const rail = doc.getElementById('wb-fx-btn');
  const icon = doc.querySelector('#wb-fx-pop button[data-fx="ring"]');
  // 找到代理层真身：带 evenodd clip 的 div
  const proxy = [...document.querySelectorAll('div')].find((d) => (d.style.clipPath || '').includes('evenodd'));
  return {
    rail: probe(rail),
    icon: probe(icon),
    proxyIsFirstOnIcon: proxy ? document.elementsFromPoint(0, 0).length > 0 && (proxy.style.clipPath || '').slice(0, 40) : '(proxy not found)',
    proxyTag: proxy ? (proxy.id || proxy.className || 'anon') + ' parent=' + (proxy.parentElement && (proxy.parentElement.id || proxy.parentElement.className)) : null,
  };
});
console.log(JSON.stringify(dbg, null, 1));
await browser.close();
