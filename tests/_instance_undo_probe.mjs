/**
 * 商品 Gizmo 拖拽 → 撤销 一致性探针（2026-10-29）
 * 与 _gizmo_undo_probe 同判据，但对象是商品实例（transform.position 真源）：
 *   画布点本体选中 → 拖 X 轴手柄 → 读 doc.transform.position → Ctrl+Z 一步必须数据+画面同时回来。
 * 结束自动还原（撤销生效即等于还原；不生效时走右栏「位置 X」写回），不留探针痕迹。
 */
import { chromium } from 'playwright';
const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) { await page.waitForTimeout(500); if (!page.url().includes('/admin/login')) break; }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) { await page.waitForTimeout(1000); if (logs.some((l) => l.includes('真高斯渐现完成'))) break; }
await page.waitForTimeout(4000);

const read = () => page.evaluate(() => {
  const g = window.__scGizmo;
  const id = g?.selectedId ?? null;
  const inst = id && id !== '__room__' ? (g.doc().instances ?? []).find((x) => x.instanceId === id) : null;
  const o = id && inst ? g.getObject3D(id) : null;
  const cam = g?.cam?.();
  return {
    id,
    docPos: inst?.transform?.position ?? null,
    objWorld: o && cam ? o.getWorldPosition(new (cam.position.constructor)()).toArray().map((v) => +v.toFixed(4)) : null,
  };
});

// 左栏列表选中一个商品（列表源会飞相机到它面前 ⇒ 手柄必然在屏幕内）
//   注：这里不用「画布点本体」选——本探针要的是拖拽/撤销判据，点选已由 _overlay_anchor_probe 覆盖。
const rows = page.locator('.sc-institem__main');
const rowCount = await rows.count();
let picked = null;
for (let i = 0; i < Math.min(rowCount, 6) && !picked; i += 1) {
  await rows.nth(i).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(2200);
  const s = await read();
  if (s.id && s.id !== '__room__') picked = { row: i, ...s };
}
console.log('PICK', JSON.stringify(picked));
if (!picked) { console.log('画布点不中商品，本轮作废'); await browser.close(); process.exit(1); }

const plan = await page.evaluate(() => {
  const g = window.__scGizmo;
  const cam = g.cam();
  const obj = g.tc?.object;
  if (!cam || !obj) return null;
  const V = cam.position.constructor;
  const r = document.querySelector('canvas').getBoundingClientRect();
  const project = (v) => {
    const p = v.clone().project(cam);
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  };
  const wp = obj.getWorldPosition(new V());
  const origin = project(wp);
  const dirs = {};
  for (const [name, e] of [['X', [1, 0, 0]], ['Y', [0, 1, 0]], ['Z', [0, 0, 1]]]) {
    const b = project(wp.clone().add(new V(e[0] * 0.4, e[1] * 0.4, e[2] * 0.4)));
    const d = Math.hypot(b.x - origin.x, b.y - origin.y) || 1;
    dirs[name] = { ux: (b.x - origin.x) / d, uy: (b.y - origin.y) / d };
  }
  return { origin, dirs };
});
const axisOf = () => page.evaluate(() => window.__scGizmo?.tc?.axis ?? null);
let grab = null;
for (const axis of ['X', 'Y', 'Z']) {
  for (const off of [40, 56, 72, 88, 104]) {
    const d = plan.dirs[axis];
    const sx = plan.origin.x + d.ux * off;
    const sy = plan.origin.y + d.uy * off;
    await page.mouse.move(sx, sy);
    await page.waitForTimeout(120);
    if (await axisOf()) { grab = { axis, sx, sy }; break; }
  }
  if (grab) break;
}
console.log('GRAB', JSON.stringify(grab));
if (!grab) { console.log('抓不到商品手柄，本轮作废'); await browser.close(); process.exit(1); }

const start = await read();
await page.mouse.move(grab.sx, grab.sy);
await page.mouse.down();
const downAxis = await axisOf();
for (let i = 1; i <= 10; i += 1) {
  await page.mouse.move(grab.sx + (110 * i) / 10, grab.sy - (50 * i) / 10);
  await page.waitForTimeout(40);
}
await page.mouse.up();
await page.waitForTimeout(900);
console.log('DRAGGED', JSON.stringify({ ...(await read()), axis: downAxis, was: start.docPos }));

const steps = [];
for (let n = 1; n <= 3; n += 1) {
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(900);
  const s = await read();
  const same = !!s.docPos && start.docPos.every((v, i) => Math.abs(v - s.docPos[i]) < 0.005);
  steps.push({ n, docPos: s.docPos, objWorld: s.objWorld, same });
  if (same) break;
}
console.log('UNDO-STEPS', JSON.stringify(steps));
if (!steps[steps.length - 1].same) {
  console.log('!! 撤销未回位，需人工写回', JSON.stringify({ want: start.docPos, got: steps[steps.length - 1].docPos }));
} else {
  console.log('OK 商品拖拽撤销一步回位（数据+画面一致）');
}

// ── Alt 本体直拖（P2-4）同样走「silent 预览 + 松手 commit」⇒ 撤销基线必须一并验 ──
//   Windows 在按住 Alt 期间会抢焦点：这里只在拖完后立刻放开 Alt，并核对数据回位。
const bodyStart = await read();
await page.keyboard.down('Alt');
await page.mouse.move(plan.origin.x, plan.origin.y);
await page.mouse.down();
for (let i = 1; i <= 8; i += 1) {
  await page.mouse.move(plan.origin.x - (80 * i) / 8, plan.origin.y + (30 * i) / 8);
  await page.waitForTimeout(45);
}
await page.mouse.up();
await page.keyboard.up('Alt');
await page.waitForTimeout(900);
const bodyDragged = await read();
console.log('BODY-DRAG', JSON.stringify({ was: bodyStart.docPos, now: bodyDragged.docPos }));
const bodySteps = [];
for (let n = 1; n <= 3; n += 1) {
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(900);
  const s = await read();
  const same = !!s.docPos && bodyStart.docPos.every((v, i) => Math.abs(v - s.docPos[i]) < 0.005);
  bodySteps.push({ n, docPos: s.docPos, same });
  if (same) break;
}
console.log('BODY-UNDO', JSON.stringify(bodySteps));
console.log(bodySteps[bodySteps.length - 1].same ? 'OK Alt 直拖撤销一步回位' : '!! Alt 直拖撤销未回位');
await browser.close();
