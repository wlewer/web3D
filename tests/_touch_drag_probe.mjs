/**
 * 触屏（iPhone 13）2D 内容模式：浮层拖动 + 触屏双击编辑（2026-11-13）
 *   H1 2D 下卡片/展签是浮层、模型仍 3D 透视
 *   H2 触屏拖动展签浮层 → 锚点变、镜头不动
 *   H3 触屏拖动卡片浮层 → 锚点变、镜头不动
 *   H4 触屏单击只选中、不弹编辑
 *   H5 触屏双击（两次轻点）打开就地编辑
 *   H6 无横向溢出、无脚本异常
 * 临时场景软删。
 */
import { chromium, devices } from 'playwright';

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

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11'] });
const ctx = await b.newContext({ ...devices['iPhone 13'] });
const p = await ctx.newPage();
const cdp = await ctx.newCDPSession(p);
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

const docOf = () => p.evaluate(() => window.__scGizmo?.doc?.() ?? null);
const camOf = () => p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? { pos: [c.position.x, c.position.y, c.position.z], persp: !!c.isPerspectiveCamera } : null; });
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);
const touchDrag = async (x0, y0, dx, dy, steps = 6) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (dx * i) / steps, y: y0 + (dy * i) / steps }] });
    await p.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};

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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-触屏拖动' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-触屏拖动', status: 'draft',
      instances: [{
        instanceId: 'inst-tc-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [{ id: 'pnl-tc', component: 'sign', title: '触屏展签', text: '正文', instanceId: null, anchor: [0, 1.25, -1.7], size: { w: 0.8, h: 0.5 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
      data: { cards: [{
        id: 'crd-tc', kind: 'text', title: '触屏卡', text: '二维', instanceId: null,
        anchor: [0.9, 0.7, -1.4], sizePx: { w: 190, h: 92 }, priority: 50, placement: 'world', occlusion: 'none',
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
  for (let i = 0; i < 50; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);

  const btn2d = p.locator('.sp-switch button', { hasText: '2D' });
  await btn2d.scrollIntoViewIfNeeded().catch(() => {});
  await btn2d.click({ force: true });
  await p.waitForTimeout(1500);

  const cam0 = await camOf();
  const ids = await p.evaluate(() => [...document.querySelectorAll('[data-ov-id]')].map((e) => e.getAttribute('data-ov-id')));
  A('H1 触屏 2D：sign/card 浮层化、模型仍 3D 透视', ids.includes('pnl-tc') && ids.includes('crd-tc') && !!cam0 && cam0.persp, JSON.stringify({ ids, persp: cam0?.persp }));

  // H2 触屏拖动展签
  const signNode = p.locator('[data-ov-id="pnl-tc"]');
  const sb = await signNode.first().boundingBox();
  const a0 = (await docOf())?.panels?.find((x) => x.id === 'pnl-tc')?.anchor;
  if (sb) await touchDrag(sb.x + sb.width / 2, sb.y + Math.min(12, sb.height / 2), 50, 30);
  await p.waitForTimeout(600);
  const a1 = (await docOf())?.panels?.find((x) => x.id === 'pnl-tc')?.anchor;
  const cam1 = await camOf();
  A('H2 触屏拖展签：锚点变、镜头不动', !!a0 && !!a1 && dist(a0, a1) > 0.03 && !!cam1 && dist(cam0.pos, cam1.pos) < 0.05,
    JSON.stringify({ moved: a0 && a1 ? +dist(a0, a1).toFixed(3) : null, camΔ: +dist(cam0.pos, cam1.pos).toFixed(3) }));

  // H3 触屏拖卡片
  const cardNode = p.locator('[data-ov-id="crd-tc"]');
  const cb = await cardNode.first().boundingBox();
  const card0 = (await docOf())?.data?.cards?.find((x) => x.id === 'crd-tc');
  const c0 = card0?.anchor;
  if (cb) await touchDrag(cb.x + cb.width / 2, cb.y + Math.min(12, cb.height / 2), -45, 25);
  await p.waitForTimeout(600);
  const card1 = (await docOf())?.data?.cards?.find((x) => x.id === 'crd-tc');
  const c1 = card1?.anchor;
  const cam2 = await camOf();
  // 新口径（圆点必须贴墙）：有表面时锚点吸表面；没表面时锚点不动、位移记 offsetPx
  const offMoved = card0 && card1 && Math.hypot((card1.offsetPx?.[0] ?? 0) - (card0.offsetPx?.[0] ?? 0), (card1.offsetPx?.[1] ?? 0) - (card0.offsetPx?.[1] ?? 0)) > 1;
  A('H3 触屏拖卡：卡移动（锚点或像素偏移）、镜头不动',
    !!c0 && !!c1 && (dist(c0, c1) > 0.03 || offMoved) && !!cam2 && dist(cam1.pos, cam2.pos) < 0.05,
    JSON.stringify({ moved: c0 && c1 ? +dist(c0, c1).toFixed(3) : null, offMoved }));

  // H4 单击（tap）只选中
  const cb2 = await cardNode.first().boundingBox();
  if (cb2) await p.touchscreen.tap(cb2.x + cb2.width / 2, cb2.y + Math.min(12, cb2.height / 2));
  await p.waitForTimeout(600);
  A('H4 触屏单击不弹编辑', (await p.locator('.sp-inlineed').count()) === 0, `inlineed=${await p.locator('.sp-inlineed').count()}`);

  // H5 触屏双击（两次轻点）
  if (cb2) {
    const tx = cb2.x + cb2.width / 2, ty = cb2.y + Math.min(12, cb2.height / 2);
    await p.touchscreen.tap(tx, ty);
    await p.waitForTimeout(120);
    await p.touchscreen.tap(tx, ty);
  }
  await p.waitForTimeout(700);
  const edOpen = (await p.locator('.sp-inlineed').count()) > 0;
  const edTitle = edOpen ? await p.locator('.sp-inlineed input.sp-input').first().inputValue().catch(() => null) : null;
  A('H5 触屏双击打开就地编辑', edOpen && edTitle === '触屏卡', JSON.stringify({ edOpen, edTitle }));
  if (edOpen) await p.locator('.sp-inlineed__x').click().catch(() => {});

  // H7 长按 800ms 松手不弹编辑；紧随的一次轻点也不构成双击
  const cb3 = await cardNode.first().boundingBox();
  if (cb3) {
    const tx = cb3.x + cb3.width / 2, ty = cb3.y + Math.min(12, cb3.height / 2);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tx, y: ty }] });
    await p.waitForTimeout(800);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.waitForTimeout(400);
    const afterLong = await p.locator('.sp-inlineed').count();
    await p.touchscreen.tap(tx, ty);
    await p.waitForTimeout(400);
    A('H7 长按不弹编辑，且不参与双击配对', afterLong === 0 && (await p.locator('.sp-inlineed').count()) === 0,
      JSON.stringify({ afterLong, afterTap: await p.locator('.sp-inlineed').count() }));
  } else { A('H7 长按不弹编辑', false, 'no card box'); }

  // H8 拖动收尾 + 立刻轻点 ≠ 双击
  const cb4 = await cardNode.first().boundingBox();
  if (cb4) {
    const tx = cb4.x + cb4.width / 2, ty = cb4.y + Math.min(12, cb4.height / 2);
    await touchDrag(tx, ty, 40, 10);
    await p.waitForTimeout(80);
    await p.touchscreen.tap(tx + 40, ty + 10);
    await p.waitForTimeout(500);
    A('H8 拖动后立刻轻点不弹编辑', (await p.locator('.sp-inlineed').count()) === 0, `inlineed=${await p.locator('.sp-inlineed').count()}`);
  }

  // H9 触屏可点操作条：选中卡 → 复制 → 多一张
  const beforeCards = ((await docOf())?.data?.cards ?? []).length;
  const cb5 = await cardNode.first().boundingBox();
  if (cb5) await p.touchscreen.tap(cb5.x + cb5.width / 2, cb5.y + Math.min(12, cb5.height / 2));
  await p.waitForTimeout(600);
  const copyBtn = p.locator('.ov-actions button[data-act="copy"]');
  if (await copyBtn.count()) await copyBtn.first().tap().catch(async () => copyBtn.first().click());
  await p.waitForTimeout(600);
  const afterCards = ((await docOf())?.data?.cards ?? []).length;
  A('H9 触屏可操作条「复制」', afterCards === beforeCards + 1, JSON.stringify({ beforeCards, afterCards }));

  const dims = await p.evaluate(() => ({ vw: innerWidth, docW: document.documentElement.scrollWidth }));
  A('H6 无横向溢出', dims.docW <= dims.vw + 1, JSON.stringify(dims));

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
