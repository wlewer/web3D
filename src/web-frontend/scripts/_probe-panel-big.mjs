// 大模型面板点击取证：done 状态下点 ring → 计时 + 是否重播 + 主线程阻塞时长
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
let s = null;
for (let i = 0; i < 50; i += 1) { s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
console.log('loaded done=', s.done, 'count=', s.count);
// done 状态下点击 ring 图标（真实 UI 路径）
const t0 = Date.now();
const ringBtn = await page.$('#wb-fx-pop button[data-fx="ring"]');
if (!ringBtn) { console.log('ring button missing!'); process.exit(1); }
await page.evaluate(() => { const p = document.getElementById('wb-fx-pop'); if (p) p.style.display = 'grid'; });
const clickResp = Promise.race([
  ringBtn.click().then(() => 'clicked').catch((e) => 'click-err: ' + e.message),
  new Promise((r) => setTimeout(() => r('TIMEOUT-30s'), 30000)),
]);
const clickResult = await clickResp;
const clickMs = Date.now() - t0;
console.log('click:', clickResult, `handler 返回耗时 ${clickMs}ms`);
// 等 3s 看策略/水位状态
await sleep(3000);
const st = await page.evaluate(() => ({
  strategy: window.__wbStrategiesState().strategy,
  rv: window.__wbReveal.state(),
  tex: window.__wbOrderTex.state(),
}));
console.log('after 3s: strategy=', st.strategy, 'revealK=', st.rv.revealK, '/', st.rv.count, 'done=', st.rv.done, 'texReady=', st.tex.ready);
console.log('errors:', errors.length ? errors.join(' | ') : '(none)');
await browser.close();
