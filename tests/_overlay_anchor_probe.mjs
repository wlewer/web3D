/**
 * 海报 / 展签 / 视频屏「点击选中 + 世界坐标位移」验证探针（2026-10-29）
 *
 * 为什么要它：用户要求「海报、展签、视频这些都应该可以点击选择位移世界坐标」。
 *   这类诉求不能靠读代码点头，必须断言四件事：
 *     ① 左栏列表能选中它（列表路径）
 *     ② 画布上直接点它本体也能选中它（拾取路径，用户真实手势）
 *     ③ 选中后画布底部出现「世界坐标只读回显」，中文名不是英文 component
 *     ④ 拖 Gizmo 手柄时回显数值**随帧变化**、松手后写回 doc（世界坐标真的动了）
 *   外加互斥检查：选中商品实例时只读条必须消失（两块 HUD 不能叠在一起）。
 *
 * 用法：node tests/_overlay_anchor_probe.mjs            （需 dev server 在 5173）
 *      KIND=video node tests/_overlay_anchor_probe.mjs  （指定要验的面板组件）
 *      PICK=canvas|list                                 （选中方式，默认两种都跑）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-overlay';
const KIND = process.env.KIND || 'image';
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
await page.waitForTimeout(5000);

/** 只读世界坐标条 */
const readStrip = () => page.evaluate(() => {
  const el = document.querySelector('[aria-label="世界坐标（只读）"]');
  if (!el) return null;
  return {
    label: el.querySelector('.sc-transform-panel__glabel')?.textContent?.trim() ?? '',
    xyz: [...el.querySelectorAll('.sc-transform-panel__ro')].map((s) => Number(s.textContent)),
  };
});
/** 当前选中的面板 id + doc 里的世界锚点（真源核对） */
const docState = () => page.evaluate(() => {
  const g = window.__scGizmo;
  if (!g) return null;
  const panelTc = g.panelTc;
  const attached = panelTc?.object?.name ?? panelTc?.object?.uuid?.slice(0, 8) ?? null;
  return { attached, tcEnabled: panelTc?.enabled ?? null, axis: panelTc?.axis ?? null };
});
const panelAnchorWorld = (id) => page.evaluate((pid) => {
  const g = window.__scGizmo;
  const a = g?.panelAnchor?.(pid);
  const obj = g?.getPanelObject?.(pid);
  const cam = g?.cam?.();
  const wp = obj && cam ? obj.getWorldPosition(new (cam.position.constructor)()) : null;
  return { docAnchor: a ?? null, objWorld: wp ? wp.toArray() : null };
}, id);

/** 列表面板清单（不依赖 DOM，直接读 doc） */
const panels = await page.evaluate(() => {
  const g = window.__scGizmo;
  return (g?.doc()?.panels ?? []).map((p) => ({
    id: p.id, component: p.component, title: p.title, instanceId: p.instanceId ?? null,
  }));
});
console.log('PANELS', JSON.stringify(panels));
const target = panels.find((p) => p.component === KIND) ?? panels.find((p) => ['image', 'video', 'sign'].includes(p.component));
if (!target) {
  console.log('RESULT', JSON.stringify({ ok: false, fail: '场景内没有海报/视频/展签面板，无法验证' }));
  await browser.close();
  process.exit(1);
}

// ── ① 左栏列表选中 ────────────────────────────────────────────────────────────
const row = page.locator('.sc-objitem__main', { hasText: target.title || '海报' }).first();
let listSelect = { ok: false };
if (await row.count()) {
  await row.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(600);
  const strip = await readStrip();
  listSelect = { ok: !!strip, strip };
} else {
  // 左栏可能被收起：用「定位面板」按钮兜底（它内部同样会 selectPanel）
  const locate = page.getByRole('button', { name: /定位面板/ }).first();
  if (await locate.count()) {
    await locate.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1600);
    listSelect = { ok: !!(await readStrip()), strip: await readStrip() };
  }
}
console.log('LIST-SELECT', JSON.stringify(listSelect));

// ── 相机飞到面板跟前，保证画布上点得到它（顺便让 Gizmo 落在可视区）────────────
const locateBtn = page.getByRole('button', { name: new RegExp(`定位面板.*${target.title ?? ''}`) }).first();
if (await locateBtn.count()) {
  await locateBtn.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(2200);
}
// 定位顺带选中了它 → Esc 清干净，让下面这次「画布点本体」成为真正的从空白态选中
await page.keyboard.press('Escape');
await page.waitForTimeout(500);
const blankState = await readStrip();

const plan = await page.evaluate((pid) => {
  const g = window.__scGizmo;
  const cam = g?.cam?.();
  const obj = g?.getPanelObject?.(pid);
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
    const b = project(wp.clone().add(new V(e[0] * 0.5, e[1] * 0.5, e[2] * 0.5)));
    const d = Math.hypot(b.x - origin.x, b.y - origin.y) || 1;
    dirs[name] = { ux: (b.x - origin.x) / d, uy: (b.y - origin.y) / d };
  }
  return { origin, dirs, world: wp.toArray(), inView: origin.x > r.left + 4 && origin.x < r.right - 4 && origin.y > r.top + 4 && origin.y < r.bottom - 4 };
}, target.id);
console.log('PLAN', JSON.stringify(plan));

// ── ② 画布点本体选中（从空白态点一次，必须选中并出现只读条）───────────────────
const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
let canvasClick = { ok: false, reason: '面板不在视野内/投影失败' };
if (plan && plan.inView) {
  await page.mouse.click(plan.origin.x, plan.origin.y);
  await page.waitForTimeout(500);
  const strip = await readStrip();
  canvasClick = { ok: !!strip && strip.label.includes(target.title ?? ''), strip };
}
console.log('CANVAS-CLICK', JSON.stringify({ clearedByEsc: blankState === null, ...canvasClick }));

// ── ④ 拖 Gizmo：回显随帧变化 + 松手写回 doc ──────────────────────────────────
const grabAxis = () => page.evaluate(() => window.__scGizmo?.panelTc?.axis ?? null);
let grab = null;
if (plan) {
  for (const axis of ['X', 'Y', 'Z']) {
    for (const off of [40, 56, 72, 88, 104, 120]) {
      const d = plan.dirs[axis];
      const sx = plan.origin.x + d.ux * off;
      const sy = plan.origin.y + d.uy * off;
      await page.mouse.move(sx, sy);
      await page.waitForTimeout(120);
      if (await grabAxis()) { grab = { axis, sx, sy }; break; }
    }
    if (grab) break;
  }
}
let drag = { ok: false, reason: grab ? null : '抓不到面板 Gizmo 手柄（可能相机/尺寸问题）' };
if (grab) {
  const before = await readStrip();
  await page.mouse.move(grab.sx, grab.sy);
  await page.mouse.down();
  const downAxis = await grabAxis();
  if (!downAxis) {
    await page.mouse.up();
    drag = { ok: false, reason: '按下后 panelTc.axis 仍为空 —— 没真抓住' };
  } else {
    const seen = [];
    const steps = 12;
    for (let i = 1; i <= steps; i += 1) {
      await page.mouse.move(grab.sx + (150 * i) / steps, grab.sy - (70 * i) / steps);
      await page.waitForTimeout(38);
      const s = await readStrip();
      if (s) seen.push(s.xyz.join(','));
      if (i === 7) await page.screenshot({ path: `${OUT}/mid-drag.png` });
    }
    const mid = await readStrip();
    await page.mouse.up();
    await page.waitForTimeout(700);
    const after = await readStrip();
    const anchor = await panelAnchorWorld(target.id);
    const uniq = new Set(seen.filter(Boolean));
    drag = {
      ok: !!after && !!before,
      axis: downAxis,
      before: before?.xyz, after: after?.xyz,
      liveFrames: seen.length, distinctValues: uniq.size,
      trackMatch: !!after && !!anchor.objWorld
        && after.xyz.every((v, i) => Math.abs(v - anchor.objWorld[i]) < 0.02),
      docAnchor: anchor.docAnchor, objWorld: anchor.objWorld,
      moved: !!before && !!after && before.xyz.some((v, i) => Math.abs(v - after.xyz[i]) > 0.05),
      label: after?.label,
    };
    await page.screenshot({ path: `${OUT}/after-drag.png` });
  }
}
console.log('DRAG', JSON.stringify(drag));

// ── 还原现场：自动保存(900ms)会把探针的拖拽写进后端 ⇒ Ctrl+Z 撤销并等其落库 ─────
if (drag.ok && drag.before) {
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(2000);
  const back = await panelAnchorWorld(target.id);
  console.log('RESTORE', JSON.stringify({
    want: drag.before, got: back.objWorld,
    ok: back.objWorld && drag.before.every((v, i) => Math.abs(v - back.objWorld[i]) < 0.02),
  }));
}

// ── ③ 点空白必须取消选中（只读条消失）；顺带记录 Gizmo 状态 ───────────────────
await page.mouse.click(cx - 320, cy + 260);
await page.waitForTimeout(600);
const blankClear = { strip: await readStrip(), gizmo: await docState() };
console.log('BLANK-CLEAR', JSON.stringify(blankClear));

// ── 互斥：选中商品实例时只读条必须让位 ────────────────────────────────────────
const inst = page.locator('.sc-institem__main').first();
let mutual = { ok: null };
if (await inst.count()) {
  await inst.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(600);
  const strip = await readStrip();
  const editable = await page.evaluate(() => !!document.querySelector('[aria-label="变换数值"]'));
  mutual = { ok: !strip && editable, strip, editable };
}
console.log('MUTUAL', JSON.stringify(mutual));

const result = {
  target, listSelect: listSelect.ok, canvasClick: canvasClick.ok,
  stripLabel: canvasClick.strip?.label ?? listSelect.strip?.label ?? null,
  drag: drag.ok ? drag : { ok: false, reason: drag.reason },
  blankClear: blankClear.strip === null,
  mutual: mutual.ok,
};
result.ok = result.listSelect && result.canvasClick && drag.ok && drag.moved
  && drag.trackMatch && drag.distinctValues >= 3 && result.blankClear && mutual.ok !== false;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ result, panels }, null, 2));
console.log('RESULT', JSON.stringify(result));
await browser.close();
