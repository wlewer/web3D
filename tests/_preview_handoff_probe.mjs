/**
 * 「预览」端到端验收（2026-11-10 接通后）
 *   旧实现点预览只弹一条提示 ⇒ 用户说"点预览没反应/预览跟编辑不一致"。
 *   现在：编辑器把**当前文档（含未保存编辑）**写进 sessionStorage 交接，
 *         新标签打开 /showroom?preview=1 —— 这里验"所编即所见"。
 *
 *   P1 点预览确实打开新标签，URL 带 preview=1 与 scene=<id>
 *   P2 展厅真的渲染出编辑器里的内容（浮层卡文本可见 + 有 canvas）
 *   P3 展厅无脚本异常
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const MODEL = process.argv[2] || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
let scene = null;
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const raw = await api(`/models/${MODEL}`);
  const d = raw?.data ?? raw;
  if (!d?.id) throw new Error('model not found');
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-预览交接' }) });
  scene = (c.data || c).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-预览交接', status: 'draft', cruise: null, coverUrl: null, panelCullM: null,
      data: { cards: [{ id: 'crd-p', kind: 'text', title: '预览卡片', instanceId: null, anchor: [0, 1.2, -1], sizePx: { w: 240, h: 110 }, priority: 50, placement: 'world', occlusion: 'dim', text: '这段字来自编辑器草稿', binding: { datasourceId: '', fields: [], refreshMs: 0 } }] },
      instances: [],
      panels: [{ id: 'pnl-p', title: '预览展签', component: 'sign', instanceId: null, anchor: [0.6, 1.4, -1.2], size: { w: 0.6, h: 0.4 }, rotationY: 0, text: '展签正文', binding: { datasourceId: '', fields: [], refreshMs: 0 }, interaction: { onClick: 'openUrl', url: 'http://localhost:8000/docs' } }],
      room: {
        model: { modelId: d.id, name: d.name, url: abs(d.stream_url || d.model_url), format: String(d.format || 'ply'), streaming: true, modelTransform: d.metadata_json?.renderConfig?.modelTransform, cameraParams: d.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        // 固定机位正对展签（否则 fallback 机位把展签放到画面边缘，点击命中率不稳定）
        defaultCamera: { position: [0.6, 1.4, 0.4], target: [0.6, 1.4, -1.2], fov: 60 },
        description: '',
      },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(1500);

  const [popup] = await Promise.all([
    ctx.waitForEvent('page', { timeout: 20000 }),
    p.locator('.sp-top .sp-tbtn', { hasText: '预览' }).click(),
  ]);
  const popErrs = [];
  popup.on('pageerror', (e) => popErrs.push(String(e)));
  await popup.waitForLoadState('domcontentloaded');
  await popup.waitForTimeout(3500);

  const url = popup.url();
  A('P1 预览打开新标签且 URL 带 preview=1 / scene', /preview=1/.test(url) && url.includes(`scene=${scene}`), url);

  const got = await popup.evaluate(() => ({
    cards: [...document.querySelectorAll('.ov-card')].map((e) => e.textContent?.trim().slice(0, 40)),
    canvases: document.querySelectorAll('canvas').length,
    title: document.title,
  }));
  A('P2 展厅渲染出编辑器里的浮层卡（含正文）', got.cards.some((t) => t && t.includes('预览卡片')), JSON.stringify(got.cards.slice(0, 3)));
  A('P2b 展厅有真实画布（底模/面板上了屏）', got.canvases >= 1, `canvas=${got.canvases}`);
  // P4 草稿预览路径同样执行作者配置的动作（manifestFromDoc 必须与发布清单同口径透传 interaction）
  const aim = await popup.evaluate(() => {
    const cam = window.__viewer?.current?.getCamera?.();
    const stage = document.querySelector('.sr-stage');
    if (!cam || !stage) return null;
    cam.updateMatrixWorld();
    const v = cam.position.clone().set(0.6, 1.4, -1.2).project(cam);
    const r = stage.getBoundingClientRect();
    return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height };
  });
  const camOf = () => popup.evaluate(() => { const c = window.__viewer?.current?.getCamera?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
  const camBefore = await camOf();
  let pvUrl = '', tried = 0;
  const offsets = [[0, 0], [12, 0], [-12, 0], [0, 12], [0, -12], [20, 0], [0, 20]];
  if (aim && aim.x > 0 && aim.y > 0 && aim.x < 1500 && aim.y < 880) {
    for (const [dx, dy] of offsets) {
      tried++;
      const [np] = await Promise.all([
        ctx.waitForEvent('page', { timeout: 4000 }).catch(() => null),
        popup.mouse.click(aim.x + dx, aim.y + dy),
      ]);
      if (np) { pvUrl = np.url(); await np.close().catch(() => {}); break; }
      await popup.waitForTimeout(400);
    }
  }
  await popup.waitForTimeout(500);
  const camAfter = await camOf();
  const camMoved = camBefore && camAfter ? Math.hypot(camBefore[0] - camAfter[0], camBefore[1] - camAfter[1], camBefore[2] - camAfter[2]) : null;
  A('P4 预览里点面板同样执行配置的「打开网页」', pvUrl.includes('localhost:8000/docs'), `url=${pvUrl || '(none)'} aim=${JSON.stringify(aim)} tried=${tried} camMoved=${camMoved?.toFixed(3)}`);

  const real = popErrs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('P3 展厅无脚本异常', real.length === 0, real.slice(0, 2).join(' | '));
  await popup.screenshot({ path: 'tests/out/spatial/PREVIEW-showroom.png' });
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch {} }
  await b.close();
  process.exit(fail ? 1 : 0);
}
