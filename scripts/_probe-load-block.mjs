/**
 * _probe-load-block.mjs —— 「点卡片 → 海报移除」这段时间到底被谁占掉（主线程阻塞取证）
 *
 * ── 背景 ───────────────────────────────────────────────────────────────────
 *   _probe-l1-timeline 实测（流式卡 #1, 24.4MB, headless 软渲染）：
 *     first-frame settle 完成 @ 5.3s  → 海报**开始**淡出
 *     海报纸已移除          @ 23.7s  ← 早了 240ms 的定时器**拖了 18s 才执行**
 *   唯一解释：主线程被模型准备（解码/上传/显形序重排）**连续阻塞**，定时器排不上队。
 *
 * ── 本探针 ─────────────────────────────────────────────────────────────────
 *   ① 在父页装 rAF 心跳（父页与 iframe 同线程）⇒ 阻塞时 rAF 停摆，可直接量出**卡顿时长**。
 *   ② 同时用「探针自身 evaluate 的往返延迟」交叉验证（双通道，防单点误判）。
 *   ③ 支持 A/B：`MODE=1`（四层开）vs `MODE=direct`（引擎原生，mods 全关）
 *      ⇒ 才能判定「这 18s 是引擎解码固有，还是我们 m13~m24 加的」。
 *
 * 用法：CARD_IDX=1 MODE=1 node scripts/_probe-load-block.mjs
 *       CARD_IDX=1 MODE=direct node scripts/_probe-load-block.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const CARD_IDX = Number(process.env.CARD_IDX ?? 1);
const MODE = process.env.MODE || '1';
const MAX_MS = Number(process.env.MAX_MS || 90000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();

let T0 = 0;
const logs = [];
const stamp = (src, text) => logs.push({ dt: Date.now() - T0, src, text: String(text).slice(0, 110) });
const hook = (target, tag) => {
  target.on('console', (m) => {
    const t = m.text();
    if (/引擎相机广播开关|\[wb:path\]|\[wb:loop\]/.test(t)) return;
    if (/Showcase|wb:|first-frame|viewer:/.test(t)) stamp(tag, t);
  });
  target.on('pageerror', (e) => stamp(tag, 'PAGEERROR ' + e.message));
};
hook(page, 'parent');

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  // ★ 渲染模式 A/B：写入 localStorage 后重载（ShowcasePage:745 读 wb:mode）
  await page.evaluate((m) => { try { localStorage.setItem('wb:mode', m); } catch { } }, MODE);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(3500);
  console.log(`  模式 wb:mode = ${MODE}`);

  // ① rAF 心跳（父页）
  await page.evaluate(() => {
    window.__rafLog = [];
    const tick = () => { window.__rafLog.push(Math.round(performance.now())); if (window.__rafLog.length < 100000) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });

  T0 = Date.now();
  await page.evaluate((i) => { document.querySelectorAll('.showcase-card')[i].click(); }, CARD_IDX);
  stamp('probe', `点卡片 #${CARD_IDX}`);

  // ② 轮询：自带往返延迟测量
  const poll = [];
  let posterGone = null, firstFrameAt = null, revealAt = null;
  while (Date.now() - T0 < MAX_MS) {
    const wantAt = Date.now();
    let r = null;
    try {
      r = await page.evaluate(() => ({
        now: Math.round(performance.now()),
        raf: window.__rafLog ? window.__rafLog.length : -1,
        poster: (() => {
          const el = document.querySelector('.sg-modal-poster');
          if (!el) return 'gone';
          const cs = getComputedStyle(el);
          return cs.display === 'none' ? 'gone' : (cs.opacity === '0' ? 'zero' : 'visible');
        })(),
      }));
    } catch (e) { r = null; }
    const dt = Date.now() - T0;
    const rtt = Date.now() - wantAt;
    poll.push({ dt, rtt, ...(r || {}) });
    if (r && r.poster === 'gone' && posterGone === null) posterGone = dt;
    const ff = logs.find((l) => /first-frame|revealPoster 开始揭幕/.test(l.text));
    const rv = logs.find((l) => /revealPoster 开始揭幕/.test(l.text));
    if (ff && firstFrameAt === null) firstFrameAt = ff.dt;
    if (rv && revealAt === null) revealAt = rv.dt;
    if (posterGone !== null && Date.now() - T0 > posterGone + 1500) break;
    await sleep(200);
  }

  // rAF 停摆窗口
  const raf = await page.evaluate(() => window.__rafLog || []);
  const gaps = [];
  for (let i = 1; i < raf.length; i++) { const g = raf[i] - raf[i - 1]; if (g > 400) gaps.push({ at: raf[i - 1], gap: g }); }
  const maxGap = gaps.reduce((a, b) => (b.gap > (a ? a.gap : 0) ? b : a), null);

  console.log('\n=== 结果 ===');
  console.log(`  revealPoster 开始揭幕   @ ${revealAt === null ? '—' : revealAt + 'ms'}`);
  console.log(`  海报移除（DOM .sg-modal-poster 消失）@ ${posterGone === null ? '未观察到' : posterGone + 'ms'}`);
  console.log(`  rAF 帧数 = ${raf.length}，>400ms 的停摆 ${gaps.length} 次`);
  if (maxGap) console.log(`  最长停摆 = ${maxGap.gap}ms（起点 performance.now()=${maxGap.at}）`);
  const big = gaps.filter((g) => g.gap > 800);
  console.log(`  >800ms 停摆：${big.map((g) => g.gap + 'ms').join(' , ') || '无'}`);
  const rtts = poll.filter((p) => p.rtt > 400);
  console.log(`  evaluate 往返 >400ms：${rtts.length} 次，最长 ${Math.max(0, ...poll.map((p) => p.rtt))}ms`);
  console.log('\n=== console（关键行）===');
  for (const l of logs.slice(0, 40)) console.log(`  +${String(l.dt).padStart(6)}ms [${l.src}] ${l.text}`);
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
