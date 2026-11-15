/**
 * 四层等待构成（只测我们自己的 m15，不碰引擎）
 * ★ 用 m15 **真身出口** window.__wbSkeleton.state() 采样（不另造第二份事实源）。
 *   —— 这是从红线「判据必须锚真身」来的：自己重算 driver 逻辑就等于第二份实现。
 *
 * ★ 关键：分清三种「等」
 *   ① hold 硬性倒计时（L1_MIN_WATCH_MS=3000，模型已就位也照等）← 主嫌
 *   ② dataSettled 等沉降（只对流式有意义）
 *   ③ 真正的时间轴演出（ramp）
 *
 * ★ 采样用 rAF 帧序号 + 墙钟双口径：headless 软渲染帧间隔 66~2000ms，
 *   墙钟不可信但**帧数是硬事实**（driver 每渲染帧调一次）。
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:5173';
const IDX = parseInt(process.env.INDEX || '0', 10);
const HOLD = process.env.HOLD || '';          // 可选：?wbhold=xxx 覆盖 L1_MIN_WATCH_MS
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox']
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await sleep(1200);

await page.evaluate(() => {
  window.__W = { stages: [], ff: 0, ffT: 0, t0: 0, samples: [], done: false };
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (d === 'viewer:first-frame' && !window.__W.ff) { window.__W.ff = 1; window.__W.ffT = +(performance.now() - window.__W.t0).toFixed(0); }
    if (d && d.type === 'wb:stage') window.__W.stages.push({ phase: d.phase, t: +(performance.now() - window.__W.t0).toFixed(0), done: d.done });
  });
});

const idx = await page.evaluate((i) => {
  const cards = Array.from(document.querySelectorAll('.showcase-card'));
  const el = cards[i]; if (!el) return -1;
  el.scrollIntoView({ block: 'center' }); el.setAttribute('data-wb-probe', '1'); return i;
}, IDX);
const loc = page.locator('.showcase-card[data-wb-probe="1"]');
await loc.waitFor({ state: 'visible', timeout: 20000 });

await page.evaluate(() => { window.__W.t0 = performance.now(); });
await loc.click({ force: true });

// ★ 必须在点击**之后**等 iframe 出现：父页会异步创建并重写 iframe.src
//   （曾在这里点击前取 iframe ⇒ 拿不到 window，采样全0 —— 踩过的坑别再踩）
await page.waitForFunction(() => {
  const fs = Array.from(document.querySelectorAll('iframe'));
  for (const f of fs) { try { if (f.contentWindow && f.contentWindow.__wbSkeleton) return true; } catch (e) { /* */ } }
  return false;
}, { timeout: 60000 });

// 采样循环放在 iframe 内跑（能直接读同源 window.__wbSkeleton）
await page.evaluate(() => {
  const fs = Array.from(document.querySelectorAll('iframe'));
  let w = null;
  for (const f of fs) { try { if (f.contentWindow && f.contentWindow.__wbSkeleton) { w = f.contentWindow; break; } } catch (e) { /* */ } }
  if (!w) { window.__W.err = '拿不到 iframe window'; return; }
  const S = { rows: [], t0: performance.now(), frame: 0 };
  window.__W.samples = S.rows;
  let lastPhase = null;
  const loop = () => {
    S.frame++;
    try {
      const sk = w.__wbSkeleton;
      const st = sk && sk.state ? sk.state() : null;
      const ph = w.__wbPhase;
      if (st && st.phase) {
        S.rows.push({
          t: +(performance.now() - S.t0).toFixed(0), frame: S.frame,
          phase: st.phase, count: st.count, l1Ms: st.l1Ms, spanMs: st.spanMs,
          el: st.el, done: st.done ? 1 : 0,
          revealK: ph ? +(+ph.revealK).toFixed(3) : -1
        });
        if (st.phase !== lastPhase) {
          lastPhase = st.phase;
          if (parent) parent.postMessage({ type: 'wb:stage', phase: st.phase, t: +(performance.now() - S.t0).toFixed(0), done: st.done }, '*');
        }
        if (st.phase === 'L4') { window.__W.done = true; return; }   // 终态即可停
      }
    } catch (e) { /* 重建中 */ }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
});

const t0 = Date.now();
while (Date.now() - t0 < 90000) {
  if (await page.evaluate(() => window.__W.done)) break;
  await sleep(300);
}
await sleep(800);

const W = await page.evaluate(() => window.__W);
const S = W.samples || [];

console.log(`\n══════════ 四层等待构成（卡 index=${IDX}）══════════`);
console.log(`first-frame @ ${W.ffT || '?'}ms   采样帧数=${S.length}`);
if (W.err) console.log(`⚠ ${W.err}`);

const first = S.find((s) => s.count > 0);
const l1End = S.find((s) => s.phase && s.phase !== 'L1' && s.phase !== 'off' && s.phase !== 'idle');
console.log(`\n【关键时点】`);
console.log(`  count 首次 >0  = ${first ? first.t : '?'}ms（帧 ${first ? first.frame : '?'}）`);
if (l1End && first) {
  console.log(`  L1 结束      = ${l1End.t}ms（帧 ${l1End.frame}）`);
  console.log(`  ▸L1 平台期= ${(l1End.t - first.t)}ms 墙钟 / ${l1End.frame - first.frame} 帧`);
  console.log(`    进入 L2 时 count=${l1End.count}（★ 若已=总数 ⇒ 不是等数据，是 hold 硬性倒计时）`);
  const l4 = S.find((s) => s.phase === 'L4');
  if (l4) console.log(`  L4 到达      = ${l4.t}ms  ⇒ 从 count 就位到终态共 ${(l4.t - first.t)}ms`);
}

console.log(`\n【L1 平台期采样（每 4 帧取一行，最多 30 行）】`);
console.log(`    t(ms) frame phase   count   l1Ms  revealK`);
const l1rows = S.filter((s) => s.phase === 'L1');
l1rows.filter((_, i) => i % 4 === 0).slice(0, 30).forEach((s) => {
  console.log(`  ${String(s.t).padStart(7)} ${String(s.frame).padStart(5)} ${String(s.phase).padEnd(6)} ${String(s.count).padStart(7)} ${String(s.l1Ms).padStart(6)} ${String(s.revealK).padStart(8)}`);
});
console.log(`\n  L1 帧数合计 = ${l1rows.length} / 总采样 ${S.length}`);

// hold 参数是否可从 URL 覆盖（逃生口是否存在）
const knobs = await page.evaluate(() => {
  const f = Array.from(document.querySelectorAll('iframe')).pop();
  try {
    const w = f.contentWindow;
    return {
      l1MinWatch: w.__wbSkeletonState ? 'has' : 'no',
      search: w.location.search.slice(0, 200)
    };
  } catch (e) { return { err: String(e) }; }
});
console.log(`\n【iframe URL】${knobs.search || '(取不到)'}`);
console.log(`\n══════════════════════════════════════════════════════════════`);
await browser.close();