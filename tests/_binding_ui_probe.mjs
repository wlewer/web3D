/**
 * 动态数据「在界面上配」的端到端验证（2026-11-12 夜）
 *   B1 右栏选数据源 → 写进文档（binding.datasourceId）
 *   B2 点「+加一个字段」并填写 显示名/路径/单位 → 写进文档（fields）
 *   B3 刷新后仍在（保存闭环）
 *   B4 预览时展厅真的用该数据源取数（/dashboard/frames 200 + 真值）
 *
 * 这是"模板上的动态数据能很好展示"的**作者路径**（不是探针直接改 JSON）。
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
const frames = [];
p.on('response', async (r) => {
  if (/\/dashboard\/frames|\/panel-frame/.test(r.url())) { try { frames.push({ status: r.status(), body: (await r.text()).slice(0, 400) }); } catch { /* ignore */ } }
});
let scene = null, dsId = '';
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const ds = await api('/datasources', { method: 'POST', body: JSON.stringify({ name: '界面配-数据', type: 'rest', config: { endpoint: 'https://jsonplaceholder.typicode.com/todos/1', method: 'GET' }, refresh_interval: 5 }) });
  dsId = (ds?.data ?? ds)?.id ?? '';
  if (!dsId) throw new Error('数据源创建失败');
  const rr = await api(`/models/${ROOM}`); const d = rr?.data ?? rr;
  const sc = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-界面配数据' }) });
  scene = (sc.data || sc).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-界面配数据', status: 'draft', instances: [], data: { cards: [] },
      panels: [{ id: 'pnl-b', title: '实时展签', component: 'sign', instanceId: null, anchor: [0, 1.4, -1.6], size: { w: 0.66, h: 0.4 }, rotationY: 0, text: '待取数', binding: { datasourceId: '', fields: [], refreshMs: 5000 } }],
      room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, defaultCamera: { position: [0, 1.3, 1.6], target: [0, 1.35, -1.6], fov: 60 }, description: '' },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(1500);

  // 选中展签
  await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true });
  await p.waitForTimeout(500);
  if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) { await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true }); await p.waitForTimeout(500); }
  await p.locator('.sp-flyout .sp-row', { hasText: '实时展签' }).first().click({ force: true });
  await p.waitForTimeout(800);

  // B1 数据源下拉：选刚建的数据源
  const dsSelect = p.locator('.sp-panel--r select').filter({ has: p.locator('option', { hasText: '不绑定' }) }).first();
  let dsOk = false;
  if ((await dsSelect.count()) > 0) {
    const opt = dsSelect.locator('option', { hasText: '界面配-数据' }).first();
    if (await opt.count()) {
      const val = await opt.getAttribute('value');
      await dsSelect.selectOption(val ?? '');
      await p.waitForTimeout(900);
      dsOk = true;
    }
  }
  let saved = null;
  for (let i = 0; i < 8; i++) {
    const raw = await api(`/scenes/${scene}`); const doc = raw?.data ?? raw;
    saved = (doc?.panels ?? []).find((x) => x.id === 'pnl-b') ?? null;
    if (saved?.binding?.datasourceId) break;
    await p.waitForTimeout(700);
  }
  A('B1 右栏选数据源 → 文档写盘', dsOk && saved?.binding?.datasourceId === dsId, JSON.stringify({ dsOk, got: saved?.binding?.datasourceId }));

  // B2 加字段并填写（真实 UI：显示名/路径/单位 三个输入）
  const addBtn = p.locator('.sp-panel--r button', { hasText: '加一个字段' }).first();
  let fieldOk = false;
  if (await addBtn.count()) {
    await addBtn.click({ force: true });
    await p.waitForTimeout(600);
    const inputs = p.locator('.sp-panel--r .sp-row input.sp-input');
    const n = await inputs.count();
    if (n >= 3) {
      await inputs.nth(n - 3).fill('任务');
      await inputs.nth(n - 2).fill('title');
      await inputs.nth(n - 1).fill('');
      await inputs.nth(n - 1).press('Tab');
      await p.waitForTimeout(900);
      fieldOk = true;
    }
  }
  let fieldSaved = null;
  for (let i = 0; i < 8; i++) {
    const raw = await api(`/scenes/${scene}`); const doc = raw?.data ?? raw;
    fieldSaved = ((doc?.panels ?? []).find((x) => x.id === 'pnl-b')?.binding?.fields ?? [])[0] ?? null;
    if (fieldSaved?.path === 'title') break;
    await p.waitForTimeout(700);
  }
  A('B2 UI 加字段（显示名/路径）→ 文档写盘', fieldOk && fieldSaved?.path === 'title' && fieldSaved?.label === '任务', JSON.stringify(fieldSaved));

  // B3 刷新后仍在
  await p.reload({ waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(1200);
  const afterReload = await p.evaluate(() => {
    const pn = (window.__scGizmo?.doc?.().panels ?? []).find((x) => x.id === 'pnl-b');
    return { ds: pn?.binding?.datasourceId ?? null, fields: pn?.binding?.fields ?? [] };
  });
  A('B3 刷新后绑定仍在', afterReload.ds === dsId && (afterReload.fields ?? []).some((f) => f.path === 'title'), JSON.stringify(afterReload));

  // B4 预览：展厅用该数据源取数
  frames.length = 0;
  const [popup] = await Promise.all([
    ctx.waitForEvent('page', { timeout: 20000 }),
    p.locator('.sp-top .sp-tbtn', { hasText: '预览' }).click(),
  ]);
  popup.on('response', async (r) => { if (/\/dashboard\/frames|\/panel-frame/.test(r.url())) { try { frames.push({ status: r.status(), body: (await r.text()).slice(0, 400) }); } catch { /* ignore */ } } });
  await popup.waitForLoadState('domcontentloaded');
  await popup.waitForTimeout(7000);
  const good = frames.filter((f) => f.status === 200 && /"data":\s*\{\s*"[^"]+"\s*:\s*"[^"]+/.test(f.body || '') && !/"fallback":\s*true/.test(f.body || ''));
  A('B4 预览用该数据源取数并拿到真值', good.length > 0, JSON.stringify(frames.slice(0, 2)));
  await popup.close().catch(() => {});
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
