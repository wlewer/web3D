/**
 * 内容链路验收（2026-11-12 夜）：网页面板可交互 + 动态数据在展厅生效
 *
 *   T1 编辑器里大屏面板以 iframe 呈现
 *   T2 iframe 内按钮点得动（提交 → 确认 → 已提交）——"模板上的操控交互按钮"
 *   T3 展签绑数据源 → 前台预览发起 /dashboard/frames 且拿到真值（动态数据）
 *   T4 展厅同样能点 iframe 按钮（编辑器/展厅同一套浮层）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.argv[2] || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const TPL = '/app/dashboard-templates/001%20%E6%9C%8D%E5%8A%A1%E5%A4%A7%E6%95%B0%E6%8D%AE%E5%8F%AF%E8%A7%86%E5%8C%96%E7%9B%91%E7%AE%A1%E5%B9%B3%E5%8F%B0/index.html';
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
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
const frames = [];
const watchFrames = (page) => page.on('response', async (r) => {
  // 预览草稿走 /dashboard/frames；已发布走 /scenes/public/*/panel-frame —— 两个都收
  if (/\/dashboard\/frames|\/panel-frame/.test(r.url())) {
    try { frames.push({ url: r.url().split('?')[0].slice(-40), status: r.status(), body: (await r.text()).slice(0, 200) }); } catch { /* ignore */ }
  }
});
let scene = null, dsId = '';
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const roomRaw = await api(`/models/${ROOM}`); const d = roomRaw?.data ?? roomRaw;
  if (!d?.id) throw new Error('room model not found');

  // 数据源：公网 JSON（与 _datasource_frames_probe 同源做法）
  const ds = await api('/datasources', { method: 'POST', body: JSON.stringify({ name: '内容链路-动态数据', type: 'rest', config: { endpoint: 'https://jsonplaceholder.typicode.com/todos/1', method: 'GET' }, refresh_interval: 5 }) });
  dsId = (ds?.data ?? ds)?.id ?? '';
  console.log('datasource', dsId);

  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '内容链路' }) });
  scene = (c.data || c).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '内容链路', status: 'draft', cruise: null, coverUrl: null, panelCullM: null,
      data: { cards: [] }, instances: [],
      panels: [
        { id: 'pnl-web', title: '大屏', component: 'web', instanceId: null, anchor: [0, 1.35, -1.7], size: { w: 3.2, h: 1.8 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0, resource: TPL } },
        { id: 'pnl-live', title: '实时读数', component: 'sign', instanceId: null, anchor: [2.0, 1.35, -1.7], size: { w: 0.62, h: 0.36 }, rotationY: 0, text: '待取数', binding: dsId ? { datasourceId: dsId, fields: [{ label: '任务', path: 'title' }, { label: '完成', path: 'completed' }], refreshMs: 3000 } : { datasourceId: '', fields: [], refreshMs: 0 } },
      ],
      room: {
        model: { modelId: d.id, name: d.name, url: abs(d.stream_url || d.model_url), format: String(d.format || 'ply'), streaming: true, modelTransform: d.metadata_json?.renderConfig?.modelTransform, cameraParams: d.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.35, 1.6], target: [0, 1.35, -1.7], fov: 60 },
        description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);
  await p.screenshot({ path: 'tests/out/spatial/CONTENT-editor.png' });

  const fr = p.frameLocator('.ov-web__frame');
  A('T1 编辑器里大屏以 iframe 呈现', (await p.locator('.ov-web__frame').count()) > 0);
  let editorClick = false;
  try {
    await fr.locator('#x-demo-submit').click({ timeout: 8000 });
    await p.waitForTimeout(400);
    await fr.locator('#x-demo-ok').click({ timeout: 5000 });
    await p.waitForTimeout(700);
    editorClick = await fr.locator('#x-demo-done').isVisible().catch(() => false);
  } catch (e) { console.log('editor iframe click EX', e?.message?.slice(0, 90)); }
  A('T2 编辑器内 iframe 按钮可点（提交→确认→已提交）', editorClick);
  await p.screenshot({ path: 'tests/out/spatial/CONTENT-editor-clicked.png' });

  // 编辑器示意视图（不取数）——确认字段标签画在贴片上
  const signPx = await p.evaluate(() => {
    const o = window.__scGizmo?.getPanelObject?.('pnl-live');
    const cv = o?.material?.map?.image;
    if (!cv?.getContext) return null;
    const g = cv.getContext('2d');
    return [[0.5, 0.35], [0.5, 0.62]].map(([x, y]) => Array.from(g.getImageData(Math.round(cv.width * x), Math.round(cv.height * y), 1, 1).data));
  });
  A('T3a 编辑器贴片画出示意读数（非空白）', Array.isArray(signPx) && signPx.some((px) => px[3] > 10), JSON.stringify(signPx));

  // 预览 → 展厅：动态数据 + 同一套 iframe
  watchFrames(p);
  const [popup] = await Promise.all([
    ctx.waitForEvent('page', { timeout: 25000 }),
    p.locator('.sp-top .sp-tbtn', { hasText: '预览' }).click(),
  ]);
  watchFrames(popup);
  await popup.waitForLoadState('domcontentloaded');
  await popup.waitForTimeout(7000);
  await popup.screenshot({ path: 'tests/out/spatial/CONTENT-showroom.png' });

  // 真值判据：200 + data 里确实有 label→value（字段映射后的键是中文 label），不是 fallback 演示帧
  const good = frames.filter((f) => f.status === 200 && /"data":\s*\{\s*"[^"]+"\s*:\s*"[^"]+/.test(f.body || '') && !/"fallback":\s*true/.test(f.body || ''));
  A('T3b 展厅发起取数并拿到真值（预览走草稿通道）', good.length > 0, JSON.stringify(frames.slice(0, 2)));

  const pfr = popup.frameLocator('.ov-web__frame');
  let showroomClick = false;
  try {
    await pfr.locator('#x-demo-submit').click({ timeout: 8000 });
    await popup.waitForTimeout(400);
    await pfr.locator('#x-demo-ok').click({ timeout: 5000 });
    await popup.waitForTimeout(700);
    showroomClick = await pfr.locator('#x-demo-done').isVisible().catch(() => false);
  } catch (e) { console.log('showroom iframe click EX', e?.message?.slice(0, 90)); }
  A('T4 展厅同一套 iframe 也能点（编辑器=展厅）', showroomClick);

  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('Z1 无脚本异常', real.length === 0, real.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (dsId) { try { await api(`/datasources/${dsId}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
