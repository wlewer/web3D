// 面板点击失效取证：真实点击每个图标 → 捕获 pageerror/console + 策略状态变化
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error' || /wb:(strat|fx|order)/.test(t)) errors.push(`[${m.type()}] ` + t.slice(0, 200));
});
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/butterfly.spz')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 30; i += 1) {
  const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(2000);
}
// 0) 初始状态 + 模块存活
const init = await page.evaluate(() => ({
  hasPanel: !!document.getElementById('wb-fx-panel'),
  hasBtn: !!document.getElementById('wb-fx-btn'),
  hasPop: !!document.getElementById('wb-fx-pop'),
  popBtns: document.querySelectorAll('#wb-fx-pop button[data-fx]').length,
  strategy: window.__wbStrategiesState ? window.__wbStrategiesState().strategy : 'NO-API',
  orderTex: window.__wbOrderTex ? window.__wbOrderTex.state() : null,
  m23Alive: typeof window.__wbStrategiesSetStrategy,
  m24Alive: typeof window.__wbFxPanel,
}));
console.log('INIT:', JSON.stringify(init));

// 1) 直调 API 切换（绕过 UI）
const apiSwitch = await page.evaluate(() => {
  try {
    const r = window.__wbStrategiesSetStrategy('ring');
    const b = window.__wbOrderTexRebuild ? window.__wbOrderTexRebuild() : null;
    return { r: r && r.ok, rebuild: b && b.ok, st: window.__wbStrategiesState().strategy };
  } catch (e) { return { err: e.message }; }
});
console.log('API-SWITCH:', JSON.stringify(apiSwitch));

// 2) 真实 UI 点击：打开弹窗 → 点 ring 图标
await page.evaluate(() => { const p = document.getElementById('wb-fx-pop'); if (p) p.style.display = ''; });
await page.click('#wb-fx-btn').catch((e) => errors.push('click-btn: ' + e.message));
await sleep(400);
const popVisible = await page.evaluate(() => {
  const p = document.getElementById('wb-fx-pop');
  return p ? getComputedStyle(p).display : 'no-pop';
});
console.log('POP-VISIBLE:', popVisible);
const ringBtn = await page.$('#wb-fx-pop button[data-fx="ring"]');
if (ringBtn) {
  await ringBtn.click().catch((e) => errors.push('click-ring: ' + e.message));
  await sleep(1200);
  const after = await page.evaluate(() => ({ st: window.__wbStrategiesState().strategy, ot: window.__wbOrderTex.state().ready }));
  console.log('UI-CLICK-RING:', JSON.stringify(after));
} else {
  console.log('UI-CLICK-RING: ring button NOT FOUND');
}
console.log('ERRORS(' + errors.length + '):');
errors.slice(0, 10).forEach((e) => console.log('  ' + e));
await browser.close();
