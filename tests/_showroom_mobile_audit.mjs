/**
 * 手机端（Chrome 设备模式口径）展厅审计：
 *   按项目口径用 Playwright devices['iPhone 13'] 模拟真机视口。
 *   M1 打开已发布场景：画布存在、加载完成
 *   M2 无横向溢出（页面宽度不超视口）
 *   M3 侧栏/抽屉在窄屏自动收起（≤992px）
 *   M4 无脚本异常
 */
import { chromium, devices } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome' });
const WANT = process.env.SCENE || ''; // 可选：指定场景名（子串）
const ctx = await b.newContext({ ...devices['iPhone 13'] });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1200);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1200); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(2000); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const list = (await api('/scenes'))?.data ?? [];
  let target = null;
  for (const s of list) {
    if (WANT && !s.name.includes(WANT)) continue;
    const d = (await api(`/scenes/${s.id}`))?.data ?? null;
    if (d?.status === 'published' && (d.panels ?? []).length > 0) { target = { id: s.id, name: s.name }; break; }
  }
  if (!target) throw new Error('没有已发布场景');
  console.log('目标:', target.name);

  await p.goto(`${WEB}/showroom?scene=${target.id}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(3500);
  let loaded = false;
  for (let i = 0; i < 30; i++) {
    const absent = await p.evaluate(() => !/加载模型数据|Loading model data/.test(document.body.innerText || '')).catch(() => false);
    if (absent) { await p.waitForTimeout(1200); if (await p.evaluate(() => !/加载模型数据/.test(document.body.innerText || '')).catch(() => false)) { loaded = true; break; } }
    await p.waitForTimeout(1500);
  }
  await p.waitForTimeout(1200);
  const st = await p.evaluate(() => {
    const cv = document.querySelector('.sr-stage canvas');
    const r = cv?.getBoundingClientRect();
    return {
      canvases: document.querySelectorAll('canvas').length,
      vw: window.innerWidth,
      docW: document.documentElement.scrollWidth,
      bodyW: document.body.scrollWidth,
      stageW: r ? Math.round(r.width) : null,
      leftCollapsed: !!document.querySelector('.sr-left.is-collapsed'),
      rightCollapsed: !!document.querySelector('.sr-right.is-collapsed'),
      cards: document.querySelectorAll('.sr-card').length,
    };
  });
  A('M1 手机视口打开已发布场景且加载完成', st.canvases >= 1 && loaded, JSON.stringify({ ...st, loaded }));
  A('M2 无横向溢出（文档宽 ≤ 视口 + 1）', st.docW <= st.vw + 1 && st.bodyW <= st.vw + 1, JSON.stringify({ vw: st.vw, docW: st.docW, bodyW: st.bodyW }));
  A('M3 画布占满视口（≥80% 宽）', st.stageW != null && st.stageW >= st.vw * 0.8, JSON.stringify({ stageW: st.stageW, vw: st.vw }));
  A('M4 窄屏默认收起左右栏（抽屉式）', st.leftCollapsed && st.rightCollapsed, JSON.stringify({ left: st.leftCollapsed, right: st.rightCollapsed }));
  // 打开左栏抽屉 → 点商品 → 右栏自动展开
  let drawerOk = false, autoRight = false;
  try {
    await p.locator('.sr-collapse--left').click({ force: true });
    await p.waitForTimeout(500);
    drawerOk = await p.evaluate(() => {
      const el = document.querySelector('.sr-left');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 100 && r.left > -20 && document.querySelectorAll('.sr-card').length > 0;
    });
    const card = p.locator('.sr-card').first();
    if (await card.count()) { await card.click({ force: true }); await p.waitForTimeout(900); }
    autoRight = await p.evaluate(() => !document.querySelector('.sr-right')?.classList.contains('is-collapsed'));
  } catch (e) { console.log('drawer EX', e?.message?.slice(0, 80)); }
  A('M5 左栏可展开、点商品后右栏自动展开', drawerOk && autoRight, JSON.stringify({ drawerOk, autoRight }));
  A('M6 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | '));
  await p.screenshot({ path: 'tests/out/spatial/MOBILE-showroom.png', fullPage: false });
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
