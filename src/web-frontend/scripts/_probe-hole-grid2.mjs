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
await page.mouse.click(1247, 386);
await sleep(1200);
const dbg = await page.evaluate(() => {
  const proxy = [...document.querySelectorAll('div')].find((d) => (d.style.clipPath || '').includes('evenodd'));
  const f = document.querySelector('iframe');
  const fr = f.getBoundingClientRect();
  const doc = f.contentDocument;
  const pop = doc.getElementById('wb-fx-pop');
  const popL = pop.getBoundingClientRect();     // iframe-local
  const clip = proxy.style.clipPath;
  // 逐行打点：pop 每一行按钮中心（iframe-local）
  const rows = [];
  const btns = [...pop.querySelectorAll('button[data-fx]')];
  for (const b of btns.slice(0, 4)) {
    const r = b.getBoundingClientRect();
    const lx = fr.left + r.left + r.width / 2 - 0;    // page x（iframe x 偏移=0）
    const ly = fr.top + r.top + r.height / 2;          // page y
    const hit = document.elementsFromPoint(lx, ly)[0];
    rows.push({ fx: b.dataset.fx, pageX: +lx.toFixed(0), pageY: +ly.toFixed(0), localY: +(ly - 48).toFixed(0), blocked: hit === proxy });
  }
  return {
    popIframeLocal: { t: +popL.top.toFixed(0), l: +popL.left.toFixed(0), b: +(popL.bottom).toFixed(0) },
    clipHoles: (clip.match(/(\d+)px (\d+)px, (\d+)px/g) || []).slice(0),
    clipTail: clip.slice(-160),
    rows,
  };
});
console.log(JSON.stringify(dbg, null, 1));
await browser.close();
