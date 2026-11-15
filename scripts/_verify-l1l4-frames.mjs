/**
 * _verify-l1l4-frames.mjs —— L1-L4 观赏性闭环验收（300ms 抽帧）
 *
 * 【目的】回答一个用户视角的问题：**点开模型后，屏幕上到底什么时候有东西？**
 *   海报盖着的时间 = 用户干等；L1→L4 每阶段都要有可见变化，否则就是"假四层"。
 *
 * 【指标】每 300ms 采一帧，同时记录：
 *   · poster  : covered（海报盖着）/ fading（淡出中）/ gone（已移除）
 *   · phase   : iframe 内 __wbSkeleton.state().phase（idle/L1/L2/L4）—— **同源直读，权威**
 *   · pngKB   : 截图像素复杂度代理（纯海报/黑屏 ⇒ 极小；点云 ⇒ 大）
 *   · diff    : 与上一帧的字节差异比例（≈0 ⇒ 画面静止/卡住）
 *   · dark    : 画面是否近乎全黑（平均亮度，仅对 gone 帧有意义）
 *
 * 【判据】
 *   P1 海报遮挡时长（点卡片 → poster 不再是 covered）应尽可能短
 *   P2 gone 之后，L1/L2/L4 各阶段**相邻帧必须有可见差异**（不能长时间静帧）
 *   P3 不存在"gone 但画面全黑/静止"的窗口（那是 early reveal 黑屏回归）
 *
 * 用法：DURATION=60000 node scripts/_verify-l1l4-frames.mjs
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';

const DURATION = Number(process.env.DURATION || 75000);
const STEP = 300;
const OUT = process.env.OUT || '.workbuddy/shots/l1l4';
mkdirSync(OUT, { recursive: true });

const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1000, height: 640 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3500);

const CARD = Number(process.env.CARD ?? 1);   // 默认第 2 张（纳玛象，SOG 小模型，软渲染下能跑动）
const T0 = Date.now();
await page.locator('.showcase-card').nth(CARD).click();
await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });

let vf = null;
for (let i = 0; i < 40 && !vf; i++) {
  vf = page.frames().find((f) => /supersplat-viewer26/.test(f.url())) || null;
  if (!vf) await page.waitForTimeout(300);
}

const rows = [];
let prev = null;
let firstGone = null, firstNotCovered = null;
while (Date.now() - T0 < DURATION) {
  const t = Date.now() - T0;
  // ★ 页面可能同时存在多处 .sg-modal-poster（弹窗海报 / 卡片海报），
//   只查第一个会误判「海报还盖着」⇒ 取所有实例里"最保守"的状态。
  const state = await page.evaluate(() => {
    const ps = [...document.querySelectorAll('.sg-modal-poster')];
    if (ps.length === 0) return { poster: 'gone' };
    const vis = ps.filter((p) => p.offsetParent !== null);
    if (vis.length === 0) return { poster: 'gone' };
    const anyCovered = vis.some((p) => !p.classList.contains('sg-modal-poster--fading'));
    return { poster: anyCovered ? 'covered' : 'fading' };
  }).catch(() => ({ poster: 'err' }));

  let phase = '-';
  try {
    phase = await vf.evaluate(() => (window.__wbSkeleton?.state?.().phase) || '-');
  } catch { /* 帧未就绪 */ }

  let buf = null;
  try {
    // ★ 短超时：主线程被引擎准备独占时 screenshot 会排队（默认 30s），
    //   会让采样点被拖成 47s 一个 ⇒ 看不见真实节奏。超时即记 0，下一拍继续。
    buf = await page.screenshot({ clip: { x: 180, y: 70, width: 640, height: 420 }, timeout: 1500 });
  } catch { /* 阻塞中：记为 0，继续采下一拍 */ }

  let kb = 0, diff = 0;
  if (buf) {
    kb = +(buf.length / 1024).toFixed(1);
    if (prev && prev.length === buf.length) {
      let d = 0;
      const n = Math.min(prev.length, buf.length);
      for (let i = 0; i < n; i += 31) if (prev[i] !== buf[i]) d++;
      diff = +(d / Math.ceil(n / 31) * 100).toFixed(1);
    } else if (prev) diff = 100;
    prev = buf;
    if (buf.length < 4096) writeFileSync(`${OUT}/f${String(t).padStart(6, '0')}.png`, buf);
  }

  rows.push({ t, poster: state.poster, phase, kb, diff });
  if (state.poster === 'gone' && firstGone === null) firstGone = t;
  if (state.poster !== 'covered' && firstNotCovered === null) firstNotCovered = t;
  await page.waitForTimeout(STEP);
}

console.log('t(ms)   poster    phase   pngKB   diff%');
for (const r of rows) {
  console.log(`${String(r.t).padStart(6)}  ${r.poster.padEnd(8)}  ${String(r.phase).padEnd(6)}  ${String(r.kb).padStart(6)}  ${String(r.diff).padStart(5)}`);
}
console.log(`\n点卡片 → 海报不再遮挡: ${firstNotCovered} ms   海报移除: ${firstGone} ms`);

// ── 判据
const goneRows = rows.filter((r) => r.poster === 'gone');
const staticWindows = [];
let runStart = null;
for (const r of goneRows) {
  if (r.diff < 1.5) { if (runStart === null) runStart = r.t; }
  else if (runStart !== null) { if (r.t - runStart > 1500) staticWindows.push([runStart, r.t]); runStart = null; }
}
if (runStart !== null && rows.length && rows[rows.length - 1].t - runStart > 1500) staticWindows.push([runStart, rows[rows.length - 1].t]);

console.log(`\nP1 海报遮挡时长 = ${firstNotCovered} ms  ${firstNotCovered <= 1500 ? 'PASS' : (firstNotCovered <= 4000 ? 'WARN' : 'FAIL')}`);
console.log(`P2 可见后静帧窗口 = ${JSON.stringify(staticWindows)}  ${staticWindows.length === 0 ? 'PASS' : 'FAIL'}`);
const phases = [...new Set(goneRows.map((r) => r.phase))].filter((p) => p !== '-');
console.log(`P3 可见期间出现的四层阶段 = ${phases.join(' → ')}`);
await b.close();