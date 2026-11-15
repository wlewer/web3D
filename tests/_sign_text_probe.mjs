/**
 * 展签正文「在右栏改 → 3D 贴片真的重画」验证（2026-11-12 夜）
 *   T1 在右栏 textarea 输入正文（真实 fill + blur）→ 文档写盘
 *   T2 贴片画布像素变化（不是只改了 state）
 *   T3 刷新后正文仍在
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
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
let scene = null;
const pixels = () => p.evaluate(() => {
  const o = window.__scGizmo?.getPanelObject?.('pnl-t');
  const cv = o?.material?.map?.image;
  if (!cv?.getContext) return null;
  const g = cv.getContext('2d');
  // 6×6 网格取样（只看 4 个点容易正好落在没字的暗背景上，误判"没重画"）
  const out = [];
  for (let gy = 0; gy < 6; gy++) {
    for (let gx = 0; gx < 6; gx++) {
      const d = g.getImageData(Math.round((cv.width * (gx + 0.5)) / 6), Math.round((cv.height * (gy + 0.5)) / 6), 1, 1).data;
      out.push(`${d[0]},${d[1]},${d[2]}`);
    }
  }
  return { w: cv.width, h: cv.height, px: out };
});
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const rr = await api(`/models/${ROOM}`); const d = rr?.data ?? rr;
  const sc = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-展签正文' }) });
  scene = (sc.data || sc).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-展签正文', status: 'draft', instances: [], data: { cards: [] },
      panels: [{ id: 'pnl-t', title: '正文测试', component: 'sign', instanceId: null, anchor: [0, 1.4, -1.6], size: { w: 0.8, h: 0.5 }, rotationY: 0, text: 'A', binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
      room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, defaultCamera: { position: [0, 1.3, 1.4], target: [0, 1.4, -1.6], fov: 60 }, description: '' },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(1500);
  await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true });
  await p.waitForTimeout(500);
  if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) { await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true }); await p.waitForTimeout(500); }
  await p.locator('.sp-flyout .sp-row', { hasText: '正文测试' }).first().click({ force: true });
  await p.waitForTimeout(700);

  const before = await pixels();
  const ta = p.locator('.sp-panel--r textarea.sp-textarea').first();
  A('T0 右栏有正文输入框', (await ta.count()) > 0, JSON.stringify(before));
  const LONG = '设备型号 YRS-2500｜额定功率 450kW｜投产 2015-06｜下次点检 2026-11-30';
  await ta.fill(LONG);
  await ta.press('Tab');
  await p.waitForTimeout(1500);
  let savedText = null;
  for (let i = 0; i < 8; i++) {
    const raw = await api(`/scenes/${scene}`); const doc = raw?.data ?? raw;
    savedText = (doc?.panels ?? []).find((x) => x.id === 'pnl-t')?.text ?? null;
    if (savedText === LONG) break;
    await p.waitForTimeout(700);
  }
  A('T1 正文写入文档', savedText === LONG, String(savedText).slice(0, 40));
  const after = await pixels();
  A('T2 贴片画布重画（像素变化）', !!before && !!after && before.px.join('|') !== after.px.join('|'), JSON.stringify({ before: before?.px, after: after?.px }));
  await p.reload({ waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(1200);
  const reloadText = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).find((x) => x.id === 'pnl-t')?.text ?? null);
  A('T3 刷新后正文仍在', reloadText === LONG, String(reloadText).slice(0, 40));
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
