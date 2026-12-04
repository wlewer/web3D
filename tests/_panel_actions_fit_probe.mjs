/**
 * 展签卡操作条贴合 + 呈现方式双份渲染 复现/验收探针
 *
 * 判据（数值，不靠目测）：
 *   A1 选中展签卡后，操作条底边与面板网格顶边的屏幕投影 **间隙 gap** 被量化；
 *      若 y_true(stage-local) < 44 则说明命中 Math.max(44,y) 钳制（悬空根因）。
 *   A2 呈现方式=surface 时：3D 网格在、DOM 浮层节点不在（单轨）。
 *   A3 呈现方式=overlay 时：DOM 浮层节点在、3D 网格**应**移除（双份渲染缺陷判据）。
 *       （修复前网格仍在 = FAIL 复现；修复后网格移除 = PASS）
 *
 * 数据卫生：克隆真实场景到临时场景，全程只写临时场景，结束软删。
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const SCENE_NAME_HINT = process.argv[2] || '大佛寺';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const page = await (await browser.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
let tmpScene = null;

try {
  // ── 登录 ──
  await page.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  let q = page.locator('text=快速登录').first();
  if (!(await q.count())) { await page.evaluate(() => localStorage.clear()); await page.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1000); q = page.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await page.waitForTimeout(1800); }
  token = await page.evaluate(() => localStorage.getItem('access_token') || '');
  for (let r = 0; r < 4 && !token; r++) {
    await page.waitForTimeout(1200);
    token = await page.evaluate(() => localStorage.getItem('access_token') || '');
    if (!token) {
      await page.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1000);
      const qq = page.locator('text=快速登录').first();
      if (await qq.count()) { await qq.click(); await page.waitForTimeout(1600); }
      token = await page.evaluate(() => localStorage.getItem('access_token') || '');
    }
  }
  if (!token) throw new Error('登录拿不到 token');

  // ── 找目标场景（按名字 hint）──
  let list = await api('/scenes');
  let rows = (list?.data ?? []).filter((s) => !s.deletedAt);
  if (!rows.length) { console.log('场景列表空，raw=', JSON.stringify(list).slice(0, 200)); throw new Error('无场景可克隆'); }
  const target = rows.find((s) => (s.name || '').includes(SCENE_NAME_HINT)) ?? rows[0];
  if (!target) throw new Error('无场景可克隆');
  console.log(`目标场景: ${target.name} (${target.id})`);

  // ── 克隆到临时场景 ──
  const detail = await api(`/scenes/${target.id}`);
  const src = detail?.data ?? detail;
  const created = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: `探针-操作条贴合-${Date.now()}` }) });
  tmpScene = (created?.data ?? created)?.id;
  if (!tmpScene) throw new Error('创建临时场景失败');
  await api(`/scenes/${tmpScene}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '探针-操作条贴合', status: 'draft',
      room: src.room, instances: src.instances ?? [], cruise: src.cruise ?? null,
      panels: (src.panels ?? []).map((p) => (p.component === 'sign' ? { ...p, size: { w: 5.64, h: 3.49 } } : p)),
      coverUrl: src.coverUrl ?? null, data: src.data ?? null,
      panelCullM: src.panelCullM ?? null,
    }),
  });
  console.log(`临时场景: ${tmpScene}`);

  // ── 打开编辑器 ──
  await page.goto(`${WEB}/spatial-editor?scene=${tmpScene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 80; i++) {
    const ok = await page.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break; await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(2000);
  const fitOk = await page.evaluate(() => window.__scGizmo?.fitModel?.() ?? false);
  console.log(`fitModel: ${fitOk}`);
  await page.waitForTimeout(1500);

  // ── 打开「标注」飞层，再找展签面板行并选中 ──
  await page.locator('.sp-rail__btn', { hasText: '标注' }).first().click().catch(() => {});
  await page.waitForTimeout(800);
  const signRows = page.locator('#sp-sec-refs .sp-row');
  const cnt = await signRows.count();
  console.log(`左栏引用行数: ${cnt}`);
  // dump 场景展签面板（从克隆源数据）
  const srcSigns = (src.panels ?? []).filter((p) => p.component === 'sign');
  console.log('展签面板列表:', JSON.stringify(srcSigns.map((p) => ({ id: p.id, title: p.title, size: p.size, anchor: p.anchor, inst: p.instanceId, renderMode: p.renderMode }))));

  // ── A1 逐行量化：对每个可投影到画面内的面板，量操作条底边 vs 面板顶边投影的间隙 ──
  const measureFit = (id) => page.evaluate((id) => {
    const gizmo = window.__scGizmo;
    const viewer = window.__spViewer?.current;
    const cam = viewer?.getCamera?.();
    const mesh = gizmo?.getPanelObject?.(id);
    const stage = document.querySelector('.sc-stage__viewport');
    const bar = document.querySelector('.sc-panelactions');
    if (!cam || !mesh || !stage) return { err: `缺 handle cam=${!!cam} mesh=${!!mesh} stage=${!!stage}` };
    cam.updateMatrixWorld?.();
    const h = mesh.geometry?.parameters?.height ?? 0;
    const v = cam.position.clone().set(mesh.position.x, mesh.position.y + h / 2, mesh.position.z);
    v.project(cam);
    const r = stage.getBoundingClientRect();
    const stageLocalY = (-v.y * 0.5 + 0.5) * r.height;
    const stageLocalX = (v.x * 0.5 + 0.5) * r.width;
    const projViewY = r.top + stageLocalY;
    let barBottomView = null, barTopView = null, barVisible = false;
    if (bar) { barVisible = true; const br = bar.getBoundingClientRect(); barBottomView = br.bottom; barTopView = br.top; }
    const inFront = v.z <= 1 && v.z >= -1;
    const onScreen = inFront && v.x >= -1.2 && v.x <= 1.2 && v.y >= -1.2 && v.y <= 1.2;
    return { meshH: h, anchor: [mesh.position.x, mesh.position.y, mesh.position.z], ndc: [v.x, v.y, v.z], stageLocalY, stageLocalX, projViewY, barBottomView, barTopView, barVisible, inFront, onScreen, clamped: stageLocalY < 44, stageTop: r.top, stageHeight: r.height };
  }, id);

  let panelId = null;
  let firstInView = null;
  for (let i = 0; i < cnt; i++) {
    await signRows.nth(i).click().catch(() => {});
    await page.waitForTimeout(2500);   // 等「选中+聚焦」的镜头飞行停稳，否则量的是飞行中瞬时值
    const pid = await page.evaluate(() => window.__scGizmo?.selectedPanelId ?? null);
    if (!pid) continue;
    const m = await measureFit(pid);
    console.log(`  row#${i} pid=${pid} meshH=${m.meshH?.toFixed?.(2) ?? m.meshH} inFront=${m.inFront} onScreen=${m.onScreen} barVisible=${m.barVisible}`, m.barBottomView != null ? `barBottom=${m.barBottomView.toFixed(1)} projY=${m.projViewY?.toFixed(1)} gap=${(m.barBottomView - m.projViewY).toFixed(1)} clamped=${m.clamped}` : `err=${m.err ?? ''}`);
    if (m.onScreen && m.barVisible && firstInView == null) {
      firstInView = { pid, m, i };
    }
  }

  if (firstInView) {
    const { pid, m, i } = firstInView;
    const gap = m.barBottomView - m.projViewY;
    console.log(`  选中在画面内面板 row#${i} pid=${pid} gap=${gap.toFixed(1)}px clamped=${m.clamped}`);
    A('A1 操作条贴合（间隙 ≤ 6px）', gap <= 6, `gap=${gap.toFixed(1)}px clamped=${m.clamped}`);
    panelId = pid;
    await signRows.nth(i).click().catch(() => {});
    await page.waitForTimeout(700);
  } else {
    A('A1 操作条贴合', false, '没有在画面内的面板可量');
    panelId = await page.evaluate(() => window.__scGizmo?.selectedPanelId ?? null);
  }
  console.log(`选定面板 id=${panelId}`);

  // ── A2/A3 呈现方式单轨/双轨 ──
  const readRenderState = () => page.evaluate((id) => ({
    mesh: !!window.__scGizmo?.getPanelObject?.(id),
    overlayNode: !!document.querySelector(`[data-ov-id="${id}"]`),
  }), panelId);

  const before = await readRenderState();
  console.log(`A2 surface 态: mesh=${before.mesh} overlay=${before.overlayNode}`);
  A('A2 surface=单轨（mesh 在、overlay 不在）', before.mesh === true && before.overlayNode === false, JSON.stringify(before));

  // 切到 呈现 页签 → 呈现方式=屏幕浮层
  await page.locator('.sp-rpane-tab', { hasText: '呈现' }).first().click().catch(() => {});
  await page.waitForTimeout(600);
  const modeSel = page.locator('select.sp-input', { has: page.locator('option[value="overlay"]') }).first();
  await modeSel.selectOption('overlay').catch(() => {});
  await page.waitForTimeout(1500);

  const after = await readRenderState();
  console.log(`A3 overlay 态: mesh=${after.mesh} overlay=${after.overlayNode}`);
  A('A3 overlay=单轨（overlay 在、mesh 已移除）', after.overlayNode === true && after.mesh === false, JSON.stringify(after));

  // 切回 surface 确认可逆
  await modeSel.selectOption('surface').catch(() => {});
  await page.waitForTimeout(1500);
  const back = await readRenderState();
  A('A4 surface 可逆（mesh 恢复、overlay 移除）', back.mesh === true && back.overlayNode === false, JSON.stringify(back));

  if (errs.length) console.log('PAGE ERRORS:', errs.slice(0, 5).join(' | '));

  // ── A5 大面板贴合：展签已放大到 5.64×3.49，选中后顶边常会投到视口上方（逼出翻转场景）──
  // 用工具栏自己的「镜头对准」飞到面板正面（贴近），再量间隙与翻转
  const focusBtn = page.locator('.sc-panelactions button[data-act="focus"]').first();
  await focusBtn.click().catch(() => {});
  await page.waitForTimeout(1800);
  const cid = await page.evaluate(() => window.__scGizmo?.selectedPanelId ?? null);
  const cm = await measureFit(cid);
  const flipState = await page.evaluate(() => document.querySelector('.sc-panelactions')?.getAttribute('data-flip') ?? '0');
  // 贴合判据：未翻转时底边贴顶边（barBottom≈projY）；翻转时顶边贴顶边（barTop≈projY）
  const hugGap = flipState === '1' ? Math.abs(cm.barTopView - cm.projViewY) : Math.abs(cm.barBottomView - cm.projViewY);
  console.log('A5 大面板贴合:', JSON.stringify({ meshH: cm.meshH, stageLocalY: cm.stageLocalY?.toFixed(1), flip: flipState, barTop: cm.barTopView?.toFixed(1), barBottom: cm.barBottomView?.toFixed(1), projY: cm.projViewY?.toFixed(1), hugGap: hugGap?.toFixed(1) }));
  if (cm.onScreen && cm.barBottomView != null) {
    A('A5 大面板操作条贴合（hugGap ≤ 8px）', hugGap <= 8, `hugGap=${hugGap.toFixed(1)}px flip=${flipState}`);
  } else {
    A('A5 大面板操作条贴合', false, `无法量化 inFront=${cm.inFront} onScreen=${cm.onScreen}`);
  }

  // ── A6 强制翻转：镜头贴近到面板中心高度，逼顶边投到 stage 上方 → data-flip 应为 '1' ──
  await page.evaluate(() => {
    const gizmo = window.__scGizmo, viewer = window.__spViewer.current;
    const pid = gizmo.selectedPanelId, mesh = gizmo.getPanelObject(pid);
    const a = mesh.position;
    viewer.loadCameraConfig({ position: [a.x + 1.8, a.y, a.z + 1.8], target: [a.x, a.y, a.z], zoom: 1 });
    viewer.requestRender();
  });
  await page.waitForTimeout(2500);
  const f6 = await page.evaluate(() => {
    const bar = document.querySelector('.sc-panelactions');
    const gizmo = window.__scGizmo, viewer = window.__spViewer.current;
    const pid = gizmo.selectedPanelId, mesh = gizmo.getPanelObject(pid), cam = viewer.getCamera();
    if (!mesh || !cam || !bar) return null;
    const h = mesh.geometry.parameters.height || 3;
    cam.updateMatrixWorld();
    const v = cam.position.clone().set(mesh.position.x, mesh.position.y + h / 2, mesh.position.z);
    v.project(cam);
    const stage = document.querySelector('.sc-stage__viewport');
    const r = stage.getBoundingClientRect();
    const projY = r.top + (-v.y * 0.5 + 0.5) * r.height;
    const flip = bar.getAttribute('data-flip') ?? '0';
    const br = bar.getBoundingClientRect();
    const hugGap = flip === '1' ? Math.abs(br.top - projY) : Math.abs(br.bottom - projY);
    return { flip, stageLocalY: (-v.y * 0.5 + 0.5) * r.height, hugGap, inFront: v.z <= 1 && v.z >= -1 };
  });
  console.log('A6 强制贴近后:', JSON.stringify(f6));
  A('A6 顶边出画时操作条贴合（hugGap ≤ 8px，翻转与否均可）', f6 && f6.inFront && f6.hugGap <= 8, JSON.stringify(f6));
} catch (e) {
  console.error('探针异常:', e);
  fail++;
} finally {
  if (tmpScene) { try { await api(`/scenes/${tmpScene}`, { method: 'DELETE' }); console.log('已软删临时场景'); } catch (e2) { console.error('软删失败', e2); } }
  await browser.close();
}
console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
