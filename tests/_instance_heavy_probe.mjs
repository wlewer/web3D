/**
 * 多实例场景压测（2026-11-12 夜）：底模 + 多个网格商品同时在场，落位/选中/环绕还顺不顺
 *   I1 5 个 GLB 实例 + 4 块面板全部加载
 *   I2 点实例 → 面板挂到该实例（attach 仍准）
 *   I3 有实例在场时点击→落位耗时（候选盒构建不能拖慢）
 *   I4 环绕帧率
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INSTS = [
  'd571a9e5-be8a-4b56-a602-601a84296018',
  '0424e1d2-31ed-4b85-a687-937bc6eeabd2',
  'c1f9c9cb-5b0a-499e-ab73-a1e527d39216',
  'e4305d77-a093-426b-a646-27092ef4d8cb',
  '8a542eee-398b-4ce3-8fdc-1f45dad6e3e1',
];
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const roomR = await api(`/models/${ROOM}`); const room = roomR?.data ?? roomR;

  const instances = [];
  for (let i = 0; i < INSTS.length; i++) {
    const rr = await api(`/models/${INSTS[i]}`); const m = rr?.data ?? rr;
    if (!m?.id) continue;
    instances.push({
      instanceId: `inst-h${i}`,
      model: { modelId: m.id, name: m.name, url: String(m.model_url || '').startsWith('http') ? m.model_url : `http://localhost:8000${m.model_url}`, format: 'glb' },
      alias: `商品${i + 1}`,
      transform: { position: [-2.4 + i * 1.2, 0.35, -1.4], rotation: [0, 0, 0], scale: 1 },
      fit: {}, hotspot: null, notes: [], info: {}, posterImage: null, shotCamera: null,
    });
  }
  const panels = [0, 1, 2, 3].map((i) => ({
    id: `pnl-h${i}`, title: `模板${i + 1}`, component: i === 0 ? 'sign' : i === 1 ? 'kpi' : i === 2 ? 'image' : 'web', instanceId: null,
    anchor: [-2 + i * 1.3, 1.5, -2.2], size: { w: 0.8, h: 0.5 }, rotationY: 0,
    text: '展签', binding: { datasourceId: '', fields: [], refreshMs: 0, ...(i === 3 ? { resource: '/app/dashboard-templates/001%20%E6%9C%8D%E5%8A%A1%E5%A4%A7%E6%95%B0%E6%8D%AE%E5%8F%AF%E8%A7%86%E5%8C%96%E7%9B%91%E7%AE%A1%E5%B9%B3%E5%8F%B0/index.html' } : {}) },
  }));
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '多实例压测' }) });
  scene = (c.data || c).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '多实例压测', status: 'draft', instances, panels, data: { cards: [] },
      room: { model: { modelId: room.id, name: room.name, url: `http://localhost:8000${room.stream_url || room.model_url}`, format: String(room.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, defaultCamera: { position: [0, 1.3, 1.8], target: [0, 0.8, -1.8], fov: 62 }, description: '' },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 60; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1500);
  }
  await p.waitForTimeout(3000);
  const mounted = await p.evaluate(() => (window.__scGizmo?.doc?.().instances ?? []).filter((it) => !!window.__scGizmo?.getObject3D?.(it.instanceId)).length);
  A(`I1 ${instances.length} 个网格实例全部挂载`, mounted === instances.length, `mounted=${mounted}/${instances.length}`);

  // I2 点实例 → attach
  const aim = await p.evaluate(() => {
    const g = window.__scGizmo; const cam = g?.cam?.(); const obj = g?.getObject3D?.('inst-h0');
    const cv = document.querySelector('.sc-stage__viewport canvas');
    if (!cam || !obj || !cv) return null;
    const r = cv.getBoundingClientRect();
    const v = obj.position.clone(); v.y += 0.15; v.project(cam);
    return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height };
  });
  const stage = await p.locator('.sc-stage__viewport').boundingBox();
  let attachOk = false, pickMs = null;
  if (aim) {
    await p.locator('.sp-rail__btn', { hasText: '组件' }).click({ force: true });
    await p.waitForTimeout(400);
    await p.locator('.sp-flyout .sp-tab', { hasText: '展签' }).click(); await p.waitForTimeout(500);
    await p.locator('.sp-flyout .sp-card').first().click(); await p.waitForTimeout(300);
    const xb = p.locator('.sp-flyout__x'); if (await xb.isVisible().catch(() => false)) await xb.click();
    await p.waitForTimeout(250);
    await p.mouse.click(aim.x, aim.y);
    await p.waitForTimeout(900);
    const lp = await p.evaluate(() => window.__scGizmo?.lastPlacement?.() ?? null);
    attachOk = lp?.via === 'object';
    pickMs = lp?.ms ?? null;
  }
  A('I2 多实例场景里点商品仍能贴附（via=object）', attachOk, `aim=${!!aim}`);
  A('I3 有实例在场时 点击→落位 ≤120ms', pickMs != null && pickMs <= 120, `pickMs=${pickMs}`);
  await p.screenshot({ path: 'tests/out/spatial/INSTANCE-heavy.png' });

  const raf = await p.evaluate(() => new Promise((res) => {
    const v = window.__spViewer.current; const cam = v.getCamera(); const oc = v.getOrbitControls();
    const t = oc.target.clone(); const gaps = []; let last = performance.now(); let a = 0;
    const stop = last + 1500;
    const tick = () => {
      const n = performance.now(); gaps.push(n - last); last = n; a += 0.02;
      cam.position.set(t.x + Math.sin(a) * 3.2, t.y + 0.6, t.z + Math.cos(a) * 3.2);
      cam.lookAt(t); oc.update(); v.requestRender?.();
      if (n < stop) requestAnimationFrame(tick); else res(gaps.slice(1));
    };
    requestAnimationFrame(tick);
  }));
  const avg = raf.reduce((x, y) => x + y, 0) / Math.max(1, raf.length);
  A('I4 多实例 + 多模板环绕（均值 ≤45ms）', avg <= 45, `avg=${avg.toFixed(1)}ms n=${raf.length}`);
  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('Z1 无脚本异常', real.length === 0, real.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
