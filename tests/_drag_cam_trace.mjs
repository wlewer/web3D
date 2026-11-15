/**
 * 拖商品时「相机为什么跟着跑」逐帧取证（2026-10-29）
 *
 * 背景：_drag_perf_probe.mjs 里 gizmo/alt 轮的 moved 与 camDrift **逐位相同**（8.06 = 8.06、
 * 6.652 = 6.652），说明相机将将平移了「对象位移」这么多。但只比首末两帧分不清是：
 *   A) 拖拽途中就在追（真 bug，反馈被吃掉 = 对象在屏幕上不动）
 *   B) 松手后 followSelected 的「跑出视野才带回」正常补帧（设计如此）
 * 本探针按帧记 {相机位, 轨道目标, 对象世界位, 对象 NDC, tc.dragging}，
 * 把相机发生位移的每一帧归到 A 或 B，并给出该帧对象到底出画出没出画。
 *
 * 用法：node tests/_drag_cam_trace.mjs        （需 dev server 在 5173）
 */
import { chromium } from 'playwright';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';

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

const settle = async (maxMs = 3000) => {
  const snap = () => page.evaluate(() => {
    const cam = window.__scGizmo?.cam?.();
    if (!cam) return null;
    const tgt = window.__editorControls?.target;
    return [...cam.position.toArray(), ...cam.quaternion.toArray(), ...(tgt ? tgt.toArray?.() ?? [] : [])];
  });
  let prev = await snap();
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await page.waitForTimeout(120);
    const cur = await snap();
    if (prev && cur && cur.length === prev.length && cur.every((v, i) => Math.abs(v - prev[i]) < 1e-4)) return true;
    prev = cur;
  }
  return false;
};

const selectViaList = async () => {
  const item = page.locator('.sc-institem__main').first();
  if (!(await item.count())) return null;
  await item.click({ timeout: 5000 }).catch(() => {});
  await settle();
  const s = await page.evaluate(() => {
    const tc = window.__scGizmo?.tc;
    return { selectedId: window.__scGizmo?.selectedId, hasTc: !!tc, mode: tc?.mode ?? null };
  });
  return s?.hasTc && s.selectedId && s.selectedId !== '__room__' ? s : null;
};

const handlePlan = () => page.evaluate(() => {
  const g = window.__scGizmo;
  const tc = g?.tc;
  const cam = g.cam();
  if (!tc || !tc.object || !cam) return null;
  const V = cam.position.constructor;
  const r = document.querySelector('canvas').getBoundingClientRect();
  const project = (v) => {
    const p = v.clone().project(cam);
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height, ndc: [p.x, p.y, p.z] };
  };
  const wp = tc.object.getWorldPosition(new V());
  const origin = project(wp);
  const dirs = {};
  for (const [name, e] of [['X', [1, 0, 0]], ['Y', [0, 1, 0]], ['Z', [0, 0, 1]]]) {
    const b = project(wp.clone().add(new V(e[0] * 0.5, e[1] * 0.5, e[2] * 0.5)));
    const d = Math.hypot(b.x - origin.x, b.y - origin.y) || 1;
    dirs[name] = { ux: (b.x - origin.x) / d, uy: (b.y - origin.y) / d };
  }
  return { origin, dirs, world: wp.toArray() };
});

const findGrab = async (p) => {
  if (!p) return null;
  for (const axis of ['X', 'Y', 'Z']) {
    for (const off of [56, 40, 72, 88, 104]) {
      const d = p.dirs[axis];
      const sx = p.origin.x + d.ux * off;
      const sy = p.origin.y + d.uy * off;
      await page.mouse.move(sx, sy);
      await page.waitForTimeout(120);
      if (await page.evaluate(() => window.__scGizmo?.tc?.axis ?? null)) return { axis, sx, sy, dirs: p.dirs };
    }
  }
  return null;
};

// ── 页内逐帧轨迹 ──────────────────────────────────────────────────────────────
await page.evaluate(() => {
  window.__trace = { rows: [], on: false };
  const tick = () => {
    const T = window.__trace;
    if (T.on) {
      const g = window.__scGizmo;
      const cam = g?.cam?.();
      const tc = g?.tc;
      const oc = window.__editorControls;
      if (cam && tc?.object && oc) {
        const V = cam.position.constructor;
        const wp = tc.object.getWorldPosition(new V());
        const ndc = wp.clone().project(cam);
        T.rows.push({
          t: Math.round(performance.now()),
          cam: cam.position.toArray().map((v) => +v.toFixed(4)),
          tgt: oc.target.toArray().map((v) => +v.toFixed(4)),
          obj: wp.toArray().map((v) => +v.toFixed(4)),
          ndc: [+ndc.x.toFixed(4), +ndc.y.toFixed(4), +ndc.z.toFixed(4)],
          drag: !!tc.dragging,
          axis: tc.axis ?? null,
          // 相机↔目标距离：判「镜头有没有被拖着整体平移」
          dist: +cam.position.distanceTo(oc.target).toFixed(4),
        });
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

// 事件真相记录：位移守卫/手柄豁免到底看到了什么，只能从真实事件序列判，不能靠推测
await page.evaluate(() => {
  window.__ev = { down: [], up: [], click: [] };
  const rec = (kind) => (e) => {
    window.__ev[kind].push({ x: +e.clientX.toFixed(1), y: +e.clientY.toFixed(1), t: Math.round(performance.now()), tgt: (e.target?.tagName || '?') + '.' + (e.target?.className?.baseVal ?? e.target?.className ?? '') });
  };
  window.addEventListener('pointerdown', rec('down'), true);
  window.addEventListener('pointerup', rec('up'), true);
  window.addEventListener('click', rec('click'), true);
});
const startTrace = () => page.evaluate(() => { window.__trace.rows = []; window.__trace.on = true; });
const stopTrace = () => page.evaluate(() => { window.__trace.on = false; return window.__trace.rows; });

await selectViaList();
await settle();
let plan = await handlePlan();
if (!plan) { await selectViaList(); plan = await handlePlan(); }
const grab = await findGrab(plan);
if (!grab) {
  console.log('未能抓住手柄，退出');
  await browser.close();
  process.exit(1);
}
const d = grab.dirs[grab.axis];

const tgtObj = (r) => (r ? +Math.hypot(...r.tgt.map((v, i) => v - r.obj[i])).toFixed(3) : null);
console.log('PLAN', JSON.stringify({ axis: grab.axis, world: plan.world, ndc: plan.origin.ndc }));

await startTrace();
// 归零现场：松手后 __navDbg 若非空 = 「单击改方位」确实被这记收尾 click 触发了（位移守卫没挡住）
await page.evaluate(() => { window.__navDbg = null; window.__ev = { down: [], up: [], click: [] }; });
await page.mouse.move(grab.sx, grab.sy);
await page.mouse.down();
const axisOk = await page.evaluate(() => window.__scGizmo?.tc?.axis ?? null);
const steps = 12;
for (let i = 1; i <= steps; i += 1) {
  await page.mouse.move(grab.sx + (d.ux * 130 * i) / steps, grab.sy + (d.uy * 130 * i) / steps);
  await page.waitForTimeout(30);
}
const upAt = await page.evaluate(() => Math.round(performance.now()));
await page.mouse.up();
await page.waitForTimeout(1200);
const rows = await stopTrace();
const upRow = rows.filter((r) => r.t >= upAt - 40)[0] ?? rows[rows.length - 1];
const stateAfterUp = await page.evaluate(() => {
  const cam = window.__scGizmo?.cam?.();
  const oc = window.__editorControls;
  const tc = window.__scGizmo?.tc;
  const nav = window.__navDbg;
  const hyp = (a, b) => (a && b ? +Math.hypot(...a.map((v, i) => v - (b[i] ?? v))).toFixed(3) : null);
  return {
    navDbg: nav ?? null,
    hit: cam && nav ? hyp(cam.position.toArray(), nav.hit) : null,
    targetVsNavHit: oc && nav ? hyp(oc.target.toArray(), nav.hit) : null,
    target: oc ? oc.target.toArray().map((v) => +v.toFixed(3)) : null,
    cam: cam ? cam.position.toArray().map((v) => +v.toFixed(3)) : null,
    obj: tc?.object ? tc.object.getWorldPosition(new (cam.position.constructor)()).toArray().map((v) => +v.toFixed(3)) : null,
    ev: window.__ev,
    upDeltaPx: (() => {
      const dn = window.__ev.down[0];
      const ck = window.__ev.click[0];
      return dn && ck ? +Math.hypot(ck.x - dn.x, ck.y - dn.y).toFixed(1) : null;
    })(),
  };
});
console.log('AFTER-UP', JSON.stringify(stateAfterUp));

// ── 归因：相机位移发生在拖拽中(drag=true) 还是松手后 ──────────────────────────
const camFrames = [];
for (let i = 1; i < rows.length; i += 1) {
  const a = rows[i - 1];
  const b = rows[i];
  const camMove = Math.hypot(...b.cam.map((v, k) => v - a.cam[k]));
  const tgtMove = Math.hypot(...b.tgt.map((v, k) => v - a.tgt[k]));
  const objMove = Math.hypot(...b.obj.map((v, k) => v - a.obj[k]));
  if (camMove > 1e-3 || tgtMove > 1e-3) {
    camFrames.push({
      t: b.t,
      afterUp: b.t > upAt,
      dragging: b.drag,
      camMove: +camMove.toFixed(4),
      tgtMove: +tgtMove.toFixed(4),
      objMove: +objMove.toFixed(4),
      ndc: b.ndc,
      dist: b.dist,
    });
  }
}
const first = rows[0];
const last = rows[rows.length - 1];
const camTotal = first && last ? +Math.hypot(...last.cam.map((v, i) => v - first.cam[i])).toFixed(4) : null;
const objTotal = first && last ? +Math.hypot(...last.obj.map((v, i) => v - first.obj[i])).toFixed(4) : null;
const during = camFrames.filter((f) => !f.afterUp);
const after = camFrames.filter((f) => f.afterUp);

console.log('AXIS-CHECK', JSON.stringify({ axisOk, upAt, frames: rows.length }));
console.log('TOTAL', JSON.stringify({
  camTotal, objTotal, orbitRadiusStart: first?.dist, orbitRadiusEnd: last?.dist,
  targetVsObjStart: tgtObj(first), targetVsObjEnd: tgtObj(last),
}));
console.log('CAM-FRAMES during-drag', JSON.stringify(during.slice(0, 12)));
console.log('CAM-FRAMES after-up', JSON.stringify(after.slice(0, 12)));
console.log('END-STATE', JSON.stringify({
  obj: last?.obj, ndc: last?.ndc, cam: last?.cam, tgt: last?.tgt, dist: last?.dist,
}));

// ── 复位：本探针确实拖了一下，绝不能把商品留在几米外（用户场景是活的）──────────
const docPos = () => page.evaluate(() => {
  const id = window.__scGizmo?.selectedId;
  const d = window.__scGizmo?.doc?.();
  if (!id || !d) return null;
  if (id === '__room__') return d.room?.transform?.position ?? null;
  const it = (d.instances ?? []).find((x) => x.instanceId === id);
  return it ? it.transform.position : null;
});
const near = (a, b) => !!a && !!b && Math.hypot(...a.map((v, i) => v - (b[i] ?? v))) < 0.01;
let restored = near(await docPos(), plan.world);
for (let i = 0; i < 3 && !restored; i += 1) {
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(500);
  restored = near(await docPos(), plan.world);
}
console.log('RESTORE', JSON.stringify({ target: plan.world, ok: restored, docFinal: await docPos() }));
await browser.close();
