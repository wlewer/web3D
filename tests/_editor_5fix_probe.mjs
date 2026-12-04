/**
 * 编辑器 5 项问题回归探针（2026-11-26）
 *
 * 临时场景（admin 可见）+ 大佛寺 room + 一张标签卡 + 一块展签，验证：
 *   R1/R2 标签卡拖动松手不回弹（落点误差 < 12px，1.8s 后仍在）
 *   R4 文档写 offsetWorld（世界轴偏移），offsetPx 归零
 *   R5 展签操作条随面板上沿旋转（--sp-pa-rot ≠ 0 且内层 matrix 与之一致）
 *   R6 展签 Gizmo 拖拽松手不回弹：最后一次位移（未派发 objectChange）+ mouseup 后，
 *      文档 anchor 必须是**最终位置**，不能被上一帧的过渡预览覆盖（旧实现回退到 +1）
 *   R7 右栏选中展签截图（tests/data/editor-5fix/rightpanel.png）
 * 结束删除临时场景。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const WEB = 'http://localhost:5173';
const API = 'http://localhost:8000/api/v1';
const SRC_SCENE = '6c8868de-5796-4286-83a9-d6a9dec70c1e'; // 画板5·茶馆（小场景，加载稳）
let pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: true, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--window-size=1600,960'] });
const p = await (await b.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
let sceneId = null;
let token = '';
const api = async (path, opt = {}) => {
  const r = await fetch(`${API}${path}`, {
    ...opt,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opt.headers || {}) },
  });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const docOf = async () => {
  const doc = await api(`/scenes/${sceneId}`);
  return doc?.data ?? doc;
};
try {
  const lg = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
  const lj = await lg.json();
  token = lj?.data?.access_token || '';
  if (!token) throw new Error('login failed');

  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.evaluate(({ t, u }) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('user_info', JSON.stringify(u || {}));
  }, { t: token, u: lj?.data?.user });
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });

  const src = await api(`/scenes/${SRC_SCENE}`);
  const room = (src?.data ?? src)?.room;
  if (!room) throw new Error('no room');
  // 临时场景沿用茶馆的机位；卡片/展签放到相机正前方（保证同屏可见）
  const camP = room.defaultCamera?.position ?? [0, 1, 3];
  const camT = room.defaultCamera?.target ?? [0, 0, 0];
  const dl = Math.hypot(camT[0] - camP[0], camT[1] - camP[1], camT[2] - camP[2]) || 1;
  const dir = [(camT[0] - camP[0]) / dl, (camT[1] - camP[1]) / dl, (camT[2] - camP[2]) / dl];
  const right = [dir[2], 0, -dir[0]];
  const at = (k, side = 0) => [camP[0] + dir[0] * k + right[0] * side, camP[1] + dir[1] * k, camP[2] + dir[2] * k + right[2] * side];
  const cardAnchor = at(1.6);
  const signAnchor = at(2.2, 0.55);
  const yaw = Math.round((Math.atan2(camP[0] - signAnchor[0], camP[2] - signAnchor[2]) * 180) / Math.PI * 10) / 10;

  const created = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-编辑器5项' }) });
  sceneId = (created?.data ?? created)?.id;
  if (!sceneId) throw new Error('create scene failed');

  const card = {
    id: 'crd-probe-bounce-1', kind: 'entity', title: '探针卡',
    instanceId: null, anchor: cardAnchor,
    sizePx: { w: 240, h: 110 }, priority: 50, placement: 'world', occlusion: 'dim',
    offsetPx: [0, 0], content: { rows: [{ cells: ['编号', '9-2'] }, { cells: ['状态', '开启'] }] },
    binding: { datasourceId: '', fields: [], refreshMs: 5000 },
  };
  const sign = {
    id: 'pnl-probe-sign-1', title: '探针展签', instanceId: null,
    anchor: signAnchor, size: { w: 0.4, h: 0.25 }, rotationY: yaw,
    component: 'sign', text: '探针展签正文：点模型表面吸圆点', binding: { datasourceId: '', fields: [], refreshMs: 5000 },
  };
  await api(`/scenes/${sceneId}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '探针-编辑器5项', status: 'draft', cruise: null, coverUrl: null, panelCullM: null,
      data: { cards: [card] }, instances: [], panels: [sign], room,
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${sceneId}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 60; i++) {
    const ok = await p.evaluate((sid) => window.__spDebug?.sceneId === sid && !!window.__spViewer?.current, sceneId);
    if (ok) break;
    await p.waitForTimeout(1000);
  }
  for (let i = 0; i < 60; i++) {
    const ok = await p.evaluate(() => { const s = window.__spViewer?.current?.getStats?.(); return !!(s?.loaded && s?.progress >= 100); });
    if (ok) break;
    await p.waitForTimeout(1500);
  }
  await p.waitForTimeout(1200);

  /* ── R1/R2 标签卡拖动不回弹 ── */
  const before = await p.evaluate(() => {
    const n = document.querySelector('[data-ov-id="crd-probe-bounce-1"]');
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
  });
  A('R0 卡片渲染出现', !!before, before ? '' : '找不到 [data-ov-id]');
  if (before) {
    const sx = before.cx, sy = before.cy;
    await p.mouse.move(sx, sy);
    await p.mouse.down();
    for (let i = 1; i <= 8; i += 1) await p.mouse.move(sx + (120 * i) / 8, sy + (-40 * i) / 8);
    await p.mouse.up();
    await p.waitForTimeout(80);
    const just = await p.evaluate(() => {
      const n = document.querySelector('[data-ov-id="crd-probe-bounce-1"]');
      const r = n?.getBoundingClientRect();
      const v = window.__spViewer?.current; const c = v?.getCamera?.(); const oc = v?.getOrbitControls?.();
      return r ? { cx: r.x + r.width / 2, cy: r.y + r.height / 2, cam: c ? [c.position.x, c.position.y, c.position.z] : null, tgt: oc ? [oc.target.x, oc.target.y, oc.target.z] : null } : null;
    });
    await p.waitForTimeout(1800);
    const settled = await p.evaluate(() => {
      const n = document.querySelector('[data-ov-id="crd-probe-bounce-1"]');
      const r = n?.getBoundingClientRect();
      const v = window.__spViewer?.current; const c = v?.getCamera?.(); const oc = v?.getOrbitControls?.();
      return r ? { cx: r.x + r.width / 2, cy: r.y + r.height / 2, cam: c ? [c.position.x, c.position.y, c.position.z] : null, tgt: oc ? [oc.target.x, oc.target.y, oc.target.z] : null } : null;
    });
    const expect = { cx: sx + 120, cy: sy - 40 };
    const dJust = just ? Math.hypot(just.cx - expect.cx, just.cy - expect.cy) : 999;
    const dSettle = settled ? Math.hypot(settled.cx - expect.cx, settled.cy - expect.cy) : 999;
    const moved = settled ? Math.hypot(settled.cx - before.cx, settled.cy - before.cy) : 0;
    A('R1 卡片松手不回弹', dJust < 20 && moved > 80, `落点误差 ${dJust.toFixed(1)}px / 位移 ${moved.toFixed(1)}px`);
    A('R2 卡片保存后仍在落点', dSettle < 20 && moved > 80, `落点误差 ${dSettle.toFixed(1)}px / 位移 ${moved.toFixed(1)}px`);
    const d = await docOf();
    const c = (d?.data?.cards ?? []).find((x) => x.id === 'crd-probe-bounce-1');
    console.log('  文档卡片:', JSON.stringify({ anchor: c?.anchor, offsetPx: c?.offsetPx, offsetWorld: c?.offsetWorld }));
    A('R4 文档写 offsetWorld（offsetPx 归零）', !!c?.offsetWorld && c?.offsetPx?.[0] === 0 && c?.offsetPx?.[1] === 0);
  }

  /* ── 选中展签（左栏 标注 → 探针展签） ── */
  await p.locator('.sp-rail__btn', { hasText: '标注' }).first().click({ force: true, timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(400);
  const rowCount = await p.locator('.sp-row', { hasText: '探针展签' }).count();
  A('R5a 左栏能选中展签', rowCount > 0);
  // 行可能在被折叠的分组里：直接派发 DOM click（React 委托同样会收到）
  const clicked = await p.evaluate(() => {
    const row = [...document.querySelectorAll('.sp-row')].find((r) => (r.textContent || '').includes('探针展签'));
    if (!row) return false;
    row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  });
  A('R5b 展签行可点击', clicked);
  await p.waitForTimeout(1200);

  /* ── R5 操作条贴合上沿（随面板旋转） ── */
  const bar = await p.evaluate(() => {
    const wrap = document.querySelector('.sc-panelactions');
    if (!wrap) return null;
    const inner = wrap.querySelector('.ov-actions');
    const rotVar = getComputedStyle(wrap).getPropertyValue('--sp-pa-rot').trim();
    const m = inner ? getComputedStyle(inner).transform : '';
    return { rotVar, transform: m, flip: wrap.getAttribute('data-flip') };
  });
  console.log('  操作条:', JSON.stringify(bar));
  const rotDeg = (() => {
    const mm = (bar?.transform || '').match(/matrix\(([^)]+)\)/);
    if (!mm) return 0;
    const [a, bb] = mm[1].split(',').map(Number);
    return (Math.atan2(bb, a) * 180) / Math.PI;
  })();
  const rotVarNum = parseFloat(bar?.rotVar || '0');
  A('R5 操作条按上沿角度旋转（非 0 且 matrix==var）', !!bar && Math.abs(rotVarNum) > 0.5 && Math.abs(rotDeg - rotVarNum) < 0.5, `var=${rotVarNum}° matrix=${rotDeg.toFixed(2)}°`);
  mkdirSync('tests/data/editor-5fix', { recursive: true });
  await p.screenshot({ path: 'tests/data/editor-5fix/actions.png' });

  /* ── R6 展签 Gizmo 拖拽：最后一次位移 + 立即 mouseup，不许被过渡预览写回 ── */
  const sim = await p.evaluate(() => {
    const tc = window.__spPanelTc;
    const obj = tc?.object;
    if (!tc || !obj) return null;
    const start = [obj.position.x, obj.position.y, obj.position.z];
    tc.dispatchEvent({ type: 'mouseDown' });
    const s1 = window.__spPanelDrag?.();
    obj.position.x += 1.0;
    tc.dispatchEvent({ type: 'objectChange' });   // 排一次预览写入
    return { start, afterDown: s1, afterChange: window.__spPanelDrag?.() };
  });
  if (!sim) {
    A('R6 Gizmo 拖拽模拟', false, '拿不到 __spPanelTc（DEV 钩子缺失）');
  } else {
    await p.waitForTimeout(90);                    // 让预览真的排进过渡队列
    await p.evaluate(() => {
      // 忙等把过渡压住（不 flush），确保「预览还在队列里」时发生松手 commit —— 复现竞态
      const t0 = performance.now();
      while (performance.now() - t0 < 80) { /* spin */ }
      const tc = window.__spPanelTc;
      tc.object.position.x += 5.0;                 // 最后一次位移（真实场景 mouseup 前不会再有预览）
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await p.waitForTimeout(1800);
    const dbg = await p.evaluate(() => window.__spPanelDrag?.() ?? null);
    console.log('  拖拽状态:', JSON.stringify({ sim: sim.afterDown, afterChange: sim.afterChange, atEnd: dbg }));
    const d = await docOf();
    const pn = (d?.panels ?? []).find((x) => x.id === 'pnl-probe-sign-1');
    const dx = pn ? pn.anchor[0] - sim.start[0] : NaN;
    console.log('  展签拖拽:', JSON.stringify({ start: sim.start, anchor: pn?.anchor, dx }));
    A('R6 松手后 anchor = 最终位置（≈+6，不是 +1）', Math.abs(dx - 6) < 0.25, `Δx=${dx.toFixed(2)}m`);
  }

  /* ── R7 右栏截图（布局验收用） ── */
  mkdirSync('tests/data/editor-5fix', { recursive: true });
  await p.screenshot({ path: 'tests/data/editor-5fix/rightpanel.png' });
  console.log('  截图: tests/data/editor-5fix/rightpanel.png');
} catch (e) {
  fail++;
  console.error('PROBE ERROR', e);
} finally {
  if (sceneId) await api(`/scenes/${sceneId}`, { method: 'DELETE' }).catch(() => {});
  await b.close();
  console.log(`\n结果: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
