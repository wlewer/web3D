/**
 * ★「海报 → L1」到底耗时多久？—— 真实 /showcase 链路计时（2026-10-05）
 *
 * ── 用户诉求 ────────────────────────────────────────────────────────────────
 *   「海报到 L1 这一步显示有 10 秒之久，最长 10 来秒最少也要 5 秒。这个太久等待了。
 *     咱们做这种图案渲染效果就是不让模型加载过程当中干等待。」
 *
 * ── 为什么必须实测而不是读代码猜 ────────────────────────────────────────────
 *   候选成因至少有 4 个，各自修法完全不同，猜错就是白改：
 *     (a) `viewer:first-frame` 来得太晚（它是 **gsplat 系统的 frame:ready**，
 *         语义是"资源终态就绪"，不是"第一帧画出来了" —— m12-entry.js:496 注释自己写了
 *         「启用 locklod 后 = 终态已就绪」）；
 *     (b) 引擎四层（L1 微尘）其实早就开始画了，但海报盖着 ⇒ 用户干等；
 *     (c) settle 常数太大（wbNative=350ms；否则 300/700ms + 体积加成 ≤6000ms）；
 *     (d) L1 平台期本身太长（L1_MIN_WATCH_MS=3000 / HOLD_MAX_MS=12000）。
 *   本脚本把 4 个时间点都打出来，一眼看出是哪一段。
 *
 * ── 打点 ────────────────────────────────────────────────────────────────────
 *   T0 点卡片
 *   T1 引擎四层开跑（iframe 内 __wbPhase.phase 首次非 'off'）← 观众**本可以**看到的第一刻
 *   T2 父页收到 viewer:first-frame（控制台无日志 ⇒ 用 iframe 内 hook 抓）
 *   T3 海报开始淡出（console: 「revealPoster 开始揭幕」）
 *   T4 海报移除（console: 「海报纸已移除」）
 *   T5 L2 开始（__wbPhase.phase 首次 'L2'）
 *
 * 用法：node scripts/_probe-poster-l1.mjs  [NAME=<卡片名片段>]
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const NAME = process.env.NAME || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

const T0 = Date.now();
const marks = {};
const mark = (k, t = Date.now()) => { if (!marks[k]) marks[k] = t - T0; };
const rel = (k) => (marks[k] === undefined ? '—' : `${marks[k]}ms`);

page.on('console', (m) => {
  const s = m.text();
  if (s.includes('revealPoster 开始揭幕')) mark('T3_海报开始淡出');
  if (s.includes('海报纸已移除')) mark('T4_海报移除');
  if (s.includes('first-frame settle 完成')) mark('T3b_settle完成');
  if (s.includes('⚠️ revealPoster 早退')) console.log('  ⚠ ' + s.slice(0, 120));
});

/**
 * ★ 布点：addInitScript 会注入**每一个 frame**（含 viewer iframe）。
 *   · 顶层：收 `viewer:first-frame`（viewer 用 parent.postMessage 发给 ShowcasePage）。
 *   · iframe：读 `__wbPhase`（m15 每帧回写的四层相位真源）⇒ 拿到"观众本可看到"的第一刻。
 *   跨 frame 时间一律用 Date.now()（performance.now() 的 origin 各 frame 不同，不可比）。
 */
await page.addInitScript(() => {
  window.__wbTrace = { firstFrame: 0, l1: 0, l2: 0, l4: 0 };
  window.addEventListener('message', (e) => {
    if (e.data === 'viewer:first-frame' && !window.__wbTrace.firstFrame) {
      window.__wbTrace.firstFrame = Date.now();
    }
  });
});

/** ★ 网络打点：把「viewer 启动」与「模型下载」分开 —— 两者修法完全不同 */
const net = [];
page.on('request', (r) => {
  net.push({ url: r.url(), t0: Date.now(), t1: 0, size: 0, done: false });
});
// ★ 用 response 的 content-length 取体积：`request.body()`/response.body() 在带缓存的
//   开发服务器下常返回空（实测 422 条全 done 但 size 全 0 ⇒ 过滤后一条不剩），
//   而 content-length 是服务端声明的，拿得到就够用来区分「viewer bundle」与「模型本体」。
page.on('response', (res) => {
  const rec = net.find((x) => x.url === res.url() && !x.done);
  if (!rec) return;
  rec.done = true; rec.t1 = Date.now();
  const cl = res.headers()['content-length'];
  rec.size = cl ? Number(cl) : 0;
  rec.status = res.status();
});

await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await sleep(1500);
const cardName = await page.evaluate(() => {
  const c = document.querySelector('.showcase-card');
  if (!c) return '(未找到)';
  const t = c.getAttribute('title') || c.textContent || '';
  return String(t).trim().slice(0, 60);
});
console.log(`  卡片：${cardName}`);

console.log(`T0 进入 /showcase 并点开第一张卡片（NAME=${NAME || '(第一张)'}）`);
if (NAME) await page.getByText(NAME, { exact: false }).first().click();
else await page.locator('.showcase-card').first().click();
const T0c = Date.now();

// 轮询 iframe 内的四层相位
const poll = async () => {
  for (let i = 0; i < 300; i += 1) {
    const s = await page.evaluate(() => {
      const out = { ff: 0, l1: 0, l2: 0, l4: 0, phase: null };
      // 顶层：viewer:first-frame
      if (window.__wbTrace && window.__wbTrace.firstFrame) out.ff = window.__wbTrace.firstFrame;
      // iframe：四层相位
      for (const f of Array.from(document.querySelectorAll('iframe'))) {
        try {
          const w = f.contentWindow;
          if (!w || !w.__wbTrace) continue;
          const ph = w.__wbPhase;
          if (ph && ph.phase && ph.phase !== 'off') {
            if (!w.__wbTrace.l1 && ph.phase === 'L1') w.__wbTrace.l1 = Date.now();
            if (!w.__wbTrace.l2 && ph.phase === 'L2') w.__wbTrace.l2 = Date.now();
            if (!w.__wbTrace.l4 && ph.phase === 'L4') w.__wbTrace.l4 = Date.now();
          }
          out.l1 = w.__wbTrace.l1; out.l2 = w.__wbTrace.l2; out.l4 = w.__wbTrace.l4;
          out.phase = ph ? ph.phase : null;
        } catch (e) { /* iframe 重建中 */ }
      }
      return out;
    }).catch(() => null);
    if (s) {
      if (s.ff) mark('T2_viewer:first-frame', s.ff);
      if (s.l1) mark('T1_四层L1开跑', s.l1);
      if (s.l2) mark('T5_L2开始', s.l2);
      if (s.l4) mark('T6_L4终态', s.l4);
      if (s.l4 && marks['T4_海报移除']) break;
    }
    if (marks['T4_海报移除'] && marks['T5_L2开始']) break;
    await sleep(300);
  }
};
await poll();

console.log('\n══════ 时间线（相对「点卡片」）══════');
console.log(`  T1 引擎四层 L1 开跑（观众本可看到的第一刻） : ${rel('T1_四层L1开跑')}`);
console.log(`  T3 海报开始淡出（revealPoster）            : ${rel('T3_海报开始揭幕') ?? rel('T3_海报开始淡出')}`);
console.log(`  T4 海报移除（模型完全无遮挡）              : ${rel('T4_海报移除')}`);
console.log(`  T5 四层进入 L2（开始填充写实）             : ${rel('T5_L2开始')}`);
console.log(`  T6 四层进入 L4（终态）                     : ${rel('T6_L4终态')}`);
console.log(`  T2 是否收到 viewer:first-frame             : ${marks['T2_viewer:first-frame'] ? '是' : '否（未抓到）'}`);

const t1 = marks['T1_四层L1开跑'], t4 = marks['T4_海报移除'];
if (t1 !== undefined && t4 !== undefined) {
  console.log(`\n  ★ 干等时长（L1 已开跑 → 海报才揭开）= ${t4 - t1}ms  ← 这段时间观众在盯海报，模型其实已经在画`);
}
/** 只挑"大件"：模型本体 + viewer bundle，按完成时刻排序 */
console.log(`\n  [诊断] 捕获请求 ${net.length} 条，其中已完成 ${net.filter((r) => r.done).length} 条`);
const big = net.filter((r) => r.size > 150 * 1024);
big.sort((a, b) => a.t1 - b.t1);
console.log('\n══════ 大件网络（**点卡片之后**，相对「点卡片」）══════');
for (const r of big.filter((x) => x.t1 >= T0c).sort((a, b) => b.size - a.size).slice(0, 12)) {
  console.log(`  +${String(r.t1 - T0c).padStart(6)}ms  ${(r.size / 1048576).toFixed(2)}MB  ${r.url.replace(BASE, '').slice(0, 92)}`);
}
console.log('\n══════════════════════════════════════════════════════════════════════');
await browser.close();
