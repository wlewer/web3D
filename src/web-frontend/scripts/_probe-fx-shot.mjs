/**
 * 一次性取证：把「显形特效」面板打开后的**右侧局部**高清截图落盘，
 * 兼量一次真实几何 + 命中栈，肉眼 + 机器双验收。
 * 用法：node scripts/_probe-fx-shot.mjs
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ART = resolve(HERE, '../test-artifacts');
const BASE = 'http://127.0.0.1:5173';
const CONTENT = encodeURIComponent(process.env.CONTENT || '/static-models/butterfly.spz');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  await mkdir(ART, { recursive: true });
  // 预热
  { const w = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await w.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${CONTENT}&noanim=1`,
      { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(8000); await w.close(); }

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await page.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=1&content=${CONTENT}&noanim=1`,
    { waitUntil: 'domcontentloaded' });
  await sleep(9000);

  await page.click('#wb-fx-btn');
  await sleep(600);

  const info = await page.evaluate(() => {
    const pop = document.getElementById('wb-fx-pop');
    const r = pop.getBoundingClientRect();
    const cs = getComputedStyle(pop);
    const btns = [...pop.querySelectorAll('button[data-fx]')].map((b) => {
      const br = b.getBoundingClientRect();
      return { k: b.dataset.fx, x: Math.round(br.left), y: Math.round(br.top), w: Math.round(br.width), h: Math.round(br.height) };
    });
    return {
      display: cs.display, opacity: cs.opacity, z: cs.zIndex,
      rect: { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      cols: cs.gridTemplateColumns, scrollH: pop.scrollHeight, clientH: pop.clientH,
      labels: btns.map((b) => b.k),
    };
  });
  console.log(JSON.stringify(info, null, 2));

  // 局部高清（面板区域 + 右侧一点）
  const fx = await page.$('#wb-fx-pop');
  await fx.screenshot({ path: resolve(ART, 'fx-probe-pop.png') });
  // 全屏一张（看是否遮挡蝴蝶）
  await page.screenshot({ path: resolve(ART, 'fx-probe-full.png') });

  // hover 一个按钮看标签浮出
  await page.hover('#wb-fx-pop button[data-fx="shell"]');
  await sleep(400);
  await fx.screenshot({ path: resolve(ART, 'fx-probe-hover.png') });
} finally {
  await browser.close();
}
console.log('probe done');
