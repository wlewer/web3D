/**
 * 标注展签（note）选中 / 世界坐标回显 / 拖拽 探针（2026-10-29）
 * 判据：① 画布点徽章能选中它（selectedNoteKey）② 底部出现「展签「…」锚点」只读条，
 *        且与商品变换 HUD **互斥**（同屏 .sc-transform-panel 只能有一个）
 *       ③ 中心点手柄能真抓住（showX/Y/Z=false 那版连 picker 一起藏了 → 抓不住，是本轮根修项）
 *       ④ 拖拽中回显逐帧跟手、松手写回 doc.instances[].notes[].anchor（实例局部），Ctrl+Z 一步撤掉
 * 结束必须回到原锚点（自动保存 900ms 会落库，探针不能留痕迹）。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';
const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'tests/out/composer-note';
fs.mkdirSync(OUT, { recursive: true });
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

const strip = () => page.evaluate(() => {
  const el = document.querySelector('[aria-label="世界坐标（只读）"]');
  return el ? {
    label: el.querySelector('.sc-transform-panel__glabel')?.textContent,
    xyz: [...el.querySelectorAll('.sc-transform-panel__ro')].map((s) => Number(s.textContent)),
  } : null;
});
const hudCount = () => page.evaluate(() => document.querySelectorAll('.sc-transform-panel').length);
const noteState = () => page.evaluate(() => {
  const tc = window.__scGizmo?.noteTc;
  if (!tc) return null;
  const names = [];
  tc.getHelper?.().traverse((o) => { if (o.name) names.push(`${o.name}${o.isMesh ? (o.visible ? '/v' : '/h') : ''}`); });
  return {
    attached: !!tc.object, axis: tc.axis ?? null, dragging: !!tc.dragging,
    mode: tc.mode, visible: !!tc.visible, showX: tc.showX, showY: tc.showY, showZ: tc.showZ,
    handles: names,
  };
});
const anchorOf = () => page.evaluate(({ instanceId, noteId }) => {
  const g = window.__scGizmo;
  if (!g) return { anchor: null, world: null };
  const it = (g.doc().instances ?? []).find((x) => x.instanceId === instanceId);
  const n = it?.notes.find((x) => x.id === noteId);
  const obj = g.getNoteObject3D(`${instanceId}:${noteId}`);
  const V = g.cam().position.constructor;
  return {
    anchor: n ? [...n.anchor] : null,
    world: obj ? obj.getWorldPosition(new V()).toArray().map((v) => Number(v.toFixed(4))) : null,
  };
}, target);

const target = await page.evaluate(() => {
  const g = window.__scGizmo;
  const it = (g.doc().instances ?? []).find((x) => (x.notes ?? []).length);
  return it ? { instanceId: it.instanceId, noteId: it.notes[0].id, title: it.notes[0].title, anchor: it.notes[0].anchor } : null;
});
console.log('TARGET', JSON.stringify(target));
if (!target) { console.log('FAIL 场景无标注展签'); await browser.close(); process.exit(1); }

// ── 选中所属商品（列表源会飞相机到面前，徽章必然在屏幕里）────────────────────────
const rows = page.locator('.sc-institem__main');
for (let i = 0; i < await rows.count(); i += 1) {
  await rows.nth(i).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1500);
  if (await page.evaluate(() => window.__scGizmo?.selectedId ?? null) === target.instanceId) break;
}
await page.waitForTimeout(1200);

// ── ① 点徽章 → selectedNoteKey（屏幕投影取徽章位置）──────────────────────────────
const badge = await page.evaluate(({ instanceId, noteId }) => {
  const g = window.__scGizmo;
  const o = g.getNoteObject3D(`${instanceId}:${noteId}`);
  const cam = g.cam();
  if (!o || !cam) return null;
  const V = cam.position.constructor;
  const r = document.querySelector('canvas').getBoundingClientRect();
  const p = o.getWorldPosition(new V()).project(cam);
  return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height, behind: p.z > 1 };
}, target);
console.log('BADGE', JSON.stringify(badge));
if (!badge || badge.behind) { console.log('FAIL 徽章投影到屏幕外'); await browser.close(); process.exit(1); }

// 命中诊断：该屏幕点上 面板/徽章/商品 分别拾取到什么（决定点选走哪条分支）
console.log('PICK-DIAG', JSON.stringify(await page.evaluate(({ x, y, key }) => {
  const g = window.__scGizmo;
  const ray = g.rayFromScreen?.(x, y);
  if (!ray) return { ray: false };
  const noteObj = g.getNoteObject3D(key);
  return {
    panel: g.pickPanel(ray.raycaster)?.id ?? null,
    note: g.pickNote(ray.raycaster)?.id ?? null,
    instance: g.pickInstanceAt(x, y),
    noteHitMeshVisible: !!noteObj && noteObj.children.some((c) => c.isMesh && c.visible),
    noteObjName: noteObj?.name ?? null,
    noteChildren: noteObj ? noteObj.children.map((c) => `${c.name || c.type}:${c.visible ? 'v' : 'h'}`) : [],
  };
}, { ...badge, key: `${target.instanceId}:${target.noteId}` })));

console.log('ELEMENT-AT', JSON.stringify(await page.evaluate(({ x, y }) => {
  const chain = [];
  let el = document.elementFromPoint(x, y);
  for (let i = 0; i < 6 && el; i += 1) { chain.push(`${el.tagName}.${String(el.className).slice(0, 50)}`); el = el.parentElement; }
  const hit = document.elementFromPoint(x, y);
  return { chain, inPinOrHud: !!hit?.closest?.('.sc-pin, .sc-transform-panel') };
}, badge)));
await page.evaluate(() => {
  window.__clicks = [];
  const rec = (tag) => (e) => window.__clicks.push(`${tag}:${e.target.tagName}.${String(e.target.className).slice(0, 40)}@${Math.round(e.clientX)},${Math.round(e.clientY)}`);
  window.addEventListener('click', rec('cap'), true);
  window.addEventListener('click', rec('bub'), false);
});
await page.mouse.click(badge.x, badge.y);
await page.waitForTimeout(700);
console.log('CLICKS', JSON.stringify(await page.evaluate(() => window.__clicks ?? [])));
const afterClick = { strip: await strip(), hudCount: await hudCount(), noteState: await noteState(), ...await anchorOf() };
console.log('AFTER-BADGE-CLICK', JSON.stringify(afterClick));

// ── ③④ 抓中心点手柄拖拽：按下即断言 axis，未抓住判 invalid ───────────────────────
const drag = { ok: false, moved: false, trackMatch: false, anchorChanged: false, frames: 0, distinct: 0, reason: '' };
await page.mouse.move(badge.x, badge.y);
await page.mouse.down();
await page.waitForTimeout(80);
const grabbed = await page.evaluate(() => ({ axis: window.__scGizmo?.noteTc?.axis ?? null, dragging: !!window.__scGizmo?.noteTc?.dragging }));
console.log('GRAB', JSON.stringify(grabbed));
if (grabbed.axis) {
  const samples = [];
  const startWorld = (await anchorOf()).world;
  for (let i = 1; i <= 24; i += 1) {
    await page.mouse.move(badge.x + i * 6, badge.y - i * 4);
    await page.waitForTimeout(22);
    samples.push(await strip());
  }
  await page.screenshot({ path: `${OUT}/mid-drag.png` });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const afterUp = await anchorOf();
  const vals = samples.filter(Boolean).map((s) => s.xyz.join(','));
  drag.ok = true;
  drag.moved = !!afterUp.world && !!startWorld && Math.hypot(afterUp.world[0] - startWorld[0], afterUp.world[1] - startWorld[1], afterUp.world[2] - startWorld[2]) > 0.01;
  drag.distinct = new Set(vals).size;
  drag.frames = vals.length;
  drag.trackMatch = !!afterUp.world && (() => { const s = samples[samples.length - 1]; return !!s && s.xyz.every((v, i) => Math.abs(v - afterUp.world[i]) < 0.06); })();
  drag.anchorChanged = JSON.stringify(afterUp.anchor) !== JSON.stringify(target.anchor);
  drag.start = startWorld;
  drag.end = afterUp.world;
} else {
  await page.mouse.up();
  drag.reason = '抓不住中心点手柄（axis 仍为 null）';
}
console.log('DRAG', JSON.stringify(drag));

// ── Ctrl+Z 撤销到起点（最多 5 步）+ 还原确认 ─────────────────────────────────
// ★ 只有真的改过锚点才撤——没拖中就去按 Ctrl+Z 会撤掉用户此前的别的编辑。
let restored = JSON.stringify((await anchorOf()).anchor) === JSON.stringify(target.anchor);
let afterUndo = await anchorOf();
if (drag.ok && drag.anchorChanged) {
  for (let i = 0; i < 5 && !restored; i += 1) {
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(500);
    afterUndo = await anchorOf();
    restored = JSON.stringify(afterUndo.anchor) === JSON.stringify(target.anchor);
  }
}
console.log('UNDO', JSON.stringify({ anchor: afterUndo.anchor, want: target.anchor, restored }));
if (!restored) console.log('WARN 探针未能把锚点还原，需手工写回', JSON.stringify(target));

// ── 点空白取消选中：只读条消失 ────────────────────────────────────────────────────
const rc = await page.evaluate(() => { const c = document.querySelector('canvas').getBoundingClientRect(); return { left: c.left, top: c.top, width: c.width, height: c.height }; });
await page.mouse.click(rc.left + rc.width - 120, rc.top + rc.height - 60);
await page.waitForTimeout(500);
const blankClear = { strip: await strip(), hudCount: await hudCount() };
console.log('BLANK-CLEAR', JSON.stringify(blankClear));

const result = {
  listSelect: !!afterClick.strip,
  label: afterClick.strip?.label ?? null,
  hudCountAfterClick: afterClick.hudCount,
  exclusive: afterClick.hudCount === 1,
  grab: !!grabbed.axis,
  drag: drag.ok ? { moved: drag.moved, frames: drag.frames, distinct: drag.distinct, trackMatch: drag.trackMatch, anchorChanged: drag.anchorChanged } : { ok: false, reason: drag.reason },
  undoRestored: restored,
  blankClear: !blankClear.strip,
};
result.ok = result.listSelect && result.exclusive && result.grab && drag.ok && drag.moved
  && drag.trackMatch && drag.anchorChanged && drag.distinct >= 3 && result.undoRestored && result.blankClear;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ result, target, afterClick, drag }, null, 2));
console.log('RESULT', JSON.stringify(result));
await browser.close();
process.exit(result.ok ? 0 : 1);
