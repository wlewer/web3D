/**
 * 展签子标注「拖拽 → 撤销」取证（2026-10-29，接 tests/_panel_world_drag_probe.mjs 的手尾）
 *
 * 那条探针的 note 轮实测：拖完 `camDrift=0`（相机确实不动了）但
 * `restoredAnchor:false / restoreDrift=1.0788` —— Ctrl+Z 三次，徽章纹丝不动。
 * 只剩两种解释，必须分辨清楚（否则「修好了」是猜的）：
 *   A) 撤销链断了：松手没 commit（或 commit 入栈的是已移动态）⇒ doc 里锚点仍是拖后值 ⇒  autosave 会把手尾留在用户场景里；
 *   B) doc 回到了起点，但 `syncNoteSigns` 没把徽章对象摆回去 ⇒ 只是画面假象，库里干净。
 * 判据：逐阶段同时读 **doc 原始 anchor** 与 **徽章对象世界位**。
 *
 * 结束必须把锚点还回起点（走应用自己的 Gizmo 提交通道，不裸改 doc），并打印还原结果。
 *
 * 用法：node tests/_note_undo_probe.mjs
 */
import { chromium } from 'playwright';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const NOTE_KEY = process.env.NOTE_KEY || 'inst-mvqtymoa-36g:note-mvqu08ej-4yo';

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
// ★ 徽章对象要等实例挂载 + noteSigns 同步 effect 跑完才存在；只等日志会抢跑（实测取不到对象）
let objReady = null;
for (let i = 0; i < 120; i += 1) {
  objReady = await page.evaluate(([key]) => {
    const g = window.__scGizmo;
    const d = g?.doc?.();
    return {
      hasGizmo: !!g, hasObj: !!g?.getNoteObject3D?.(key), hasOrbit: !!window.__editorControls,
      inst: (d?.instances ?? []).map((it) => `${it.alias ?? it.instanceId}:${(it.notes ?? []).length}`),
      showNotes: g?.editorPrefs?.()?.showNotes ?? null,
    };
  }, [NOTE_KEY]);
  if (objReady.hasGizmo && objReady.hasObj && objReady.hasOrbit) break;
  await page.waitForTimeout(2000);
}
console.log('READY', JSON.stringify(objReady));

const hyp = (a, b) => (a && b ? +Math.hypot(...a.map((v, i) => v - (b[i] ?? v))).toFixed(4) : null);

/** doc 里这条标注的原始 anchor（实例局部）+ 徽章对象世界位 + 撤销栈可用性 */
const state = () => page.evaluate(([key]) => {
  const g = window.__scGizmo;
  if (!g) return null;
  const ci = key.indexOf(':');
  const inst = (g.doc().instances ?? []).find((it) => it.instanceId === key.slice(0, ci));
  const note = inst?.notes?.find((n) => n.id === key.slice(ci + 1));
  const obj = g.getNoteObject3D?.(key);
  const cam = g.cam?.();
  const V = cam?.position.constructor;
  const tc = g.noteTc;
  return {
    docAnchor: note ? note.anchor.map((v) => +v.toFixed(4)) : null,
    world: obj && V ? obj.getWorldPosition(new V()).toArray().map((v) => +v.toFixed(4)) : null,
    attached: tc?.object ? (tc.object.name || tc.object.uuid.slice(0, 8)) : null,
    tcAxis: tc?.axis ?? null,
    tcEnabled: tc ? tc.enabled : null,
    hist: g.hist?.() ?? null,
  };
}, [NOTE_KEY]);

const camPose = () => page.evaluate(() => {
  const oc = window.__editorControls;
  return oc ? { pos: oc.object.position.toArray().map((v) => +v.toFixed(3)), tgt: oc.target.toArray().map((v) => +v.toFixed(3)) } : null;
});

const toolLabel = async (label) => {
  const tools = page.locator('.sc-toolbar__tools');
  const item = tools.locator('.ant-segmented-item', { hasText: label }).first();
  if (!(await item.count())) return false;
  await item.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(450);
  const sel = (await tools.locator('.ant-segmented-item-selected .sc-sr-only').first().textContent().catch(() => '')).trim();
  return sel.includes(label);
};

const frameOn = () => page.evaluate(([key]) => {
  const g = window.__scGizmo;
  const oc = window.__editorControls;
  const cam = g?.cam?.();
  const obj = g?.getNoteObject3D?.(key);
  if (!g || !oc || !cam || !obj) {
    // 到底是哪一路没就绪（老探针只给一句「取不到」，逼人猜）
    const d = (g?.doc?.()?.instances ?? []).find((it) => it.instanceId === key.slice(0, key.indexOf(':')));
    return {
      ok: false,
      hasGizmo: !!g, hasOrbit: !!oc, hasCam: !!cam, hasObj: !!obj,
      instanceCount: g?.doc?.()?.instances?.length ?? null,
      notesOfInstance: (d?.notes ?? []).map((n) => n.id),
    };
  }
  const V = cam.position.constructor;
  const Q = cam.quaternion.constructor;
  const wp = obj.getWorldPosition(new V());
  const n = new V(0, 0, 1).applyQuaternion(obj.getWorldQuaternion(new Q()));
  const back = cam.position.clone().sub(wp);
  const dist = Math.min(8, Math.max(3, back.length() * 0.35));
  if (back.lengthSq() < 1e-6) back.set(0, 0, 1);
  back.normalize();
  const dir = n.clone().add(back);
  if (dir.lengthSq() < 1e-6) dir.copy(back);
  dir.normalize();
  oc.target.copy(wp);
  oc.object.position.copy(wp.clone().add(dir.multiplyScalar(dist)));
  oc.update();
  oc.update();
  const r = document.querySelector('canvas').getBoundingClientRect();
  const p = obj.getWorldPosition(new V()).project(cam);
  const sx = r.left + ((p.x + 1) / 2) * r.width;
  const sy = r.top + ((1 - p.y) / 2) * r.height;
  const ray = g.rayFromScreen?.(sx, sy);
  const hit = ray ? (g.pickNote?.(ray.raycaster)?.id ?? null) : null;
  return {
    ok: true, dist: +dist.toFixed(2), world: wp.toArray().map((v) => +v.toFixed(3)),
    screen: { x: +sx.toFixed(1), y: +sy.toFixed(1) }, pickHit: hit,
  };
}, [NOTE_KEY]);

if (!(await toolLabel('选择'))) { console.log('FAIL 未能切到选择工具'); await browser.close(); process.exit(1); }
const frame = await frameOn();
console.log('FRAME', JSON.stringify(frame));
if (!frame?.ok || frame.pickHit !== NOTE_KEY) { console.log('FAIL 徽章不可达', JSON.stringify(frame)); await browser.close(); process.exit(1); }

await page.mouse.click(frame.screen.x, frame.screen.y);
await page.waitForTimeout(900);
const start = await state();
console.log('START ', JSON.stringify(start));
if (!start?.attached) { console.log('FAIL 未进入标注拖拽态'); await browser.close(); process.exit(1); }

// ── 真实拖拽：抓中心平移球，拖 120px ───────────────────────────────────────────
const origin = await page.evaluate(() => {
  const tc = window.__scGizmo?.noteTc;
  const cam = window.__scGizmo.cam();
  if (!tc?.object) return null;
  const V = cam.position.constructor;
  const p = tc.object.getWorldPosition(new V()).project(cam);
  const r = document.querySelector('canvas').getBoundingClientRect();
  return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
});
if (!origin) { console.log('FAIL 取不到手柄中心位'); await browser.close(); process.exit(1); }
await page.mouse.move(origin.x, origin.y);
await page.mouse.down();
await page.waitForTimeout(120);
const grabbed = await state();
console.log('DOWN  ', JSON.stringify({ tcAxis: grabbed.tcAxis }));
for (let i = 1; i <= 10; i += 1) {
  await page.mouse.move(origin.x + 12 * i, origin.y - 4 * i);
  await page.waitForTimeout(30);
}
await page.mouse.up();
await page.waitForTimeout(1200);
const dragged = await state();
console.log('DRAGGED', JSON.stringify(dragged));
console.log('MOVED   world=', hyp(start.world, dragged.world), 'doc=', hyp(start.docAnchor, dragged.docAnchor));

// ── 逐次撤销：区分 A（doc 不回）/B（doc 回了画面不回）────────────────────────────
const camBefore = await camPose();
const undoRows = [];
for (let i = 0; i < 4; i += 1) {
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(1000);
  const s = await state();
  undoRows.push({
    n: i + 1,
    docBack: hyp(s.docAnchor, start.docAnchor) === 0,
    worldBack: hyp(s.world, start.world) === 0,
    dDoc: hyp(s.docAnchor, start.docAnchor),
    dWorld: hyp(s.world, start.world),
    docAnchor: s.docAnchor,
    world: s.world,
  });
}
console.log('UNDOS   ', JSON.stringify(undoRows));
console.log('CAM-DRIFT', JSON.stringify(hyp(camBefore?.pos, (await camPose())?.pos)));

// ── 还原：一律走应用自己的 Gizmo 提交通道（裸改 doc 会造出第二个真源）────────────
const finalState = await state();
let restore = { ok: hyp(finalState.world, start.world) === 0 && hyp(finalState.docAnchor, start.docAnchor) === 0, via: 'undo' };
if (!restore.ok) {
  restore = await page.evaluate(([key, world]) => {
    const g = window.__scGizmo;
    const tc = g?.noteTc;
    const cam = g?.cam?.();
    if (!tc?.object || !cam) return { ok: false, why: '手柄不在位' };
    const V = cam.position.constructor;
    tc.dispatchEvent({ type: 'mouseDown' });
    tc.object.position.copy(new V(world[0], world[1], world[2]));
    tc.dispatchEvent({ type: 'objectChange' });
    tc.dispatchEvent({ type: 'mouseUp' });
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return { ok: true, via: 'gizmo-commit', key };
  }, [NOTE_KEY, start.world]);
  await page.waitForTimeout(1400);
  const after = await state();
  restore.dWorld = hyp(after.world, start.world);
  restore.dDoc = hyp(after.docAnchor, start.docAnchor);
  restore.docAnchor = after.docAnchor;
  restore.world = after.world;
}
console.log('RESTORE', JSON.stringify(restore));
await page.waitForTimeout(1500);   // 让 900ms autosave 把正确锚点写回库
console.log('FINAL  ', JSON.stringify(await state()));
await browser.close();
