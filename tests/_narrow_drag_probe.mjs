/**
 * 窄屏（820）2D 内容模式：浮层拖动与悬停提示（2026-11-13）
 *   W1 2D 下 sign/card 走浮层，模型仍 3D 透视
 *   W2 悬停浮层出现操作提示（拖动移动 · 双击编辑 · 右下角缩放）
 *   W3 拖展签浮层 → 锚点变、镜头不动、无横向溢出
 *   W4 拖卡片浮层 → 锚点变、镜头不动
 *   W5 Ctrl+Z 可回退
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

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1000,1300'] });
const ctx = await b.newContext({ viewport: { width: 820, height: 1100 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

const docOf = () => p.evaluate(() => window.__scGizmo?.doc?.() ?? null);
const camOf = () => p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? { pos: [c.position.x, c.position.y, c.position.z], persp: !!c.isPerspectiveCamera } : null; });
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);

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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-窄屏拖动' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-窄屏拖动', status: 'draft',
      instances: [{
        instanceId: 'inst-nw-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [{ id: 'pnl-nw', component: 'sign', title: '窄屏展签', text: '正文', instanceId: null, anchor: [0, 1.25, -1.7], size: { w: 0.8, h: 0.5 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
      data: { cards: [{
        id: 'crd-nw', kind: 'text', title: '窄屏卡', text: '二维', instanceId: null,
        anchor: [1.1, 0.8, -1.4], sizePx: { w: 200, h: 96 }, priority: 50, placement: 'world', occlusion: 'none',
        binding: { datasourceId: '', fields: [], refreshMs: 0 },
      }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 1.7], target: [0, 1.2, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);

  await p.locator('.sp-switch button', { hasText: '2D' }).click();
  await p.waitForTimeout(1500);
  const cam0 = await camOf();
  const ids = await p.evaluate(() => [...document.querySelectorAll('[data-ov-id]')].map((e) => e.getAttribute('data-ov-id')));
  A('W1 窄屏 2D：sign/card 浮层化、模型仍 3D 透视', !!ids.includes('pnl-nw') && ids.includes('crd-nw') && !!cam0 && cam0.persp, JSON.stringify({ ids, persp: cam0?.persp }));

  // W2 悬停提示
  const signNode = p.locator('[data-ov-id="pnl-nw"]');
  await signNode.first().hover({ force: true });
  await p.waitForTimeout(400);
  const hint = signNode.locator('.ov-card__hint');
  const hintText = await hint.first().textContent().catch(() => '');
  const hintOpacity = await hint.first().evaluate((el) => parseFloat(getComputedStyle(el).opacity || '0')).catch(() => 0);
  A('W2 悬停出现操作提示', hintOpacity > 0.5 && hintText.includes('拖动移动'), JSON.stringify({ hintText, hintOpacity }));

  // W3 拖展签浮层
  const sb = await signNode.first().boundingBox();
  const a0 = (await docOf())?.panels?.find((x) => x.id === 'pnl-nw')?.anchor;
  const camBefore = await camOf();
  if (sb) {
    const sx = sb.x + sb.width / 2, sy = sb.y + Math.min(14, sb.height / 2);
    await p.mouse.move(sx, sy); await p.mouse.down();
    for (let i = 1; i <= 6; i++) await p.mouse.move(sx + i * 8, sy + i * 5);
    await p.mouse.up();
    await p.waitForTimeout(600);
  }
  const a1 = (await docOf())?.panels?.find((x) => x.id === 'pnl-nw')?.anchor;
  const camAfter = await camOf();
  const dims = await p.evaluate(() => ({ vw: innerWidth, docW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth }));
  A('W3 窄屏拖展签浮层：锚点变、镜头不动、无横向溢出',
    !!a0 && !!a1 && dist(a0, a1) > 0.03 && !!camBefore && !!camAfter && dist(camBefore.pos, camAfter.pos) < 0.05 && dims.docW <= dims.vw + 1,
    JSON.stringify({ moved: a0 && a1 ? +dist(a0, a1).toFixed(3) : null, camΔ: camBefore && camAfter ? +dist(camBefore.pos, camAfter.pos).toFixed(3) : null, dims }));

  // W5 撤销
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(500);
  const aUndo = (await docOf())?.panels?.find((x) => x.id === 'pnl-nw')?.anchor;
  A('W5 Ctrl+Z 回退浮层位移', !!a0 && !!aUndo && dist(a0, aUndo) < 1e-6, JSON.stringify({ a0, aUndo }));

  // W4 拖卡片浮层
  const cardNode = p.locator('[data-ov-id="crd-nw"]');
  const c0 = (await docOf())?.data?.cards?.find((x) => x.id === 'crd-nw')?.anchor;
  const cb = await cardNode.first().boundingBox();
  const camB2 = await camOf();
  if (cb) {
    const sx = cb.x + cb.width / 2, sy = cb.y + Math.min(14, cb.height / 2);
    await p.mouse.move(sx, sy); await p.mouse.down();
    for (let i = 1; i <= 6; i++) await p.mouse.move(sx - i * 7, sy + i * 4);
    await p.mouse.up();
    await p.waitForTimeout(600);
  }
  const c1 = (await docOf())?.data?.cards?.find((x) => x.id === 'crd-nw')?.anchor;
  const camA2 = await camOf();
  A('W4 窄屏拖卡片浮层：锚点变、镜头不动',
    !!c0 && !!c1 && dist(c0, c1) > 0.03 && !!camB2 && !!camA2 && dist(camB2.pos, camA2.pos) < 0.05,
    JSON.stringify({ moved: c0 && c1 ? +dist(c0, c1).toFixed(3) : null }));

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
