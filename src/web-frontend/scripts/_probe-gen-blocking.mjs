/**
 * 关键问题：四层的generate（含 axisQuantile）是否**挡在首帧前面**？
 * ★ 判据不能只看 CPU profile 的 self-time（那不区分"在关键路径上"还是"在首帧之后"）。
 *   唯一决定性口径：**generate 完成的时刻 vs first-frame 的时刻**。
 *   - generate 早于 first-frame ⇒ 它挡在首帧前面 ⇒ 必须优化（白等）
 *   - generate 晚于 first-frame ⇒ 不挡首帧 ⇒ 优化只是锦上添花
 *
 * 方法：在 m23 里已有的 window.__wbStrategiesState() 上打点不可靠（渲染帧才回写），
 *   故改为直接包裹 window.__wbOrderTexGen（m22 的唯一调用入口），
 *   在 iframe 内注入，记录「调用开始 / 返回」时刻 + 耗时，与 first-frame 对比。
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:5173';
const IDX = parseInt(process.env.INDEX || '0', 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox']
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await sleep(1200);

// ★ 在父页装探针：等 iframe 出现后，往 iframe 窗口注入 __wbOrderTexGen 包装器。
//   （iframe 是同源的 ⇒ 能直接改它的 window）
await page.evaluate(() => {
  window.__G = { wrapped: false, calls: [], ff: 0, ffT: 0, t0: 0 };
  window.addEventListener('message', (e) => {
    if (e.data === 'viewer:first-frame' && !window.__G.ff) {
      window.__G.ff = 1; window.__G.ffT = performance.now() - window.__G.t0;
    }
  });

  const tryWrap = () => {
    for (const f of document.querySelectorAll('iframe')) {
      let w;
      try { w = f.contentWindow; } catch (e) { continue; }
      if (!w || !w.__wbOrderTexGen || w.__wbProbeWrapped) continue;
      const orig = w.__wbOrderTexGen;
      w.__wbProbeWrapped = true;
      w.__wbOrderTexGen = function (count) {
        const tA = performance.now() - window.__G.t0;
        const out = orig.apply(this, arguments);
        const tB = performance.now() - window.__G.t0;
        window.__G.calls.push({ count, startMs: +tA.toFixed(1), endMs: +tB.toFixed(1), selfMs: +(tB - tA).toFixed(1) });
        return out;
      };
      window.__G.wrapped = true;
      return true;
    }
    return false;
  };
  // iframe 会异步重建 ⇒ 轮询包裹
  window.__G.timer = setInterval(() => { if (!window.__G.wrapped) tryWrap(); }, 30);
});

await page.evaluate(() => { window.__G.t0 = performance.now(); });

const idx = await page.evaluate((i) => {
  const cards = Array.from(document.querySelectorAll('.showcase-card'));
  const el = cards[i]; if (!el) return -1;
  el.scrollIntoView({ block: 'center' }); el.setAttribute('data-wb-probe', '1'); return i;
}, IDX);
const loc = page.locator('.showcase-card[data-wb-probe="1"]');
await loc.waitFor({ state: 'visible', timeout: 20000 });
await loc.click({ force: true });

const t0 = Date.now();
let ok = false;
while (Date.now() - t0 < 150000) {
  if (await page.evaluate(() => window.__G.ff)) { ok = true; break; }
  await sleep(250);
}
await sleep(4000);

const G = await page.evaluate(() => { clearInterval(window.__G.timer); return window.__G; });

console.log('\n══════════ generate 是否挡在首帧前面 ══════════');
console.log(`包裹成功=${G.wrapped}  first-frame=${ok ? '到达' : '未到达'} @ ${G.ffT ? G.ffT.toFixed(1) : '?'}ms`);
console.log(`generate 调用次数=${G.calls.length}`);
if (G.calls.length) {
  G.calls.forEach((c, i) => {
    const rel = c.endMs < G.ffT ? '★ 早于首帧 ⇒ 挡在关键路径上' : '晚于首帧 ⇒ 不挡首帧';
    console.log(`  #${i + 1} count=${c.count} 起=${c.startMs}ms 止=${c.endMs}ms 耗时=${c.selfMs}ms  ${rel}`);
  });
  const total = G.calls.reduce((a, c) => a + c.selfMs, 0);
  const before = G.calls.filter((c) => c.endMs < G.ffT).reduce((a, c) => a + c.selfMs, 0);
  console.log(`\n  generate 累计=${total.toFixed(0)}ms   其中在首帧之前=${before.toFixed(0)}ms`);
  if (G.ffT > 0) console.log(`  ⇒ generate 占端到端（首帧前）比例= ${(before / G.ffT * 100).toFixed(1)}%`);
}
console.log('\n══════════════════════════════════════════════════════════════');
await browser.close();