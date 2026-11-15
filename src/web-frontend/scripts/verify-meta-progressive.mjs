/**
 * ★ meta.json(SOG) 渐进管线端到端闸门（2026-10-03）
 *
 * ── 为什么需要这条闸门 ────────────────────────────────────────────────────
 *   项目里「PLY 的四层渐进」有大量验收（loadGaussianProgressive 那条链），
 *   但 **meta.json / SOG 走的是另一条实现**（`loadSogs.ts`），长期没有端到端断言。
 *   2026-10-03 实测：小 SOG 包完整走通，大 SOG 包（173 万点）在剪影期极慢
 *   ⇒ 若无此闸门，「SOG 四层渐进还能不能用」只能靠肉眼看日志，属判据空白。
 *
 * ── 判据（小包必须走完全程）──────────────────────────────────────────────
 *   S1 面板出现「骨架先行」（剪影层确实起来了）
 *   S2 出现「渐进拼接 … 上屏」（剪影分批上屏）
 *   S3 出现「骨架退场」且 reach 100%（**终态全量红线**：SOG 也不许漏点）
 *   S4 全程零 pageerror / 零 console.error
 *
 * ── ★ 大点数 SOG（≥百万级）已知性能悬崖（2026-10-03 实测，非本闸门判据）────
 *   剪影期 = **1 次全池扫描 + 最多 4 轮配额加密**，每轮都是 O(pool) 全量扫描。
 *   实测 173 万点约 13k 点/秒 ⇒ 单次全池扫描约 2 分钟 ⇒ 最坏 5 遍 ≈ 10 分钟。
 *   期间 `reportPct` 被单调闸门压在 92、stage 只打 4 条「渐进拼接」
 *   ⇒ **进度条静止 + 日志静默**，观感＝「卡死」（实测 180s 零推进、零报错）。
 *   ⇒ 已在 `loadSogs.ts` 埋 `?wbsogdbg=1` 诊断开关（写 `window.__sogTrace`），
 *     需要定位时用它取执行轨迹，不必再靠猜。
 *
 * 用法：node scripts/verify-meta-progressive.mjs
 */
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 小 SOG 包（13 万点，属性图合计 ≈1.6MB）：足够小 ⇒ 能完整走完，适合当闸门 */
const SOG = process.env.SOG_URL || '/models/converted/0fa2d803-0ed6-4830-9bb8-438e75e6a1b1/meta.json';

let fail = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '  ✅' : '  ❌'} ${n}${x ? ' — ' + x : ''}`); if (!ok) fail += 1; };

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 620 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e && e.message).slice(0, 180)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console.error: ' + m.text().slice(0, 180)); });
  await page.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  await page.fill('input[placeholder="或输入任意 /models/xxx.ply"]', SOG);
  await sleep(300);
  await page.getByRole('button', { name: /重新加载/ }).click();

  const readLogs = () => page.evaluate(() => (document.body.innerText || '')
    .split('\n').map((x) => x.trim()).filter((x) => /^\[\d+\.\d+s\]/.test(x)));

  let logs = [];
  for (let i = 0; i < 40; i += 1) {
    await sleep(1000);
    logs = await readLogs();
    if (logs.some((l) => /骨架退场/.test(l))) break;
  }
  const has = (re) => logs.some((l) => re.test(l));
  console.log(`\n════ meta.json(SOG) 端到端 ════（${SOG}）`);
  logs.slice(-8).forEach((l) => console.log('  ' + l));
  check('S1 剪影层起来了（面板出现「骨架先行」）', has(/骨架先行/));
  check('S2 剪影分批上屏（「渐进拼接 … 上屏」）', has(/渐进拼接/));
  check('★ S3 走到终态全量并退场（「骨架退场」+ 100%，红线：SOG 也不许漏点）',
    has(/骨架退场/) && has(/100%/),
    has(/骨架退场/) ? '' : '未出现「骨架退场」（40s 内未走完）');
  check('S4 全程零 pageerror / 零 console.error', errs.length === 0, errs.slice(0, 2).join(' | '));
  console.log(`\n${fail === 0 ? '✅ meta.json 渐进管线端到端通过' : `❌ ${fail} 项未通过`}`);
} catch (e) {
  console.log(`FATAL ${e && e.stack}`);
  fail += 1;
} finally {
  await browser.close().catch(() => {});
}
process.exit(fail === 0 ? 0 : 1);
