/**
 * 2D = 内容 2D，模型仍是 3D（2026-11-13）
 *   T0 3D 基线：面板走 3D 贴片（浮层只有卡片）、相机透视
 *   T1 切 2D：相机仍是透视且机位不变（模型不被压平/不动），sign/kpi/web 变成 2D 浮层，image 仍贴片
 *   T2 画布仍在渲染（模型没被全屏 iframe 盖掉）
 *   T3 点浮层展签 → 选中面板（不是选中卡片）；双击 → 就地编辑
 *   T4 网页面板操作条有「浏览」→ 打开大屏 iframe；Esc 关闭后仍留在 2D
 *   T5 退出 2D：面板回到 3D 贴片（浮层节点消失），机位不变
 * 临时场景软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
const IMG = '/app/scene-notes/0c67f218d04143d38bbcdf9f3ae5cef2.jpg';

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

const camOf = () => p.evaluate(() => {
  const c = window.__spViewer?.current?.getCamera?.();
  return c ? { pos: [c.position.x, c.position.y, c.position.z], persp: c.isPerspectiveCamera === true } : null;
});
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);
const ovIds = () => p.evaluate(() => [...document.querySelectorAll('[data-ov-id]')].map((e) => e.getAttribute('data-ov-id')));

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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-2D语义' }) });
  scene = (c.body.data || c.body).id;
  const mk = (id, component, extra = {}) => ({
    id, component, instanceId: null, size: { w: 0.8, h: 0.5 }, rotationY: 0,
    binding: { datasourceId: '', fields: [], refreshMs: 0 }, ...extra,
  });
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-2D语义', status: 'draft',
      instances: [{
        instanceId: 'inst-2d-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [
        mk('pnl-sign2d', 'sign', { title: '旧展签2D', text: '正文', anchor: [0, 1.3, -1.8] }),
        mk('pnl-kpi2d', 'kpi', { title: '指标2D', anchor: [-1.5, 1.3, -1.8] }),
        mk('pnl-img2d', 'image', { title: '图片2D', anchor: [1.5, 1.3, -1.8], binding: { datasourceId: '', fields: [], refreshMs: 0, resource: IMG } }),
        mk('pnl-web2d', 'web', { title: '大屏2D', anchor: [0, 0.5, -1.6], size: { w: 1.6, h: 0.9 }, binding: { datasourceId: '', fields: [], refreshMs: 0, resource: 'http://localhost:8000/docs' } }),
      ],
      data: { cards: [{
        id: 'crd-2d', kind: 'text', title: '卡2D', text: '二维卡', instanceId: null,
        anchor: [1.4, 0.7, -1.4], sizePx: { w: 220, h: 100 }, priority: 50, placement: 'world', occlusion: 'none',
        binding: { datasourceId: '', fields: [], refreshMs: 0 },
      }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.6, 1.8], target: [0, 1.2, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);

  const cam0 = await camOf();
  const ids0 = await ovIds();
  A('T0 3D 基线：面板走贴片（网页本就浮层）、相机透视', !!cam0 && cam0.persp && ids0.includes('crd-2d') && ids0.includes('pnl-web2d') && !ids0.includes('pnl-sign2d') && !ids0.includes('pnl-kpi2d'), JSON.stringify({ cam0, ids0 }));

  // T1 切 2D
  await p.locator('.sp-switch button', { hasText: '2D' }).click();
  await p.waitForTimeout(1500);
  const cam1 = await camOf();
  const ids1 = await ovIds();
  const has = (x) => ids1.includes(x);
  const camSame = !!cam0 && !!cam1 && dist(cam0.pos, cam1.pos) < 0.05;
  A('T1 2D：相机仍透视且机位不变（模型不被压平）', !!cam1 && cam1.persp && camSame, JSON.stringify({ persp: cam1?.persp, camΔ: cam0 && cam1 ? +dist(cam0.pos, cam1.pos).toFixed(3) : null }));
  A('T1b 2D：sign/kpi/web 变 2D 浮层；image 仍贴片', has('pnl-sign2d') && has('pnl-kpi2d') && has('pnl-web2d') && !has('pnl-img2d') && has('crd-2d'), JSON.stringify(ids1));

  const canvasCount = await p.evaluate(() => document.querySelectorAll('.sc-stage__viewport canvas').length);
  const browseOpen = await p.locator('.sp-browse').count();
  A('T2 模型画布仍在渲染、未被全屏大屏盖住', canvasCount >= 1 && browseOpen === 0, JSON.stringify({ canvasCount, browseOpen }));

  // T3 点浮层展签 = 选面板；双击就地编辑
  const signNode = p.locator('[data-ov-id="pnl-sign2d"]');
  await signNode.first().click({ force: true });
  await p.waitForTimeout(500);
  const paneSign = await p.evaluate(() => (document.querySelector('.sp-panel--r')?.textContent || '').includes('展签内容'));
  await signNode.first().dblclick({ force: true });
  await p.waitForTimeout(600);
  const edInit = await p.locator('.sp-inlineed input.sp-input').first().inputValue().catch(() => null);
  const edOpen = (await p.locator('.sp-inlineed').count()) > 0;
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  A('T3 2D 下点展签选中面板、双击就地编辑', paneSign && edOpen && edInit === '旧展签2D', JSON.stringify({ paneSign, edOpen, edInit }));

  // T4 网页面板「浏览」
  await p.evaluate(() => document.querySelector('[data-ov-id="pnl-web2d"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await p.waitForTimeout(500);
  // 2D 下可 DOM 化的面板操作条贴在浮层节点上（不是 .sc-panelactions）
  const barBrowse = await p.locator('.ov-actions button[data-act="browse"]').count();
  if (barBrowse) await p.locator('.ov-actions button[data-act="browse"]').click();
  await p.waitForTimeout(1200);
  const browseShown = (await p.locator('.sp-browse').count()) > 0;
  await p.keyboard.press('Escape');
  await p.waitForTimeout(800);
  const browseClosed = (await p.locator('.sp-browse').count()) === 0;
  const still2d = await p.evaluate(() => !!document.querySelector('.sp-switch button[aria-pressed="true"]') && [...document.querySelectorAll('.sp-switch button')].find((b2) => b2.textContent === '2D')?.getAttribute('aria-pressed') === 'true');
  A('T4 网页面板可「浏览」放大，Esc 只关浏览、仍在 2D', barBrowse === 1 && browseShown && browseClosed && still2d, JSON.stringify({ barBrowse, browseShown, browseClosed, still2d }));

  // T6 2D 里可直接拖展签浮层改位置（与卡片同手感）
  const signNode2 = p.locator('[data-ov-id="pnl-sign2d"]');
  const aBefore = (await p.evaluate(() => window.__scGizmo?.doc?.()))?.panels?.find((x) => x.id === 'pnl-sign2d')?.anchor;
  const camBeforeDrag = await camOf();
  const sb = await signNode2.first().boundingBox();
  if (sb) {
    const sx = sb.x + sb.width / 2, sy = sb.y + Math.min(12, sb.height / 2);
    await p.mouse.move(sx, sy); await p.mouse.down();
    for (let i = 1; i <= 6; i++) await p.mouse.move(sx + i * 16, sy + i * 4);
    await p.mouse.up();
    await p.waitForTimeout(600);
  }
  const aAfter = (await p.evaluate(() => window.__scGizmo?.doc?.()))?.panels?.find((x) => x.id === 'pnl-sign2d')?.anchor;
  const camAfterDrag = await camOf();
  const moved2d = aBefore && aAfter ? dist(aBefore, aAfter) : 0;
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(500);
  const aUndo = (await p.evaluate(() => window.__scGizmo?.doc?.()))?.panels?.find((x) => x.id === 'pnl-sign2d')?.anchor;
  A('T6 2D 浮层展签可直接拖动（一次撤销可回退、镜头不动）',
    moved2d > 0.05 && !!camBeforeDrag && !!camAfterDrag && dist(camBeforeDrag.pos, camAfterDrag.pos) < 0.05 && !!aBefore && !!aUndo && dist(aBefore, aUndo) < 1e-6,
    JSON.stringify({ moved2d: +moved2d.toFixed(3), camΔ: camBeforeDrag && camAfterDrag ? +dist(camBeforeDrag.pos, camAfterDrag.pos).toFixed(3) : null }));

  // T5 退出 2D：回到贴片，机位不变
  await p.locator('.sp-switch button', { hasText: '3D' }).click();
  await p.waitForTimeout(1200);
  const cam2 = await camOf();
  const ids2 = await ovIds();
  A('T5 退出 2D：面板回贴片、机位不变', ids2.includes('crd-2d') && ids2.includes('pnl-web2d') && !ids2.includes('pnl-sign2d') && !ids2.includes('pnl-kpi2d') && !!cam2 && dist(cam2.pos, cam0.pos) < 0.05, JSON.stringify({ ids2, camΔ: cam2 && cam0 ? +dist(cam2.pos, cam0.pos).toFixed(3) : null }));

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
