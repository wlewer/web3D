/**
 * ★★★ Spark 卸载期 unhandled rejection 取证 + 修复验证（2026-10-02）
 *
 * 已坐实的根因（源码级，非猜测）：
 *  · spark.module.js:8930 `_SplatWorker.dispose()`：worker.terminate() 后把**全部在途
 *    message promise** 一律 `reject(new Error("Worker terminate"))`。这些 promise 被
 *    Spark 内部多条并行 call 链 await，任意一条没接 .catch() 就是 unhandled rejection。
 *  · spark.module.js:14425 `readbackDepth()`：`if (!current.target) throw new Error("No target")`
 *    调用链 `driveSort ← async updateInternal`，dispose/上下文丢失竞态下必然抛。
 *
 * 触发窗口（实测定标）：**加载中途卸载**（此时排序 worker 有在途调用）。
 *   稳态小模型卸载是干净的（0 条）⇒ 「只在卸载窗口出现 = 可预期竞态噪音」。
 *
 * 校验修复：unmount 后 `window.__wbSparkTeardown` 的 swallowed 计数应 > 0，
 *          且页面内 unhandledrejection 记录应为 0（被守卫精准吞掉）。
 *
 * 用法：node scripts/probe-spark-dispose.mjs
 */
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const OUT = resolve(__dirname, '.logs/spark-decay.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const COLLECTOR = () => {
  const w = window;
  w.__wbErr = [];
  w.__wbPhase = 'boot';
  const push = (kind, e) => {
    const reason = e && e.reason !== undefined ? e.reason : e;
    const msg = String((reason && reason.message) || (reason && reason.reason) || String(reason) || '').slice(0, 240);
    const stack = String((reason && reason.stack) || '').split('\n').slice(0, 8).join(' | ');
    const cls = (reason && reason.constructor && reason.constructor.name) || typeof reason;
    w.__wbErr.push({ kind, phase: w.__wbPhase, t: Math.round(performance.now()), msg, cls: String(cls).slice(0, 40), stack: stack.slice(0, 600), guarded: false });
  };
  // ★ 延后一拍再记（setTimeout 0）：本 listener 由 addInitScript 注入，**先于**守卫注册，
  //   同步读 ev.defaultPrevented 还是 false。等所有同步 listener（含 sparkTeardownGuard）
  //   跑完后才落库，才能把「被守卫吞掉的」与「真正外泄的」区分开（2026-10-02 踩坑）。
  w.addEventListener('unhandledrejection', (ev) => {
    setTimeout(() => {
      push('unhandledrejection', ev);
      const last = w.__wbErr[w.__wbErr.length - 1];
      if (last) last.guarded = ev.defaultPrevented === true;
    }, 0);
  });
  w.addEventListener('error', (ev) => {
    if (ev.target && ev.target !== w && ev.target.tagName) return;
    push('pageerror', ev.error || ev.message);
  });
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const lines = [];
const log = (s) => { console.log(s); lines.push(s); };

try {
  await mkdir(dirname(OUT), { recursive: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });

  // ── Phase mount + steady ─────────────────────────────────────────────
  const page = await ctx.newPage();
  await page.addInitScript(COLLECTOR);
  await page.goto(`${BASE}/showcase?engine=spark`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.showcase-card', { timeout: 30000 });
  await page.evaluate(() => { window.__wbPhase = 'mount'; });
  // ★ 卡片必须用页面内 .click()：Playwright actionability 会误判（2026-10-02 踩坑）
  await page.evaluate(() => { document.querySelectorAll('.showcase-card')[10]?.click(); });
  let up = false;
  for (let i = 0; i < 20; i += 1) {
    up = await page.evaluate(() => document.querySelectorAll('canvas').length > 0).catch(() => false);
    if (up) break;
    await sleep(1000);
  }
  log(`canvas 出现 = ${up}`);
  // ★ canvas 起不来时必须有原因（否则「0 错误」是无效样本的假绿，2026-10-02 踩坑）
  if (!up) {
    const why = await page.evaluate(() => ({
      modal: !!document.querySelector('.showcase-card'),
      canvases: document.querySelectorAll('canvas').length,
      body: (document.body && document.body.innerText || '').slice(0, 300),
    })).catch(() => null);
    log(`  ⚠ canvas 未出现，页面状态 = ${JSON.stringify(why)}`);
    const errs = (await page.evaluate(() => window.__wbErr || [])).slice();
    for (const e of errs) log(`      [${e.kind}] (${e.cls}) ${e.msg}`);
  }
  await page.evaluate(() => { window.__wbPhase = 'steady'; });
  await sleep(8000);
  const steady = (await page.evaluate(() => window.__wbErr || [])).slice();
  log(`\n── Phase steady（8s 运行期）错误数 = ${steady.length} ──`);
  for (const e of steady) log(`    [${e.kind}] (${e.cls}) ${e.msg}\n        ${e.stack}`);
  await page.close();

  // ── Phase unmount：★ 加载中途卸载（真·命中用户栈的窗口）──────────────────
  // ★ 该错误时敏感（排序 worker 必须在途）⇒ 单轮命中率低，跑多轮叠加取证。
  // ★ 每轮开**新页面**：同一 page 里反复 goto 后 canvas 起不来（SwiftShader 上下文/内存
  //   压力，2026-10-02 实测），新页面才能复刻上面 phase1 的成功路径。
  const ROUNDS = 4;
  const rounds = [];
  for (let r = 0; r < ROUNDS; r += 1) {
    const p2 = await ctx.newPage();
    await p2.addInitScript(COLLECTOR);
    const rGl = [];
    p2.on('console', (m) => { if (m.text().includes('sparkTeardownGuard')) rGl.push(`[${m.type()}] ${m.text().slice(0, 220)}`); });
    await p2.goto(`${BASE}/showcase?engine=spark`, { waitUntil: 'domcontentloaded' });
    await p2.waitForSelector('.showcase-card', { timeout: 30000 });
    await p2.evaluate(() => { document.querySelectorAll('.showcase-card')[10]?.click(); });
    // ★ 命中窗口 = 「canvas 起来后 0~3s」：太早卸载什么都没加载（无在途 worker），
    //   太晚（稳态）排序 worker 空闲也不会 reject。
    let ok = false;
    for (let k = 0; k < 20 && !ok; k += 1) {
      ok = await p2.evaluate(() => document.querySelectorAll('canvas').length > 0).catch(() => false);
      if (ok) break;
      await sleep(1000);
    }
    await sleep(3000);
    const midCanvas = await p2.evaluate(() => document.querySelectorAll('canvas').length);
    const closed = await p2.evaluate(() => {
      const b = document.querySelector('.sg-modal-close-btn');
      if (b) { b.click(); return true; }
      return false;
    });
    await sleep(6000);
    const recs = await p2.evaluate(() => window.__wbErr || []);
    const sw = await p2.evaluate(() => window.__wbSparkTeardown || null);
    rounds.push({ recs, sw, rGl });
    log(`  round#${r + 1}: canvas=${midCanvas} ✕=${closed}｜错误 ${recs.length}｜守卫吞 ${sw ? sw.swallowed : 0}｜${JSON.stringify(sw && sw.recent)}`);
    for (const e of recs) log(`      [${e.kind}] (${e.cls}) ${e.msg}\n         ${e.stack.slice(0, 320)}`);
    for (const g of rGl) log(`      guard: ${g}`);
    await p2.close().catch(() => {});
  }
  const after = rounds.flatMap((x) => x.recs);
  const guard = rounds.map((x) => x.sw).find(Boolean) || null;
  const guardLog = rounds.flatMap((x) => x.rGl);
  log(`\n── Phase unmount（加载中途卸载 ×${ROUNDS} 轮，观察 8s/轮） ──`);
  log(`  各轮 canvas/✕ 见上；合计错误 ${after.length} 条`);
  log(`  页面内错误数 = ${after.length}`);
  for (const e of after) log(`    [${e.kind}] (${e.cls}) ${e.msg}\n        ${e.stack}`);
  log(`  ★ 守卫统计 __wbSparkTeardown = ${JSON.stringify(guard)}`);
  log(`  ★ 守卫决策链:`);
  for (const g of guardLog) log(`      ${g}`);

  log('\n════ 判定 ════');
  log(`  稳态错误 = ${steady.length}  → ${steady.length === 0 ? '✅ 运行期干净（两类错误只出在卸载窗口）' : '❌ 运行期也在刷，属真 bug'}`);
  const swallowed = guard ? guard.swallowed : 0;
  // ★ 只数「没被守卫 preventDefault」的，被吞的不算外泄
  const remain = after.filter((e) => e.kind === 'unhandledrejection' && !e.guarded).length;
  const swallowedByUs = after.filter((e) => e.kind === 'unhandledrejection' && e.guarded).length;
  log(`  卸载期被守卫吞掉 = ${swallowed} 条（页面内标记 guarded=${swallowedByUs} 条），仍外泄 = ${remain} 条`);
  log(`  → ${swallowed > 0 && remain === 0 ? '✅ 修复生效：卸载期噪音已精准吞掉并留痕，无外泄' : '❌ 仍有外泄，需继续修'}`);

  await writeFile(OUT, lines.join('\n'), 'utf8');
  log(`\n日志已写入: ${OUT}`);
} catch (e) {
  log(`FATAL ${e && e.stack}`);
} finally {
  await browser.close().catch(() => {});
}
