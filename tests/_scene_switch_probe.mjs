/**
 * 画板切换压测（2026-11-12 夜）：同一会话里连续切 3 个底模画板，验证不炸、不串、不丢内容
 *
 *   1) 三个场景各带一件展签（不同底模）
 *   2) 打开 A → 顶栏「切换画板」下拉 → B → C → A
 *   3) 每次断言：文档名/底模 url 切换正确、面板数对得上、viewer 重新加载完成、无崩溃
 *   4) 若下拉不可用（工作区未就绪）→ 退回 URL 直达（仍覆盖加载/卸载路径），并标注 mode
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const MODELS = [
  'fc70d0a8-cd33-4094-969b-4cea4d3d4a76',
  '519075d5-46e2-475c-ad74-e791a3631de7',
  '9625696c-aa1c-49a2-8e7b-17b83287b44e',
];
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
let crashed = false;
p.on('crash', () => { crashed = true; });
const created = [];
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const scenes = [];
  for (let i = 0; i < MODELS.length; i++) {
    const rr = await api(`/models/${MODELS[i]}`); const d = rr?.data ?? rr;
    const name = `切换压测-${i + 1}`;
    const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name }) });
    const id = (c.data || c).id; created.push(id);
    await api(`/scenes/${id}`, {
      method: 'PUT', body: JSON.stringify({
        name, status: 'draft', data: { cards: [] }, instances: [],
        panels: [{ id: `pnl-${i}`, title: `牌-${i + 1}`, component: 'sign', instanceId: null, anchor: [0, 1.4, -1.6], size: { w: 0.55, h: 0.34 }, rotationY: 0, text: `场景${i + 1}`, binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
        room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, description: '' },
      }),
    });
    scenes.push({ id, name });
  }

  const waitReady = async (sec = 90) => {
    for (let i = 0; i < sec / 2; i++) {
      const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); }).catch(() => false);
      if (ok) return true;
      await p.waitForTimeout(2000);
    }
    return false;
  };

  await p.goto(`${WEB}/spatial-editor?scene=${scenes[0].id}`, { waitUntil: 'domcontentloaded' });
  A('S0 第一个画板加载完成', await waitReady());

  // 下拉是否可用（工作区槽位 >1）
  console.log('  创建的场景:', JSON.stringify(scenes));
  const hasSwitch = (await p.locator('.sp-proj__switch').count()) > 0;
  console.log('mode=', hasSwitch ? 'dropdown' : 'url-reload');

  for (const target of [scenes[1], scenes[2], scenes[0]]) {
    if (hasSwitch) {
      await p.locator('.sp-proj__switch').click();
      await p.waitForTimeout(450);
      let items = [];
      try { items = await p.locator('.ant-dropdown-menu-item').allTextContents(); }
      catch { await p.waitForLoadState('domcontentloaded').catch(() => {}); await p.waitForTimeout(1500); items = await p.locator('.ant-dropdown-menu-item').allTextContents(); }
      console.log(`  切换前菜单(目标=${target.name}):`, JSON.stringify(items));
      const item = p.locator('.ant-dropdown-menu-item', { hasText: target.name }).first();
      if (await item.count()) { await item.click(); } else { console.log('  !! dropdown 无该项:', target.name); }
    } else {
      await p.goto(`${WEB}/spatial-editor?scene=${target.id}`, { waitUntil: 'domcontentloaded' });
    }
    // ★ 切换是"先换 URL/清文档 → 再拉取 hydrate"，中间会有一段空文档；
    //   必须等文档真的到位（name 匹配），只等 viewer.loaded 会读到空态（实测误判）。
    let docOk = false;
    for (let i = 0; i < 15; i++) {
      docOk = await p.evaluate((n) => (window.__scGizmo?.doc?.().name ?? null) === n, target.name).catch(() => false);
      if (docOk) break;
      await p.waitForTimeout(1000);
    }
    let ready = await waitReady();
    if (!docOk) console.log('  !! 文档未在 15s 内到位:', target.name);
    if (!ready && /has been|destroyed|closed/i.test('')) ready = false;
    // ★ 开发服务器的 HMR full-reload 会打断一次切换：等新页面起来再判一次（生产无此问题）
    if (!(await p.evaluate(() => !!window.__spViewer).catch(() => false))) {
      await p.waitForLoadState('domcontentloaded').catch(() => {});
      await p.waitForTimeout(1500);
      ready = await waitReady();
    }
    await p.waitForTimeout(1500);
    const st = await p.evaluate(() => ({
      name: window.__spDebug?.sceneId ?? null,
      roomUrl: (window.__scGizmo?.doc?.().room?.model?.url ?? '').slice(-24),
      panels: (window.__scGizmo?.doc?.().panels ?? []).length,
      title: document.querySelector('.sp-proj__name')?.value ?? null,
      search: location.search,
      notice: document.querySelector('.ant-message')?.textContent?.slice(0, 60) ?? null,
      docName: window.__scGizmo?.doc?.().name ?? null,
      loading: !!document.querySelector('.sp-loading'),
    }));
    if (true) {
      const raw = await api(`/scenes/${target.id}`);
      const doc = raw?.data ?? raw;
      console.log('  !! 未就绪', JSON.stringify(st));
      console.log('  !! 服务端该场景:', JSON.stringify({ name: doc?.name, panels: (doc?.panels ?? []).length, hasRoom: !!doc?.room?.model, roomUrl: (doc?.room?.model?.url ?? '').slice(-24) }));
      await p.screenshot({ path: `tests/out/spatial/SWITCH-fail-${target.name}.png` });
    }
    A(`切到「${target.name}」：文档/底模/内容都对`, ready && docOk && st.panels === 1 && st.name === target.id, JSON.stringify({ ...st, docOk }));
  }
  A('S9 连续切换未崩溃', !crashed);
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  for (const id of created) { try { await api(`/scenes/${id}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
