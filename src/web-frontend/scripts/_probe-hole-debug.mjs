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
console.log('loaded done=', s.done);
// 开弹窗
const pt = await page.evaluate(() => {
  const f = document.querySelector('iframe');
  const fr = f.getBoundingClientRect();
  const b = f.contentDocument.querySelector('#wb-fx-btn');
  const br = b.getBoundingClientRect();
  return { x: fr.left + br.left + br.width / 2, y: fr.top + br.top + br.height / 2, iframe: { l: fr.left, t: fr.top, w: fr.width, h: fr.height } };
});
console.log('iframe offset:', JSON.stringify(pt.iframe));
await page.mouse.click(pt.x, pt.y);
await sleep(1200);
const dbg = await page.evaluate(() => {
  const f = document.querySelector('iframe');
  const fr = f.getBoundingClientRect();
  const doc = f.contentDocument;
  const pop = doc.getElementById('wb-fx-pop');
  const popR = pop.getBoundingClientRect();
  const icon = doc.querySelector('#wb-fx-pop button[data-fx="ring"]');
  const ir = icon.getBoundingClientRect();
  const ix = fr.left + ir.left + ir.width / 2, iy = fr.top + ir.top + ir.height / 2;
  // 父页面命中栈
  const stack = document.elementsFromPoint(ix, iy).map((e) => (e.id || e.className || e.tagName).toString().slice(0, 40));
  // 找代理层
  const overlay = [...document.querySelectorAll('div')].find((d) => d.style.pointerEvents === 'auto' && (d.style.clipPath || '').includes('evenodd'));
  return {
    popOpen: pop.classList.contains('wb-fx-open'),
    popRect: { l: +popR.left.toFixed(0), t: +popR.top.toFixed(0), w: +popR.width.toFixed(0), h: +popR.height.toFixed(0) },
    iconParentPt: { x: +ix.toFixed(0), y: +iy.toFixed(0) },
    hitStack: stack.slice(0, 4),
    overlayFound: !!overlay,
    clip: overlay ? overlay.style.clipPath.slice(0, 300) : '(none)',
  };
});
console.log(JSON.stringify(dbg, null, 1));
await browser.close();
