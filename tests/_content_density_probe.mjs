/**
 * 内容密度压测（2026-11-12 夜）：底模上同时挂很多模板/卡片，看还顺不顺
 *   D1 12 块面板（海报/视频/展签/看板/网页）+ 24 张卡片：全部落到文档并上屏
 *   D2 环绕帧率（rAF 均值 / P90）
 *   D3 无 JS 异常、无崩溃
 *   D4 每块贴片都有真实像素（抽样）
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
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const errs = [];
let crashed = false;
p.on('pageerror', (e) => errs.push(String(e)));
p.on('crash', () => { crashed = true; });
let scene = null;
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const rr = await api(`/models/${ROOM}`); const d = rr?.data ?? rr;

  const comps = ['image', 'video', 'sign', 'kpi', 'web'];
  const panels = [];
  for (let i = 0; i < 12; i++) {
    const c = comps[i % comps.length];
    panels.push({
      id: `pnl-d${i}`, title: `模板${i + 1}`, component: c, instanceId: null,
      anchor: [-3 + (i % 4) * 2, 1.2 + Math.floor(i / 4) * 0.9, -2.2],
      size: { w: c === 'web' ? 1.8 : 0.9, h: c === 'web' ? 1.0 : 0.55 },
      rotationY: 0, text: c === 'sign' ? `展签${i + 1}` : undefined,
      binding: { datasourceId: '', fields: [], refreshMs: 0, ...(c === 'web' ? { resource: TPL } : c === 'image' ? { resource: '/app/covers/x.jpg' } : {}) },
    });
  }
  const cards = [];
  const kinds = ['gauge', 'table', 'entity', 'text', 'alert', 'reminder', 'kpi', 'sop'];
  for (let i = 0; i < 24; i++) {
    cards.push({
      id: `crd-d${i}`, kind: kinds[i % kinds.length], title: `卡片${i + 1}`, instanceId: null,
      anchor: [-3 + (i % 6) * 1.2, 0.9 + Math.floor(i / 6) * 0.8, -1.6],
      sizePx: { w: 200, h: 96 }, priority: 50, placement: 'world', occlusion: 'dim',
      content: { rows: [{ cells: ['设备', `#${i + 1}`] }, { cells: ['状态', '运行中'] }] },
      text: '正文', unit: '℃', binding: { datasourceId: '', fields: [], refreshMs: 0 },
    });
  }
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '内容密度压测' }) });
  scene = (c.data || c).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '内容密度压测', status: 'draft', instances: [], panels, data: { cards },
      room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true, modelTransform: d.metadata_json?.renderConfig?.modelTransform, cameraParams: d.camera_params }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, defaultCamera: { position: [0, 1.6, 1.8], target: [0, 1.5, -2.2], fov: 62 }, description: '' },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(4000);
  const st = await p.evaluate(() => ({
    panels: (window.__scGizmo?.doc?.().panels ?? []).length,
    cards: (window.__scGizmo?.doc?.().data?.cards ?? []).length,
    domCards: document.querySelectorAll('.ov-card').length,
    webFrames: document.querySelectorAll('.ov-web__frame').length,
    painted: (window.__scGizmo?.doc?.().panels ?? []).filter((pn) => {
      const o = window.__scGizmo?.getPanelObject?.(pn.id);
      const cv = o?.material?.map?.image;
      if (!cv?.getContext) return false;
      const g = cv.getContext('2d');
      const dd = g.getImageData(Math.round(cv.width / 2), Math.round(cv.height / 2), 1, 1).data;
      return dd[3] > 10;
    }).length,
  }));
  A('D1 12 块面板 + 24 张卡片全部落到文档', st.panels === 12 && st.cards === 24, JSON.stringify(st));
  A('D1b 浮层卡片真的上屏（DOM 卡数量 > 0）', st.domCards > 0, `domCards=${st.domCards} webFrames=${st.webFrames}`);
  A('D4 抽样面板贴片有真实像素（≥8/12）', st.painted >= 8, `painted=${st.painted}/12`);
  await p.screenshot({ path: 'tests/out/spatial/DENSITY-editor.png' });

  const raf = await p.evaluate(() => new Promise((res) => {
    const v = window.__spViewer.current; const cam = v.getCamera(); const oc = v.getOrbitControls();
    const t = oc.target.clone(); const gaps = []; let last = performance.now(); let a = 0;
    const stop = last + 1500;
    const tick = () => {
      const n = performance.now(); gaps.push(n - last); last = n; a += 0.02;
      cam.position.set(t.x + Math.sin(a) * 3.0, t.y + 0.5, t.z + Math.cos(a) * 3.0);
      cam.lookAt(t); oc.update(); v.requestRender?.();
      if (n < stop) requestAnimationFrame(tick); else res(gaps.slice(1));
    };
    requestAnimationFrame(tick);
  }));
  const avg = raf.reduce((x, y) => x + y, 0) / Math.max(1, raf.length);
  const p90 = [...raf].sort((x, y) => x - y)[Math.floor(raf.length * 0.9)] || 0;
  // ★ 判据要扣掉"底模点数"这一项：同为 12 面板 + 24 卡，E2E(54k) 16.7ms、蜜蜂(7.8M) 66ms
  //   ⇒ 大点数底模的帧率上限由点云决定（见 §49.6），不是内容密度的问题。
  const pcount = await p.evaluate(() => window.__spViewer?.current?.getStats?.()?.pointCount ?? 0);
  const lim = pcount > 3_000_000 ? { avg: 90, p90: 180 } : { avg: 45, p90: 90 };
  A(`D2 内容密集时环绕可用（点云 ${pcount.toLocaleString('en-US')}，阈值 avg≤${lim.avg}/p90≤${lim.p90}）`,
    avg <= lim.avg && p90 <= lim.p90, `avg=${avg.toFixed(1)} p90=${p90.toFixed(1)} n=${raf.length}`);
  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('D3 无脚本异常/崩溃', real.length === 0 && !crashed, real.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
