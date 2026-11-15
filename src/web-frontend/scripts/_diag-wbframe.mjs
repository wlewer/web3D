/**
 * 临时诊断：viewer26 页面为什么整屏黑（与 P2 无关，纯粹给验收脚本排雷）。
 * 抓：console（全级别）、失败请求、canvas 尺寸、camera/fov、__wbReveal 状态。
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const MODEL = process.env.MODEL || '/static-models/butterfly.spz';
const WFBO = process.env.WFBO !== '0' ? '1' : '0';
const URL_ = `${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=${WFBO}&content=${encodeURIComponent(MODEL)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const warm = await browser.newPage({ viewport: { width: 640, height: 480 } });
  await warm.goto(URL_, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await sleep(8000);
  await warm.close();

  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  page.on('console', (m) => console.log(`[console.${m.type()}] ${m.text().slice(0, 300)}`));
  page.on('pageerror', (e) => console.log(`[pageerror] ${String(e).slice(0, 300)}`));
  page.on('requestfailed', (r) => console.log(`[reqfail] ${r.url().slice(0, 120)} :: ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400) console.log(`[http${r.status()}] ${r.url().slice(0, 120)}`); });

  console.log(`goto ${URL_}`);
  await page.goto(URL_, { waitUntil: 'domcontentloaded' });
  await sleep(14000);

  const info = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    const app = window.pc && window.pc.app;
    return {
      canvas: c ? { w: c.width, h: c.height, cssW: c.clientWidth, cssH: c.clientHeight } : null,
      webgl: !!(c && (c.getContext('webgl2') || c.getContext('webgl'))),
      appRunning: !!(app && app.started),
      reveal: window.__wbReveal && window.__wbReveal.state(),
      orderTex: window.__wbOrderTex && window.__wbOrderTex.state(),
      camFov: window.__wbCam || null,
      bodyText: (document.body.innerText || '').slice(0, 160)
    };
  }).catch((e) => ({ err: String(e) }));
  console.log('INFO ' + JSON.stringify(info, null, 2));
} finally {
  await browser.close().catch(() => {});
}
