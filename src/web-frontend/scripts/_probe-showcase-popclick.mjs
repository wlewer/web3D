// showcase 端到端真点击：卡片加载 → 真点圆钮开弹窗 → 真点 ring 图标 → 断言 iframe 内策略切换
// （上一轮只验了「圆钮列」洞；本轮验「弹窗网格」洞——用户实测失效的正是这一步）
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
await page.addInitScript(() => { try { localStorage.setItem('wb:fxdur', '30'); } catch (e) {} });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 30000 });
const cards = page.locator('.showcase-card', { hasText: '西红柿' });
await cards.first().click();
// 等引擎 iframe + 加载完成（done）
const iframeEl = await page.waitForSelector('iframe', { timeout: 30000 });
const frame = await iframeEl.contentFrame();
let s = null;
for (let i = 0; i < 60; i += 1) {
  s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(2000);
}
console.log('loaded: done=', s && s.done, 'count=', s && s.count);
// 找到面板圆钮在**父页面坐标系**的矩形（iframe 偏移 + iframe 内 rect）
const railRect = await page.evaluate(() => {
  const f = document.querySelector('iframe');
  const fr = f.getBoundingClientRect();
  const doc = f.contentDocument;
  const panel = doc.getElementById('wb-fx-panel');
  const btn = panel && panel.querySelector('#wb-fx-btn');
  const br = btn ? btn.getBoundingClientRect() : null;
  return br ? { x: fr.left + br.left + br.width / 2, y: fr.top + br.top + br.height / 2 } : null;
});
if (!railRect) { console.log('❌ 找不到面板圆钮'); process.exit(1); }
// 真点圆钮（穿过代理层洞）
await page.mouse.click(railRect.x, railRect.y);
await sleep(900);
const popOpen = await frame.evaluate(() => {
  const p = document.getElementById('wb-fx-pop');
  return p && p.classList.contains('wb-fx-open');
});
console.log('弹窗打开:', popOpen);
// 等轮询扩洞（≤400ms+余量）
await sleep(900);
// 真 point ring 图标
const iconPt = await page.evaluate(() => {
  const f = document.querySelector('iframe');
  const fr = f.getBoundingClientRect();
  const doc = f.contentDocument;
  const b = doc.querySelector('#wb-fx-pop button[data-fx="ring"]');
  const r = b ? b.getBoundingClientRect() : null;
  return r ? { x: fr.left + r.left + r.width / 2, y: fr.top + r.top + r.height / 2 } : null;
});
if (!iconPt) { console.log('❌ 找不到 ring 图标'); process.exit(1); }
await page.mouse.click(iconPt.x, iconPt.y);
// 大模型 rank+纹理重建在 SwiftShader 下要数秒 ⇒ 给 12s
let st = null;
for (let i = 0; i < 12; i += 1) {
  await sleep(1000);
  st = await frame.evaluate(() => ({
    strategy: window.__wbStrategiesState().strategy,
    rv: window.__wbReveal.state(),
  })).catch(() => null);
  if (st && st.strategy === 'ring') break;
}
console.log('点击 ring 后: strategy=', st && st.strategy, 'revealK=', st && st.rv.revealK, '/', st && st.rv.count, 'done=', st && st.rv.done);
const ok = st && st.strategy === 'ring' && st.rv.done === false;
console.log(ok ? '✅ showcase 弹窗图标真实点击生效（洞已覆盖弹窗）' : '❌ 弹窗图标点击仍无效');
if (errors.length) console.log('errors:', errors.slice(0, 4).join(' | '));
await browser.close();
process.exit(ok ? 0 : 1);
