/**
 * 真实存量场景兼容审计（2026-11-12 夜）
 *   ★ 只读：先 GET 原场景 → 复制成「探针-兼容-*」→ 只对副本操作 → 结束删除副本；
 *     原场景一个字节都不写（避免自动迁移/自愈逻辑改动用户数据）。
 *
 *   R1 副本能打开、底模加载完成
 *   R2 面板/卡片数量与原场景一致
 *   R3 非网页面板贴片有真实像素（抽样 ≤6 块）
 *   R4 浮层卡片上屏
 *   R5 2D 可进可退
 *   R6 无脚本异常
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const MAX = Number(process.env.MAX || 5);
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
const created = [];
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const list = (await api('/scenes'))?.data ?? [];
  console.log('存量场景:', list.map((s) => s.name).join(' | '));
  const picked = [];
  for (const s of list) {
    if (picked.length >= MAX) break;
    if (/^探针-|^多底模-|点数提示|内容密度|发布闭环|切换压测/.test(s.name)) continue; // 跳过探针产物
    const raw = await api(`/scenes/${s.id}`);
    const doc = raw?.data ?? raw;
    if (!doc?.room?.model?.url) continue;
    picked.push({ id: s.id, name: s.name, doc });
  }
  console.log('选中审计:', picked.map((x) => x.name).join(' | '));

  for (const src of picked) {
    const doc = src.doc;
    const panelsN = (doc.panels ?? []).length;
    const cardsN = (doc.data?.cards ?? []).length;
    const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: `探针-兼容-${src.name}`.slice(0, 40) }) });
    const cid = (c.data || c).id;
    created.push(cid);
    const put = await api(`/scenes/${cid}`, {
      method: 'PUT', body: JSON.stringify({
        name: `探针-兼容-${src.name}`.slice(0, 40), status: 'draft',
        room: doc.room, instances: doc.instances ?? [], panels: doc.panels ?? [], cruise: doc.cruise ?? null,
        data: doc.data ?? {}, coverUrl: null, panelCullM: doc.panelCullM ?? null,
      }),
    });
    if (put?.code && put.code !== 200) console.log(`  [${src.name}] 写入副本失败`, JSON.stringify(put).slice(0, 120));
    await p.goto(`${WEB}/spatial-editor?scene=${cid}`, { waitUntil: 'domcontentloaded' });
    let ready = false;
    for (let i = 0; i < 50; i++) {
      ready = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); }).catch(() => false);
      if (ready) break; await p.waitForTimeout(1500);
    }
    await p.waitForTimeout(2500);
    const st = await p.evaluate(() => ({
      panels: (window.__scGizmo?.doc?.().panels ?? []).length,
      cards: (window.__scGizmo?.doc?.().data?.cards ?? []).length,
      domCards: document.querySelectorAll('.ov-card').length,
      web: document.querySelectorAll('.ov-web__frame').length,
      painted: (window.__scGizmo?.doc?.().panels ?? []).filter((pn) => {
        if (pn.component === 'web') return false;
        const o = window.__scGizmo?.getPanelObject?.(pn.id);
        const cv = o?.material?.map?.image;
        if (!cv?.getContext) return false;
        const g = cv.getContext('2d');
        const d2 = g.getImageData(Math.round(cv.width / 2), Math.round(cv.height / 2), 1, 1).data;
        return d2[3] > 10;
      }).length,
      nonWeb: (window.__scGizmo?.doc?.().panels ?? []).filter((pn) => pn.component !== 'web').length,
    }));
    const tag = src.name.slice(0, 12);
    A(`R1「${tag}」副本打开且底模加载`, ready);
    A(`R2「${tag}」面板/卡片数一致（${panelsN}/${cardsN}）`, st.panels === panelsN && st.cards === cardsN, JSON.stringify({ st, panelsN, cardsN }));
    A(`R3「${tag}」非网页面板贴片有像素（${st.painted}/${st.nonWeb}）`, st.nonWeb === 0 || st.painted >= Math.min(2, st.nonWeb), JSON.stringify({ painted: st.painted, nonWeb: st.nonWeb }));
    A(`R4「${tag}」浮层卡上屏`, cardsN === 0 || st.domCards > 0, `domCards=${st.domCards}`);
    await p.screenshot({ path: `tests/out/spatial/REAL-${tag.replace(/[^\w\u4e00-\u9fa5-]/g, '_')}.png` });
    // 2D
    let twoD = false, back3d = false;
    const d2btn = p.locator('.sp-switch button', { hasText: '2D' }).first();
    if (await d2btn.count()) {
      await d2btn.click({ force: true }); await p.waitForTimeout(1200);
      twoD = await p.evaluate(() => window.__spViewer?.current?.getProjection?.() === 'ortho');
      await p.locator('.sp-switch button', { hasText: '3D' }).first().click({ force: true });
      await p.waitForTimeout(1000);
      back3d = await p.evaluate(() => window.__spViewer?.current?.getProjection?.() === 'persp');
    }
    A(`R5「${tag}」2D 进得去回得来`, twoD && back3d, `in=${twoD} out=${back3d}`);
  }
  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('R6 全程无脚本异常/崩溃', real.length === 0 && !crashed, real.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  for (const id of created) { try { await api(`/scenes/${id}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
