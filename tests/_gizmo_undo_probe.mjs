/**
 * Gizmo 拖拽 → 撤销 一致性探针（2026-10-29）
 * 背景：_overlay_anchor_probe 里「拖完按 Ctrl+Z」没把面板拉回原位，而右栏改数值后 Ctrl+Z 是好的
 *   （见 _undo_sync_probe）。差异只能出在拖拽路径自己留下的东西上：多次 commit？守卫回写？
 *   撤销栈被 silent() 污染？本探针把三种可能逐一量化，并在结尾自动还原（自动保存 900ms 会落库）。
 */
import { chromium } from 'playwright';
const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const ID = 'pnl-mvnzuult-002loy';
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

const read = () => page.evaluate((pid) => {
  const g = window.__scGizmo;
  const p = (g.doc().panels ?? []).find((x) => x.id === pid);
  const o = g.getPanelObject(pid);
  const cam = g.cam();
  return {
    docAnchor: p?.anchor ?? null,
    objWorld: o && cam ? o.getWorldPosition(new (cam.position.constructor)()).toArray().map((v) => +v.toFixed(4)) : null,
    undoDepth: window.__scUndoDepth ? window.__scUndoDepth() : null,
  };
}, ID);

await page.locator('.sc-objitem__main', { hasText: '海报 7' }).first().click({ timeout: 8000 });
await page.waitForTimeout(600);
const locateBtn = page.getByRole('button', { name: /定位面板.*海报 7/ }).first();
if (await locateBtn.count()) { await locateBtn.click().catch(() => {}); await page.waitForTimeout(2200); }
await page.keyboard.press('Escape');
await page.waitForTimeout(500);
const start = await read();
console.log('START ', JSON.stringify(start));

const plan = await page.evaluate((pid) => {
  const g = window.__scGizmo;
  const cam = g.cam();
  const obj = g.getPanelObject(pid);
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
    const b = project(wp.clone().add(new V(e[0] * 0.5, e[1] * 0.5, e[2] * 0.5)));
    const d = Math.hypot(b.x - origin.x, b.y - origin.y) || 1;
    dirs[name] = { ux: (b.x - origin.x) / d, uy: (b.y - origin.y) / d };
  }
  return { origin, dirs, inView: origin.y > r.top + 2 && origin.y < r.bottom - 2 && origin.x > r.left + 2 && origin.x < r.right - 2 };
}, ID);
console.log('PLAN', JSON.stringify(plan));
if (!plan.inView) { console.log('面板不在视野内，本轮作废'); await browser.close(); process.exit(1); }
// 从空白态用「画布点本体」重新选中（Esc 已清空选中 ⇒ 这一步同时验证点选真的生效了）
await page.mouse.click(plan.origin.x, plan.origin.y);
await page.waitForTimeout(700);
console.log('SELECTED-BY-BODY', JSON.stringify(await page.evaluate(() => ({
  strip: !!document.querySelector('[aria-label="世界坐标（只读）"]'),
  attached: !!window.__scGizmo?.panelTc?.object,
}))));

const grabAxis = () => page.evaluate(() => window.__scGizmo?.panelTc?.axis ?? null);
let grab = null;
for (const axis of ['X', 'Y', 'Z']) {
  for (const off of [40, 56, 72, 88, 104]) {
    const d = plan.dirs[axis];
    const sx = plan.origin.x + d.ux * off;
    const sy = plan.origin.y + d.uy * off;
    await page.mouse.move(sx, sy);
    await page.waitForTimeout(120);
    if (await grabAxis()) { grab = { axis, sx, sy }; break; }
  }
  if (grab) break;
}
console.log('GRAB', JSON.stringify(grab));
if (!grab) { console.log('抓不到手柄，本轮作废'); await browser.close(); process.exit(1); }

await page.mouse.move(grab.sx, grab.sy);
await page.mouse.down();
const downAxis = await grabAxis();
for (let i = 1; i <= 10; i += 1) {
  await page.mouse.move(grab.sx + (120 * i) / 10, grab.sy - (56 * i) / 10);
  await page.waitForTimeout(40);
}
await page.mouse.up();
await page.waitForTimeout(900);
const dragged = await read();
console.log('DRAGGED', JSON.stringify({ ...dragged, axis: downAxis }));

// 撤销一次，看数据与画面是否一起回来；不够就连续按，记录真正需要的步数
const steps = [];
for (let n = 1; n <= 4; n += 1) {
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(900);
  const s = await read();
  steps.push({ n, docAnchor: s.docAnchor, objWorld: s.objWorld, same: !!s.docAnchor && Math.abs(s.docAnchor[0] - start.docAnchor[0]) < 0.005 });
  if (steps[steps.length - 1].same) break;
}
console.log('UNDO-STEPS', JSON.stringify(steps));

// 还原（自动保存会落库，务必回到原值）
const nowX = (await read()).objWorld?.[0];
if (nowX !== null && Math.abs(nowX - start.docAnchor[0]) > 0.005) {
  await page.locator('.sc-objitem__main', { hasText: '海报 7' }).first().click({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(600);
  const x = page.locator('.sc-col--right').getByLabel('位置 X').first();
  await x.click({ clickCount: 3 });
  await x.press('Control+a');
  await x.fill(String(start.docAnchor[0]));
  await x.press('Enter');
  await page.waitForTimeout(2000);
  console.log('RESTORED', JSON.stringify(await read()));
} else {
  console.log('RESTORED 无需还原', JSON.stringify(await read()));
}
await browser.close();
