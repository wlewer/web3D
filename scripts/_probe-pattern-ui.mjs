// 图案面板真实点击：测量切图案时主线程阻塞时长 + 纹理是否真的换掉
// 用法：SCENE=雅鹿展台 KEY=block node scripts/_probe-pattern-ui.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const KEY = process.env.KEY || 'block';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 14 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(150); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
// 等序纹理就绪（大模型可能要 20s+）
let ready = false;
for (let i = 0; i < 300 && !ready; i++) {
  await p.waitForTimeout(300);
  ready = await f.evaluate(() => { try { return !!(window.__wbOrderTex && window.__wbOrderTex.state().ready); } catch (e) { return false; } }).catch(() => false);
}
console.log('ORDER_READY', ready);
if (!ready) { console.log('FAIL NOT_READY'); await b.close(); process.exit(1); }
// 等面板
let hasPanel = false;
for (let i = 0; i < 100 && !hasPanel; i++) { await p.waitForTimeout(200); hasPanel = await f.evaluate(() => !!document.querySelector('#wb-fx-btn')).catch(() => false); }
if (!hasPanel) { console.log('FAIL NO_PANEL'); await b.close(); process.exit(1); }
await f.evaluate(() => { try { window.__wbOrderTexRanks.__probeTag = 1; } catch (e) { } });
const btnInfo = await f.evaluate((k) => {
  try {
    document.querySelector('#wb-fx-btn').click();   // 打开面板
    var b = document.querySelector('button[data-fx="' + k + '"]');
    if (!b) return { found: false };
    return { found: true, off: b.classList.contains('wb-fx-off'), text: (b.textContent || '').slice(0, 20) };
  } catch (e) { return { found: false, err: String(e).slice(0, 80) }; }
}, KEY);
console.log('BTN', JSON.stringify(btnInfo));
if (!btnInfo.found) { console.log('FAIL NO_BTN'); await b.close(); process.exit(1); }
// 点击前装 rAF 间隔监测：doSwitch 在下一帧执行，冻结体现在帧间隔
await f.evaluate(() => {
  window.__wbFps = { n: 0, t0: 0, last: 0, maxGap: 0, gaps: [] };
  const loop = (t) => {
    const m = window.__wbFps;
    if (!m.t0) m.t0 = t;
    if (m.last) { const g = t - m.last; if (g > m.maxGap) m.maxGap = g; m.gaps.push(g); }
    m.last = t; m.n += 1;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
});
const t0 = Date.now();
const clickRes = await f.evaluate((k) => {
  var t = performance.now();
  try {
    var b = document.querySelector('button[data-fx="' + k + '"]');
    if (b) b.click();
  } catch (e) { return { err: String(e).slice(0, 100) }; }
  return { blockMs: Math.round(performance.now() - t) };
}, KEY);
const clickWallMs = Date.now() - t0;
console.log('CLICK', JSON.stringify(clickRes), 'WALL_MS', clickWallMs);
await p.waitForTimeout(12000);
const fps = await f.evaluate(() => {
  const m = window.__wbFps;
  const gaps = m.gaps.slice().sort((a, b) => a - b);
  const pct = (q) => gaps.length ? +gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * q))].toFixed(1) : -1;
  return { frames: m.n, maxGap: +m.maxGap.toFixed(1), p95: pct(0.95), over1000: gaps.filter((g) => g > 1000).length };
});
console.log('FPS', JSON.stringify(fps));
const after = await f.evaluate(() => {
  try {
    return {
      tagGone: !window.__wbOrderTexRanks.__probeTag,
      state: window.__wbOrderTex.state(),
      ctx: (window.__wbStrategiesProbeCtx && window.__wbStrategiesProbeCtx()) ? window.__wbStrategiesProbeCtx().name || null : null
    };
  } catch (e) { return null; }
});
console.log('AFTER', JSON.stringify(after));
console.log('ERRS', JSON.stringify(errs.slice(0, 2)));
await b.close();
