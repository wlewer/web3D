/**
 * 手眼一致性探针（2026-10-29）
 *
 * 要回答的问题：拖商品 Gizmo 时，「光标」和「屏幕上的商品」是不是同一个点？
 *   如果不一致（光标走了 80px、物体只走 40px，或相机偷偷转了一下），
 *   用户看到的就是"飘 / 不跟手 / 抖"——这正是"丝滑"的反面，且和 FPS 无关。
 *
 * 页内每帧记录：最后收到的 pointer 客户端坐标 + 被拖对象的**投影屏幕坐标** + 相机位姿。
 * 于是能算出两个数：
 *   ① err_px = 两者像素距离（误差随拖拽增长 = 跟手性差；稳定小值 = 丝滑）
 *   ② camDrift = 拖拽期间相机位置/轨道目标位移（本该为 0：拖商品不该动相机）
 *      同时记录 Base3DViewer 的 cammove 渲染原因计数——相机每帧被 controls.update() 的
 *      阻尼残余推着走，就会在这里露出来。
 *
 * 用法：node tests/_handeye_probe.mjs   （需 dev server 在 5173）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-handeye';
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
if (page.url().includes('/admin/login')) {
  await page.getByRole('button', { name: /快速登录/ }).first().click({ timeout: 15000 }).catch(() => {});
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

const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;

// 选中商品（列表选中可靠；画布点本体另由 _drag_perf_probe 断言）
const item = page.locator('.sc-institem__main').first();
await item.click({ timeout: 8000 }).catch(() => {});
await page.waitForTimeout(1200);

const gizmoState = () => page.evaluate(() => {
  const tc = window.__scGizmo?.tc;
  return tc ? { axis: tc.axis ?? null, dragging: !!tc.dragging, mode: tc.mode, attached: tc.object?.name ?? null } : null;
});

// 找可抓取的手柄（投影三轴 × 若干半径，命中判据 = tc.axis 非空）
const plan = await page.evaluate(() => {
  const g = window.__scGizmo; const tc = g?.tc; const cam = g.cam();
  if (!tc?.object || !cam) return null;
  const V = cam.position.constructor;
  const r = document.querySelector('canvas').getBoundingClientRect();
  const project = (v) => { const p = v.clone().project(cam); return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height }; };
  const wp = tc.object.getWorldPosition(new V());
  const o = project(wp);
  const dirs = {};
  for (const [n, e] of [['X', [1, 0, 0]], ['Y', [0, 1, 0]], ['Z', [0, 0, 1]]]) {
    const b = project(wp.clone().add(new V(e[0] * 0.5, e[1] * 0.5, e[2] * 0.5)));
    const d = Math.hypot(b.x - o.x, b.y - o.y) || 1;
    dirs[n] = { ux: (b.x - o.x) / d, uy: (b.y - o.y) / d };
  }
  return { origin: o, dirs };
});
if (!plan) { console.log('NO_PLAN（Gizmo 未挂载，无法测）'); await browser.close(); process.exit(1); }

let grab = null;
for (const axis of ['X', 'Y', 'Z']) {
  for (const off of [56, 40, 72, 88, 104]) {
    const d = plan.dirs[axis];
    const sx = plan.origin.x + d.ux * off, sy = plan.origin.y + d.uy * off;
    await page.mouse.move(sx, sy);
    await page.waitForTimeout(140);
    const st = await gizmoState();
    if (st?.axis) { grab = { axis, sx, sy }; break; }
  }
  if (grab) break;
}
console.log('GRAB', JSON.stringify(grab));
if (!grab) { await browser.close(); process.exit(1); }

// ── 页内每帧记录器 ────────────────────────────────────────────────────────────
await page.evaluate(() => {
  const R = { rows: [], pointer: null, running: false };
  window.__he = R;
  window.addEventListener('pointermove', (e) => { R.pointer = { x: e.clientX, y: e.clientY }; }, true);
  const tick = () => {
    requestAnimationFrame(tick);
    if (!R.running) return;
    const g = window.__scGizmo; const tc = g?.tc; const cam = g?.cam();
    if (!tc?.object || !cam) return;
    const r = document.querySelector('canvas').getBoundingClientRect();
    const V = cam.position.constructor;
    const p = tc.object.getWorldPosition(new V()).project(cam);
    const sx = r.left + ((p.x + 1) / 2) * r.width;
    const sy = r.top + ((1 - p.y) / 2) * r.height;
    const oc = window.__editorControls;
    R.rows.push({
      t: Math.round(performance.now()),
      drag: !!tc.dragging,
      obj: [Math.round(sx * 10) / 10, Math.round(sy * 10) / 10],
      ptr: R.pointer ? [Math.round(R.pointer.x * 10) / 10, Math.round(R.pointer.y * 10) / 10] : null,
      camPos: cam.position.toArray().map((v) => Math.round(v * 1e4) / 1e4),
      target: oc ? oc.target.toArray().map((v) => Math.round(v * 1e4) / 1e4) : null,
      ocEnabled: oc ? !!oc.enabled : null,
    });
    if (R.rows.length > 4000) R.running = false;
  };
  requestAnimationFrame(tick);
});

const run = async (label, dx, dy, stepMs) => {
  await page.evaluate(() => { window.__he.rows = []; window.__he.running = true; });
  await page.evaluate(() => {
    const st = window.__scRenderStat; if (st) { st.total = 0; st.skipped = 0; st.reasons = {}; }
  });
  await page.mouse.move(grab.sx, grab.sy);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(grab.sx + (dx * i) / 12, grab.sy + (dy * i) / 12);
    await page.waitForTimeout(stepMs);
  }
  await page.mouse.up();
  await page.waitForTimeout(250);
  const rows = await page.evaluate(() => { window.__he.running = false; return window.__he.rows; });
  const reasons = await page.evaluate(() => ({ ...(window.__scRenderStat?.reasons || {}) }));
  const drag = rows.filter((r) => r.drag && r.ptr);
  const errs = drag.map((r) => Math.hypot(r.obj[0] - r.ptr[0], r.obj[1] - r.ptr[1]));
  const cam0 = drag[0]?.camPos, camN = drag[drag.length - 1]?.camPos;
  const tgt0 = drag[0]?.target, tgtN = drag[drag.length - 1]?.target;
  const dist = (a, b) => (a && b ? Math.round(Math.hypot(...a.map((v, i) => v - b[i])) * 1e3) / 1e3 : null);
  const stepDist = drag.slice(1).map((r, i) => Math.hypot(r.obj[0] - drag[i].obj[0], r.obj[1] - drag[i].obj[1]));
  const summary = {
    label,
    dragFrames: drag.length,
    errPx: { median: errs.length ? +errs.sort((a, b) => a - b)[Math.floor(errs.length / 2)].toFixed(1) : null, max: errs.length ? +Math.max(...errs).toFixed(1) : null },
    camDrift: dist(cam0, camN),
    targetDrift: dist(tgt0, tgtN),
    ocDisabledFrames: drag.filter((r) => r.ocEnabled === false).length,
    objStepPx: { median: stepDist.length ? +stepDist.sort((a, b) => a - b)[Math.floor(stepDist.length / 2)].toFixed(1) : null, max: stepDist.length ? +Math.max(...stepDist).toFixed(1) : null },
    reasons,
  };
  fs.writeFileSync(`${OUT}/${label}.rows.json`, JSON.stringify(rows, null, 1));
  console.log('HE', JSON.stringify(summary));
  return summary;
};

// 慢拖（每步 90ms：排除"来不及画"的干扰，只看几何一致性）
const slow = await run('slow-90ms', 260, 0, 90);
// 回位后快拖（每步 25ms：接近真实手势）
await run('back', -260, 0, 60);
const fast = await run('fast-25ms', 260, 0, 25);
console.log('RESULT', JSON.stringify({ slow, fast }));
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ grab, plan, slow, fast }, null, 2));

await page.locator('canvas').first().screenshot({ path: `${OUT}/final.png`, timeout: 20000 }).catch(() => {});
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await browser.close();
console.log('WROTE', `${OUT}/report.json`);
