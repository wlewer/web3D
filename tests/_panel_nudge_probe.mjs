/**
 * 方向键微调选中面板/展签（2026-11-13）
 *   Q1 → 5cm、相机不动；面板仍选中
 *   Q2 Shift+↑ = 20cm；PageUp = +5cm
 *   Q3 Ctrl+Z 只回退最后一次
 *   Q4 挂实例面板：只改局部锚点、实例变换不变
 *   Q5 就地编辑输入聚焦时方向键不移动
 *   Q6 取消选中（Esc）后方向键不移动
 * 临时场景软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

const docOf = () => p.evaluate(() => window.__scGizmo?.doc?.() ?? null);
const camOf = () => p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);
const panelOf = async (id) => ((await docOf())?.panels ?? []).find((x) => x.id === id);
const aimOf = (id) => p.evaluate((pid) => {
  const g = window.__scGizmo; const cam = g?.cam?.();
  const cv = document.querySelector('.sc-stage__viewport canvas');
  if (!cam || !cv) return null;
  const r = cv.getBoundingClientRect();
  const v = g.panelAnchor(pid);
  if (!v) return null;
  const vec = new (cam.position.constructor)(v[0], v[1], v[2]);
  vec.project(cam);
  return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
}, id);

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-面板微调' }) });
  scene = (c.body.data || c.body).id;
  const instData = {
    instanceId: 'inst-pn-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
    alias: '设备', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
    fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
  };
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-面板微调', status: 'draft', instances: [instData], data: { cards: [] },
      panels: [
        { id: 'pnl-nu', component: 'sign', title: '微调展签', text: '正文', instanceId: null, anchor: [0, 1.2, -1.8], size: { w: 0.8, h: 0.5 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 } },
        { id: 'pnl-nua', component: 'sign', title: '挂实例展签', text: '局部', instanceId: 'inst-pn-1', anchor: [0.4, 0.3, 0], size: { w: 0.7, h: 0.44 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 } },
      ],
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.4, 1.4], target: [0, 1.2, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);

  let aim = await aimOf('pnl-nu');
  if (aim) { await p.mouse.click(aim.x, aim.y); await p.waitForTimeout(500); }
  const p0 = (await panelOf('pnl-nu'))?.anchor;
  const cam0 = await camOf();
  const paneSign = await p.evaluate(() => (document.querySelector('.sp-panel--r')?.textContent || '').includes('展签内容'));

  await p.keyboard.press('ArrowRight');
  await p.waitForTimeout(400);
  const p1 = (await panelOf('pnl-nu'))?.anchor;
  const cam1 = await camOf();
  const step1 = p0 && p1 ? dist(p0, p1) : 0;
  A('Q1 面板 → 5cm/次且相机不动、面板仍选中', paneSign && Math.abs(step1 - 0.05) < 0.012 && !!cam0 && !!cam1 && dist(cam0, cam1) < 0.02,
    `step=${step1.toFixed(3)} camΔ=${cam0 && cam1 ? dist(cam0, cam1).toFixed(3) : 'n/a'} paneSign=${paneSign}`);

  await p.keyboard.down('Shift');
  await p.keyboard.press('ArrowUp');
  await p.keyboard.up('Shift');
  await p.waitForTimeout(400);
  const p2 = (await panelOf('pnl-nu'))?.anchor;
  A('Q2 Shift+↑ = 20cm', !!p1 && !!p2 && Math.abs(dist(p1, p2) - 0.20) < 0.025, `step=${p1 && p2 ? dist(p1, p2).toFixed(3) : 'n/a'}`);

  const yBefore = (await panelOf('pnl-nu'))?.anchor[1];
  await p.keyboard.press('PageUp');
  await p.waitForTimeout(400);
  const yAfter = (await panelOf('pnl-nu'))?.anchor[1];
  A('Q2b PageUp 抬高 5cm', Math.abs((yAfter - yBefore) - 0.05) < 0.012, `dy=${(yAfter - yBefore).toFixed(3)}`);

  await p.keyboard.press('Control+z');
  await p.waitForTimeout(500);
  const pUndo = (await panelOf('pnl-nu'))?.anchor;
  A('Q3 Ctrl+Z 只回退最后一次', !!p2 && !!pUndo && Math.abs(pUndo[1] - yBefore) < 1e-6, JSON.stringify({ before: yBefore, undo: pUndo?.[1] }));

  // Q4 挂实例面板
  const inst0 = (await docOf())?.instances?.find((i) => i.instanceId === 'inst-pn-1');
  const aimA = await aimOf('pnl-nua');
  if (aimA) { await p.mouse.click(aimA.x, aimA.y); await p.waitForTimeout(500); }
  const pa0 = (await panelOf('pnl-nua'))?.anchor;
  await p.keyboard.press('ArrowLeft');
  await p.waitForTimeout(400);
  const pa1 = (await panelOf('pnl-nua'))?.anchor;
  const inst1 = (await docOf())?.instances?.find((i) => i.instanceId === 'inst-pn-1');
  const sameT = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  A('Q4 挂实例面板微调：局部锚点变、实例不变',
    !!pa0 && !!pa1 && dist(pa0, pa1) > 0.015 && sameT(inst0?.transform, inst1?.transform),
    JSON.stringify({ pa0, pa1, instSame: sameT(inst0?.transform, inst1?.transform) }));

  // Q5 输入聚焦
  await p.evaluate(() => document.querySelector('[data-ov-id="__none__"]'));
  const aimS = await aimOf('pnl-nu');
  if (aimS) { await p.mouse.click(aimS.x, aimS.y); await p.waitForTimeout(300); }
  if (aimS) { await p.mouse.dblclick(aimS.x, aimS.y); await p.waitForTimeout(600); }
  const beforeInput = (await panelOf('pnl-nu'))?.anchor;
  const ta = p.locator('.sp-inlineed textarea').first();
  if (await ta.count()) { await ta.click(); await p.keyboard.press('ArrowRight'); }
  await p.waitForTimeout(400);
  const afterInput = (await panelOf('pnl-nu'))?.anchor;
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  A('Q5 输入聚焦时方向键不移动面板', !!beforeInput && !!afterInput && dist(beforeInput, afterInput) < 1e-6, JSON.stringify({ beforeInput, afterInput }));

  // Q6 取消选中后不动
  const stageBox = await p.locator('.sc-stage__viewport').boundingBox();
  if (stageBox) await p.mouse.click(stageBox.x + stageBox.width * 0.7, stageBox.y + stageBox.height * 0.85);
  await p.waitForTimeout(400);
  const beforeNone = (await panelOf('pnl-nu'))?.anchor;
  await p.keyboard.press('ArrowRight');
  await p.waitForTimeout(300);
  const afterNone = (await panelOf('pnl-nu'))?.anchor;
  A('Q6 取消选中后方向键不移动', !!beforeNone && !!afterNone && dist(beforeNone, afterNone) < 1e-6, JSON.stringify({ beforeNone, afterNone }));

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
