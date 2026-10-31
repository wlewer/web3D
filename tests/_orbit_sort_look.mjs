/**
 * 环绕拖拽期「排序节流 vs 完全不排序」取证（2026-10-29）
 *
 * 背景：8M 高斯一次排序 ≈188ms，收尾还有 getBufferSubData 同步读回（实测单次 60~90ms，
 * 忙时把主线程/合成压到 700ms+）。手势期已经改成「先出画、次序稍后补」，但排序本身
 * 仍按 240ms 跑。要不要在手势期彻底不排？这是画质问题，不能只靠帧率数字决定，
 * 所以这里同时产出两组证据：
 *   ① 帧率/最大空洞（不带截图，纯数字，两种节流各测两次）
 *   ② 拖拽中途的真实画面截图（带截图，肉眼比对次序错乱到什么程度）
 * 判据：只有「完全不排序」的画面在拖拽中看不出Inside-out/穿帮，才允许把手势期节流放到 600s。
 *
 * 用法：node tests/_orbit_sort_look.mjs        （需 dev server 在 5173）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-orbit-look';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(6000);

// 页内真实出画计量（与 _drag_perf_probe 同口径）
await page.evaluate(() => {
  window.__scRenderStat = window.__scRenderStat || { total: 0, skipped: 0, reasons: {} };
});
const reset = () => page.evaluate(() => {
  const st = window.__scRenderStat;
  st.total = 0; st.skipped = 0; st.reasons = {};
  st.paints = 0; st.locked = 0; st.maxPaintGap = 0; st.paintGaps = []; st.lastPaint = 0; st.sortMs = 0;
});
const readStat = () => page.evaluate(() => {
  const st = window.__scRenderStat;
  const gaps = st.paintGaps || [];
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    paints: st.paints || 0,
    locked: st.locked || 0,
    maxPaintGap: st.maxPaintGap || 0,
    p95PaintGap: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : null,
    sortInterval: st.sortInterval ?? null,
    reasons: st.reasons,
  };
});
const azim = () => page.evaluate(() => {
  const g = window.__scGizmo;
  const cam = g?.cam?.();
  const oc = window.__editorControls;
  if (!cam || !oc) return null;
  const dx = cam.position.x - oc.target.x;
  const dz = cam.position.z - oc.target.z;
  return +((Math.atan2(dz, dx) * 180) / Math.PI).toFixed(2);
});

const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
// 环绕起点避开画面正中：正中那一带可能落 Gizmo（拖到中心点手柄就变成位移而不是转镜头）
const ox = cx - 260;
const oy = cy + 220;

// 一次环绕拖：STEPS 步 × STEP_MS ≈ 500ms，横向 18px/步（≈0.3°/px ⇒ 共 ~65° 方位角）
const STEPS = 12;
const STEP_MS = 40;
const orbitDrag = async (shotAt) => {
  await page.mouse.move(ox, oy);
  await page.mouse.down();
  const t0 = Date.now();
  for (let k = 1; k <= STEPS; k += 1) {
    await page.mouse.move(ox + 18 * k, oy);
    if (shotAt === k) await page.screenshot({ path: `${OUT}/${shotAtLabel}.png` });
    await page.waitForTimeout(STEP_MS);
  }
  await page.mouse.up();
  return Date.now() - t0;
};
let shotAtLabel = '';

const SETTINGS = [
  { ms: 240, tag: 'throttle-240' },    // 现状：手势期仍按 240ms 排序
  { ms: 600_000, tag: 'frozen-drag' }, // 候选：手势期完全不排序
];

const report = [];
for (const s of SETTINGS) {
  await page.evaluate((v) => { window.__scForceSortMs = v; }, s.ms);
  await page.waitForTimeout(400);

  // ① 纯帧率两次（不截图，避免 CDP 截图本身干扰）
  const runs = [];
  for (let i = 0; i < 2; i += 1) {
    await page.mouse.move(ox, oy);        // 归位，避免指针停在画布外
    await page.waitForTimeout(900);
    await reset();
    const a0 = await azim();
    const wall = await orbitDrag(null);
    const st = await readStat();
    runs.push({ ...st, wallMs: wall, paintHz: +(st.paints * 1000 / wall).toFixed(1), dAzim: a0 !== null ? +((await azim()) - a0).toFixed(2) : null });
    await page.waitForTimeout(1200);
  }

  // ② 拖拽中途截图（画面代价的唯一证据）
  await page.waitForTimeout(900);
  shotAtLabel = `${s.tag}-mid-drag`;
  await orbitDrag(8);
  await page.waitForTimeout(1800);        // 等手势结束后的补排序落画
  await page.screenshot({ path: `${OUT}/${s.tag}-settled.png` });

  report.push({ tag: s.tag, ms: s.ms, runs });
  console.log(`\n== ${s.tag} (minSortIntervalMs=${s.ms}) ==`);
  runs.forEach((r, i) => console.log(`  run${i} ${JSON.stringify(r)}`));
}

await page.evaluate(() => { window.__scForceSortMs = undefined; });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/reference-settled.png` });

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
console.log(`\nWROTE ${OUT}`);
await browser.close();
