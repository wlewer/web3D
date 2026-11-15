/**
 * 已发布真实场景 → 公开展厅审计（只读）
 *   Q1 页面能打开、有画布、无致命异常
 *   Q2 面板取数（若有）全部 200，没有 403/404
 *   Q3 截图留证
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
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
let frames = [];
p.on('response', async (r) => {
  if (/\/panel-frame|\/manifest/.test(r.url())) {
    try { frames.push({ url: r.url().replace(/^https?:\/\/[^/]+/, '').split('?')[0], status: r.status() }); } catch { /* ignore */ }
  }
});
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const list = (await api('/scenes'))?.data ?? [];
  const pub = [];
  for (const s of list) {
    const d = (await api(`/scenes/${s.id}`))?.data ?? null;
    if (d?.status === 'published') pub.push({ id: s.id, name: s.name, panels: (d.panels ?? []).length });
  }
  console.log('已发布:', pub.map((x) => `${x.name}(${x.panels})`).join(' | '));
  for (const s of pub) {
    frames = [];
    errs.length = 0;
    await p.goto(`${WEB}/showroom?scene=${s.id}`, { waitUntil: 'domcontentloaded' });
    // 等"加载模型数据…"消失（实景 5 实例 + 大底模首屏 >7s，不能只看 canvas 存在）
    // ★ 先等 3s：页面刚打开时浮层还没出现，立刻判"没有加载中"会假通过
    await p.waitForTimeout(3000);
    let loaded = false;
    for (let i = 0; i < 30; i++) {
      const absent = await p.evaluate(() => !/加载模型数据|Loading model data/.test(document.body.innerText || '')).catch(() => false);
      if (absent) {
        await p.waitForTimeout(1200);
        const stillAbsent = await p.evaluate(() => !/加载模型数据|Loading model data/.test(document.body.innerText || '')).catch(() => false);
        if (stillAbsent) { loaded = true; break; }
      }
      await p.waitForTimeout(1500);
    }
    await p.waitForTimeout(1500);
    const st = await p.evaluate(() => ({
      canvases: document.querySelectorAll('canvas').length,
      iframes: document.querySelectorAll('.ov-web__frame').length,
      cards: document.querySelectorAll('.ov-card').length,
      body: (document.body.innerText || '').slice(0, 80),
    }));
    const bad = frames.filter((f) => f.status >= 400);
    const tag = s.name.slice(0, 10);
    A(`Q1「${tag}」公开展厅加载完成（画布=${st.canvases}）`, st.canvases >= 1 && loaded, JSON.stringify({ ...st, loaded }));
    A(`Q2「${tag}」取数/清单无 4xx（请求 ${frames.length} 条）`, bad.length === 0, JSON.stringify(frames.slice(0, 4)));
    A(`Q3「${tag}」无致命异常`, errs.length === 0, errs.slice(0, 2).join(' | '));
    await p.screenshot({ path: `tests/out/spatial/PUB-${tag.replace(/[^\w\u4e00-\u9fa5-]/g, '_')}.png` });
  }
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
