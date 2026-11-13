/**
 * 选中面板（展签/大屏）的就地操作条（2026-11-13）
 *   P1 选中展签 → 卡上方出现操作条（编辑/复制/对准/删除），位置在锚点上方
 *   P2 「编辑」打开展签就地编辑浮层
 *   P3 「复制」新增面板（右移 0.3），一次撤销回退
 *   P4 「对准」镜头飞到正面，锚点不变、面板仍选中
 *   P5 非展签（kpi）不提供「编辑」（内容来自数据源，不越权改文本），但复制/对准/删除可用
 *   P6 「删除」+ Ctrl+Z
 *   P7 相机移动后操作条跟随（位置变化、不丢失）
 *   P8 展厅不渲染面板操作条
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
const panels = async () => ((await docOf())?.panels ?? []);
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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-面板操作条' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-面板操作条', status: 'draft', data: { cards: [] },
      instances: [{
        instanceId: 'inst-pa-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [
        { id: 'pnl-pa-sign', component: 'sign', title: '展签甲', text: '正文甲', instanceId: null, anchor: [0, 1.1, -1.8], size: { w: 0.8, h: 0.5 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 } },
        { id: 'pnl-pa-kpi', component: 'kpi', title: '指标乙', instanceId: null, anchor: [-1.6, 1.2, -1.8], size: { w: 0.8, h: 0.5 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 } },
      ],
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

  const aimSign = await aimOf('pnl-pa-sign');
  if (aimSign) { await p.mouse.click(aimSign.x, aimSign.y); await p.waitForTimeout(700); }
  const bar = p.locator('.sc-panelactions .ov-actions');
  const barBox = await bar.boundingBox().catch(() => null);
  const acts = await bar.locator('button[data-act]').evaluateAll((els) => els.map((e) => e.getAttribute('data-act'))).catch(() => []);
  const above = !!(barBox && aimSign) && barBox.y + barBox.height <= aimSign.y + 2;
  await p.screenshot({ path: 'tests/out/spatial/ACTIONS-panel.png' });
  A('P1 选中展签出现操作条（编辑/复制/对准/删除）且在锚点上方',
    (await bar.count()) === 1 && above && ['edit', 'copy', 'focus', 'delete'].every((t) => acts.includes(t)),
    JSON.stringify({ acts, barBox, aimSign }));

  const a0 = (await panels()).find((x) => x.id === 'pnl-pa-sign')?.anchor;
  const cam0 = await camOf();

  await bar.locator('button[data-act="edit"]').click();
  await p.waitForTimeout(600);
  const edInit = await p.locator('.sp-inlineed input.sp-input').first().inputValue().catch(() => null);
  const edOpen = (await p.locator('.sp-inlineed').count()) > 0;
  await p.keyboard.press('Escape');
  await p.waitForTimeout(400);
  A('P2 「编辑」打开展签浮层并带出标题', edOpen && edInit === '展签甲', JSON.stringify({ edOpen, edInit }));

  await bar.locator('button[data-act="copy"]').click();
  await p.waitForTimeout(700);
  const afterCopy = await panels();
  const copy = afterCopy.find((x) => x.id !== 'pnl-pa-sign' && x.id !== 'pnl-pa-kpi');
  const copyOk = afterCopy.length === 3 && !!copy && Math.abs(copy.anchor[0] - ((a0?.[0] ?? 0) + 0.3)) < 1e-6;
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(600);
  const afterUndoCopy = (await panels()).length;
  A('P3 「复制」新增面板（右移 0.3），一次撤销回退', copyOk && afterUndoCopy === 2, JSON.stringify({ count: afterCopy.length, copyAnchor: copy?.anchor, afterUndoCopy }));

  const camBefore = await camOf();
  await bar.locator('button[data-act="focus"]').click().catch(async () => {
    const a2 = await aimOf('pnl-pa-sign');
    if (a2) await p.mouse.click(a2.x, a2.y);
    await p.locator('.sc-panelactions .ov-actions button[data-act="focus"]').click();
  });
  await p.waitForTimeout(1500);
  const camAfter = await camOf();
  const a1 = (await panels()).find((x) => x.id === 'pnl-pa-sign')?.anchor;
  A('P4 「对准」飞近正面、锚点不变、面板仍选中拥有操作条',
    camBefore && camAfter && dist(camBefore, camAfter) > 0.3 && !!a0 && !!a1 && dist(a0, a1) < 1e-6 && (await p.locator('.sc-panelactions').count()) === 1,
    JSON.stringify({ camMoved: camBefore && camAfter ? +dist(camBefore, camAfter).toFixed(2) : null }));

  // P7 相机移动后操作条跟随（位置变化）
  const barBox1 = await p.locator('.sc-panelactions').boundingBox();
  await p.evaluate(() => window.__spViewer?.current?.loadCameraConfig?.({ position: [1.2, 1.7, 0.6], target: [0, 1.2, -1.8], zoom: 1 }));
  await p.waitForTimeout(1200);
  const barBox2 = await p.locator('.sc-panelactions').boundingBox().catch(() => null);
  A('P7 相机移动后操作条跟随', !!barBox1 && !!barBox2 && (Math.abs(barBox1.x - barBox2.x) > 5 || Math.abs(barBox1.y - barBox2.y) > 5),
    JSON.stringify({ b1: barBox1 && [Math.round(barBox1.x), Math.round(barBox1.y)], b2: barBox2 && [Math.round(barBox2.x), Math.round(barBox2.y)] }));

  // P5 kpi 面板：无「编辑」，有复制/对准/删除（先复位机位，避免 P7 挪走后 kpi 在画面外）
  await p.evaluate(() => window.__spViewer?.current?.loadCameraConfig?.({ position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], zoom: 1 }));
  await p.waitForTimeout(1200);
  const aimKpi = await aimOf('pnl-pa-kpi');
  if (aimKpi) { await p.mouse.click(aimKpi.x, aimKpi.y); await p.waitForTimeout(700); }
  const actsK = await p.locator('.sc-panelactions .ov-actions button[data-act]').evaluateAll((els) => els.map((e) => e.getAttribute('data-act'))).catch(() => []);
  A('P5 非展签面板不提供「编辑」', (await p.locator('.sc-panelactions').count()) === 1 && !actsK.includes('edit') && ['copy', 'focus', 'delete'].every((t) => actsK.includes(t)),
    JSON.stringify({ actsK }));

  // P6 删除 + 撤销
  await p.locator('.sc-panelactions .ov-actions button[data-act="delete"]').click();
  await p.waitForTimeout(600);
  const afterDel = (await panels()).length;
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(600);
  const afterUndoDel = (await panels()).length;
  A('P6 「删除」移除面板，Ctrl+Z 可撤销', afterDel === 1 && afterUndoDel === 2, JSON.stringify({ afterDel, afterUndoDel }));

  // P8 展厅不渲染
  await p.goto('about:blank');
  await p.waitForTimeout(400);
  const pub = await api(`/scenes/${scene}/publish`, { method: 'POST' });
  const pt = pub.body?.publishToken ?? '';
  await p.goto(`${WEB}/showroom?scene=${scene}${pt ? `&pt=${encodeURIComponent(pt)}` : ''}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(9000);
  A('P8 展厅无面板操作条（只读）', (await p.locator('.sc-panelactions').count()) === 0, `publish=${pub.status}`);

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
