/**
 * 方向键微调选中卡片（2026-11-13）
 *   N1 → 每次移动 5cm（屏幕右向），相机不动
 *   N2 两次 → 约 10cm；Ctrl+Z 只回退最后一次
 *   N3 Shift+↑ = 20cm；PageUp = 抬高 5cm
 *   N4 挂实例卡：微调只改局部锚点，实例变换不变
 *   N5 输入框获得焦点时不移动卡片
 *   N6 未选中卡片时按方向键不移动任何卡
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
const cardOf = async (id) => ((await docOf())?.data?.cards ?? []).find((c) => c.id === id);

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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-方向键微调' }) });
  scene = (c.body.data || c.body).id;
  const instData = {
    instanceId: 'inst-nd-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
    alias: '设备', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
    fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
  };
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-方向键微调', status: 'draft', instances: [instData], panels: [],
      data: { cards: [
        {
          id: 'crd-nd', kind: 'text', title: '微调卡', text: '方向键', instanceId: null,
          anchor: [0, 1.6, -1.5], sizePx: { w: 220, h: 100 }, priority: 50, placement: 'world', occlusion: 'none',
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
        {
          id: 'crd-nda', kind: 'text', title: '挂实例微调', text: '局部', instanceId: 'inst-nd-1',
          anchor: [0.4, 0.3, 0], sizePx: { w: 200, h: 90 }, priority: 50, placement: 'world', occlusion: 'none',
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
      ] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);

  const node = p.locator('[data-ov-id="crd-nd"]');
  await node.first().click({ force: true });
  await p.waitForTimeout(400);
  const a0 = (await cardOf('crd-nd'))?.anchor;
  const cam0 = await camOf();

  await p.keyboard.press('ArrowRight');
  await p.waitForTimeout(400);
  const a1 = (await cardOf('crd-nd'))?.anchor;
  const cam1 = await camOf();
  const step1 = a0 && a1 ? dist(a0, a1) : 0;
  A('N1 → 每次 5cm（±1cm）且相机不动', Math.abs(step1 - 0.05) < 0.012 && !!cam0 && !!cam1 && dist(cam0, cam1) < 0.02,
    `step=${step1.toFixed(3)} camΔ=${cam0 && cam1 ? dist(cam0, cam1).toFixed(3) : 'n/a'}`);

  await p.keyboard.press('ArrowRight');
  await p.waitForTimeout(400);
  const a2 = (await cardOf('crd-nd'))?.anchor;
  A('N2 两次 → 约 10cm', !!a0 && !!a2 && Math.abs(dist(a0, a2) - 0.10) < 0.02, `total=${a0 && a2 ? dist(a0, a2).toFixed(3) : 'n/a'}`);

  await p.keyboard.press('Control+z');
  await p.waitForTimeout(500);
  const aUndo = (await cardOf('crd-nd'))?.anchor;
  A('N2b Ctrl+Z 只回退最后一次', !!a1 && !!aUndo && dist(a1, aUndo) < 1e-6, JSON.stringify({ a1, aUndo }));

  await p.keyboard.down('Shift');
  await p.keyboard.press('ArrowUp');
  await p.keyboard.up('Shift');
  await p.waitForTimeout(400);
  const a3 = (await cardOf('crd-nd'))?.anchor;
  const bigStep = aUndo && a3 ? dist(aUndo, a3) : 0;
  A('N3 Shift+↑ = 20cm', Math.abs(bigStep - 0.20) < 0.025, `step=${bigStep.toFixed(3)}`);

  const yBefore = (await cardOf('crd-nd'))?.anchor[1];
  await p.keyboard.press('PageUp');
  await p.waitForTimeout(400);
  const yAfter = (await cardOf('crd-nd'))?.anchor[1];
  A('N3b PageUp 抬高 5cm', Math.abs((yAfter - yBefore) - 0.05) < 0.012, `dy=${(yAfter - yBefore).toFixed(3)}`);

  // N4 挂实例卡
  const inst0 = (await docOf())?.instances?.find((i) => i.instanceId === 'inst-nd-1');
  const attNode = p.locator('[data-ov-id="crd-nda"]');
  await attNode.first().click({ force: true });
  await p.waitForTimeout(400);
  const aa0 = (await cardOf('crd-nda'))?.anchor;
  await p.keyboard.press('ArrowLeft');
  await p.waitForTimeout(400);
  const aa1 = (await cardOf('crd-nda'))?.anchor;
  const inst1 = (await docOf())?.instances?.find((i) => i.instanceId === 'inst-nd-1');
  const sameT = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  A('N4 挂实例卡微调：只改局部锚点、实例不变',
    !!aa0 && !!aa1 && dist(aa0, aa1) > 0.015 && sameT(inst0?.transform, inst1?.transform),
    JSON.stringify({ anchor0: aa0, anchor1: aa1, instSame: sameT(inst0?.transform, inst1?.transform) }));

  // N5 输入框焦点内不移动
  await node.first().dblclick({ force: true }).catch(async () => {
    await p.evaluate(() => document.querySelector('[data-ov-id="crd-nd"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 700, clientY: 300 })));
  });
  await p.waitForTimeout(500);
  const beforeInput = (await cardOf('crd-nd'))?.anchor;
  const ta = p.locator('.sp-inlineed textarea').first();
  if (await ta.count()) { await ta.click(); await p.keyboard.press('ArrowRight'); }
  await p.waitForTimeout(400);
  const afterInput = (await cardOf('crd-nd'))?.anchor;
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  A('N5 输入框聚焦时方向键不移动卡片', !!beforeInput && !!afterInput && dist(beforeInput, afterInput) < 1e-6, JSON.stringify({ beforeInput, afterInput }));

  // N6 未选中卡片时不动
  const stageBox = await p.locator('.sc-stage__viewport').boundingBox();
  if (stageBox) await p.mouse.click(stageBox.x + stageBox.width * 0.7, stageBox.y + stageBox.height * 0.85);
  await p.waitForTimeout(500);
  console.log('  selAfterBlank', JSON.stringify(await p.evaluate(() => window.__spSel || null)));
  const beforeNone = (await cardOf('crd-nd'))?.anchor;
  await p.keyboard.press('ArrowRight');
  await p.waitForTimeout(300);
  const afterNone = (await cardOf('crd-nd'))?.anchor;
  A('N6 未选中卡片时方向键不移动', !!beforeNone && !!afterNone && dist(beforeNone, afterNone) < 1e-6, JSON.stringify({ beforeNone, afterNone }));

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
