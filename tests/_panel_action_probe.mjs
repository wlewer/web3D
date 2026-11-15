/**
 * 模板交互动作真跑（2026-11-12 夜）：展签配「镜头飞到航点」→ 交互预览里点它，镜头真的飞过去
 *   A1 交互预览模式下点面板命中（不是被墙/底模挡住）
 *   A2 点击后镜头移动到该航点（位置误差 ≤0.8m）
 *   A3 点击后停留在新位姿（不被"默认机位压制"拉回）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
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
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const rr = await api(`/models/${ROOM}`); const d = rr?.data ?? rr;
  const sc = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-交互动作' }) });
  scene = (sc.data || sc).id;
  const WP = [2.0, 1.6, 1.2];
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-交互动作', status: 'draft', instances: [], data: { cards: [] },
      cruise: { enabled: false, intervalMs: 4000, loop: true, mode: 'orbit', waypoints: [{ id: 'wp-1', position: WP, target: [0, 1.4, -1.6], label: '目标位' }] },
      panels: [
        { id: 'pnl-a', title: '点了飞过去', component: 'sign', instanceId: null, anchor: [0, 1.4, -1.6], size: { w: 0.7, h: 0.42 }, rotationY: 0, text: '点我看另一边', interaction: { onClick: 'focusWaypoint', waypointId: 'wp-1' }, binding: { datasourceId: '', fields: [], refreshMs: 0 } },
        { id: 'pnl-u', title: '点了开网页', component: 'sign', instanceId: null, anchor: [-1.0, 1.4, -1.6], size: { w: 0.7, h: 0.42 }, rotationY: 0, text: '打开本机文档', interaction: { onClick: 'openUrl', url: 'http://localhost:8000/docs' }, binding: { datasourceId: '', fields: [], refreshMs: 0 } },
      ],
      room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, defaultCamera: { position: [0, 1.4, 1.6], target: [0, 1.4, -1.6], fov: 60 }, description: '' },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(4000); // 越过默认机位压制窗口
  // ★ 前置门：底模没加载完时后续投影/点击全是 null —— 先分清"环境没就绪"还是"动作链路坏了"
  {
    // ★ loaded 对部分 GLB 底模不可靠（progress=100 但 loaded 恒 false）；以"跨度可读"为就绪判据
    const pre = await p.evaluate(() => ({
      stats: window.__spViewer?.current?.getStats?.() ?? null,
      span: window.__scGizmo?.roomSpan?.() ?? 0,
    }));
    const ready = !!pre.stats && pre.stats.progress >= 100 && ((pre.stats.pointCount ?? 0) > 0 || pre.span > 0);
    if (!ready) {
      console.log('  ⚠ 底模未加载完成（环境/解码问题），本次不判定动作链路', JSON.stringify(pre));
      try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
      await b.close();
      process.exit(2);
    }
  }

  // 面板中心投到屏幕
  const aim = await p.evaluate(() => {
    const g = window.__scGizmo; const cam = g?.cam?.();
    const cv = document.querySelector('.sc-stage__viewport canvas');
    const pn = (g?.doc?.().panels ?? [])[0];
    if (!cam || !cv || !pn) return null;
    const r = cv.getBoundingClientRect();
    const v = g.panelAnchor(pn.id);
    if (!v) return null;
    const vec = new (cam.position.constructor)(v[0], v[1], v[2]);
    vec.project(cam);
    return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
  });
  // A0 交互预览**关闭**时点面板 = 只选中，不得触发动作（配参数时不误触）
  const projOf = (pid) => p.evaluate((id) => {
    const g = window.__scGizmo; const cam = g?.cam?.();
    const cv = document.querySelector('.sc-stage__viewport canvas');
    const pn = (g?.doc?.().panels ?? []).find((x) => x.id === id);
    if (!cam || !cv || !pn) return null;
    const r = cv.getBoundingClientRect();
    const v = g.panelAnchor(id);
    if (!v) return null;
    const vec = new (cam.position.constructor)(v[0], v[1], v[2]);
    vec.project(cam);
    return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
  }, pid);
  const camView = () => p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
  const offAim = await projOf('pnl-u');
  const offCam = await camView();
  let offPop = null;
  if (offAim) {
    [offPop] = await Promise.all([
      p.context().waitForEvent('page', { timeout: 1500 }).catch(() => null),
      p.mouse.click(offAim.x, offAim.y),
    ]);
    await p.waitForTimeout(900);
  }
  const offCam2 = await camView();
  const offDrift = offCam && offCam2 ? Math.hypot(offCam2[0] - offCam[0], offCam2[1] - offCam[1], offCam2[2] - offCam[2]) : null;
  if (offPop) await offPop.close().catch(() => {});
  A('A0 交互预览关闭时点面板不触发动作（只选中）', !offPop && offDrift != null && offDrift < 0.2, JSON.stringify({ offAim, offPop: offPop ? offPop.url() : null, offDrift }));

  // 开交互预览（工具条按钮，title 含"交互预览"）
  const interactBtn = p.locator('.sp-dock .sp-tool[aria-label*="交互预览"]').first();
  let interactOn = false;
  if (await interactBtn.count()) { await interactBtn.click({ force: true }); await p.waitForTimeout(400); interactOn = (await interactBtn.getAttribute('aria-pressed')) === 'true'; }

  const camBefore = await p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
  if (aim) { await p.mouse.click(aim.x, aim.y); await p.waitForTimeout(2600); }
  const camAfter = await p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
  const movedToWp = camAfter ? Math.hypot(camAfter[0] - WP[0], camAfter[1] - WP[1], camAfter[2] - WP[2]) : null;
  A('A1 交互预览已开启且能点到面板', interactOn && !!aim, JSON.stringify({ interactOn, aim }));
  A('A2 点击「飞到航点」动作 → 镜头到位（误差 ≤0.8m）', movedToWp != null && movedToWp <= 0.8, JSON.stringify({ camBefore, camAfter, WP, err: movedToWp }));
  await p.waitForTimeout(3000);
  const camLater = await p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
  const drift = camLater && camAfter ? Math.hypot(camLater[0] - camAfter[0], camLater[1] - camAfter[1], camLater[2] - camAfter[2]) : null;
  A('A3 到位后不被默认机位拉回（3s 内漂移 <0.3m）', drift != null && drift < 0.3, `drift=${drift?.toFixed(2)}`);
  // A4 openUrl：点「打开网页」面板 → 新标签打开该地址
  let popupUrl = null;
  try {
    const aimU = await p.evaluate(() => {
      const g = window.__scGizmo; const cam = g?.cam?.();
      const cv = document.querySelector('.sc-stage__viewport canvas');
      const pn = (g?.doc?.().panels ?? []).find((x) => x.id === 'pnl-u');
      if (!cam || !cv || !pn) return null;
      const r = cv.getBoundingClientRect();
      const v = g.panelAnchor(pn.id);
      if (!v) return null;
      const vec = new (cam.position.constructor)(v[0], v[1], v[2]);
      vec.project(cam);
      return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
    });
    if (aimU) {
      const [pop] = await Promise.all([
        p.context().waitForEvent('page', { timeout: 8000 }).catch(() => null),
        p.mouse.click(aimU.x, aimU.y),
      ]);
      if (pop) { popupUrl = pop.url(); await pop.close().catch(() => {}); }
    }
  } catch (e) { console.log('openUrl EX', e?.message?.slice(0, 80)); }
  A('A4 「打开网页」动作真的打开新标签（localhost:8000/docs）', !!popupUrl && /localhost:8000\/docs/.test(popupUrl), String(popupUrl));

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
