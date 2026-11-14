/**
 * 卡片交互四缺陷回归（修复后取证）
 * --------------------------------------------------------------------------
 * 修复（2026-11-14）：
 *   D offsetPx 从「屏幕像素」改「世界米」，渲染端 metersToPx 随视深缩放
 *   C cardDragFinish 命中表面补偿补回拖拽位移（不再回弹）
 *   A 拖拽松手命中点离拖拽位置 >8m 视为误命中（射线管兜底不再把圆点拽到远处）
 *
 * 判据：
 *   D 卡片相对圆点（锚点投影）的屏幕偏移随镜头拉远按 distM 比例缩小（米语义），不再是固定像素
 *   C 拖拽 +180px 后卡片屏幕位移 ≈180px（不回弹），且 anchor 不被拽到远处
 *   A 贴墙后卡片屏幕位置基本不变
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const MODEL = process.argv[2] || '9625696c-aa1c-49a2-8e7b-17b83287b44e';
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
  let d = null;
  for (let k = 0; k < 3 && !d; k++) {
    const raw = await api(`/models/${MODEL}`);
    const cand = raw?.data ?? raw;
    if (cand && cand.id) { d = cand; break; }
    await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(1200);
    const q2 = p.locator('text=快速登录').first();
    if (await q2.count()) { await q2.click(); await p.waitForTimeout(2000); }
    token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  }
  if (!d) throw new Error('model not found');
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-卡片锚点回归' }) });
  scene = (c.data || c).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-卡片锚点回归', status: 'draft', cruise: null, coverUrl: null, panelCullM: null,
      instances: [], panels: [],
      data: { cards: [{ id: 'crd-probe', kind: 'text', title: '探针卡', instanceId: null, anchor: [0, 1.0, 0], sizePx: { w: 200, h: 100 }, priority: 50, placement: 'world', occlusion: 'dim', offsetPx: [3, -2], text: '探针卡', binding: {} }] },
      room: {
        model: { modelId: d.id, name: d.name, url: abs(d.stream_url || d.model_url), format: String(d.format || 'ply'), streaming: true, modelTransform: d.metadata_json?.renderConfig?.modelTransform, cameraParams: d.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.0, 3.2], target: [0, 0.6, -3], fov: 62 },
        description: '',
      },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 60; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1500);
  }
  await p.waitForTimeout(2500);
  // ★ 等房间包围盒就绪（fitModel 依赖它，未就绪会取到错误跨度 → 相机贴脸）
  for (let i = 0; i < 20; i++) {
    const span = await p.evaluate(() => window.__scGizmo?.roomSpan?.() ?? 0);
    if (span > 0.5) break;
    await p.waitForTimeout(800);
  }
  await p.evaluate(() => window.__scGizmo?.fitModel?.());
  // ★ 相机过渡是 1.5~2.5s 的 Tween 动画：轮询等位置连续两次相同才继续（否则投影漂移污染测量）
  const settle = async () => {
    let last = '';
    for (let i = 0; i < 40; i++) {
      const pos = await p.evaluate(() => { const c = window.__spViewer?.current?.getCamera?.(); return c ? `${c.position.x.toFixed(3)},${c.position.y.toFixed(3)},${c.position.z.toFixed(3)}` : ''; });
      if (pos && pos === last) return true;
      last = pos;
      await p.waitForTimeout(250);
    }
    return false;
  };
  await settle();
  const spanInfo = await p.evaluate(() => window.__scGizmo?.roomSpan?.() ?? 0);
  console.log('roomSpan=', spanInfo.toFixed(2), 'm');

  // 读：卡片 DOM 中心（容器坐标）+ 圆点（锚点投影，容器坐标）+ 相机/锚点
  const read = () => p.evaluate(() => {
    const g = window.__scGizmo;
    const card = (g?.doc?.().data?.cards ?? []).find((x) => x.id === 'crd-probe');
    const node = document.querySelector('[data-ov-id="crd-probe"]');
    const dot = document.querySelector('[data-lead-id="crd-probe"] .ov-lead-dot');
    const ov = document.querySelector('.ov');
    const nr = node?.getBoundingClientRect(); const or = ov?.getBoundingClientRect();
    const v = window.__spViewer?.current;
    const cam = v?.getCamera?.();
    return {
      anchor: card?.anchor ?? null,
      offsetPx: card?.offsetPx ?? null,
      cardCtr: nr && or ? [nr.left + nr.width / 2 - or.left, nr.top + nr.height / 2 - or.top] : null,
      dotCtr: dot ? [parseFloat(dot.getAttribute('cx')), parseFloat(dot.getAttribute('cy'))] : null,
      camPos: cam ? [cam.position.x, cam.position.y, cam.position.z] : null,
    };
  });

  const R1 = await read();
  const dist1 = Math.hypot(R1.camPos[0] - R1.anchor[0], R1.camPos[1] - R1.anchor[1], R1.camPos[2] - R1.anchor[2]);
  const off1 = R1.cardCtr && R1.dotCtr ? Math.hypot(R1.cardCtr[0] - R1.dotCtr[0], R1.cardCtr[1] - R1.dotCtr[1]) : null;
  console.log('基准', JSON.stringify({ dist1: +dist1.toFixed(2), offPx1: off1?.toFixed(1), offsetPx: R1.offsetPx, anchor: R1.anchor }));

  // ── Phase D：镜头拉远 ~1.8×（用 loadCameraConfig 走引擎正规通道，避免直接改 position 被钳制）──
  await p.evaluate(() => {
    const g = window.__scGizmo;
    const cam = g?.cam?.();
    if (!cam) return false;
    const b = g?.roomScreenBox?.() ?? null;
    // 用当前 orbit target 作锚，后退 1.8×
    const v = window.__spViewer?.current;
    const oc = v?.getOrbitControls?.();
    const t = oc?.target ?? null;
    if (!t) return false;
    const dir = cam.position.clone().sub(t).normalize();
    const dNow = cam.position.distanceTo(t);
    const np = t.clone().addScaledVector(dir, dNow * 1.8);
    v?.loadCameraConfig?.({ position: [np.x, np.y, np.z], target: [t.x, t.y, t.z], zoom: 1 });
    v?.requestRender?.();
    return true;
  });
  await settle();
  const R2 = await read();
  const dist2 = Math.hypot(R2.camPos[0] - R2.anchor[0], R2.camPos[1] - R2.anchor[1], R2.camPos[2] - R2.anchor[2]);
  const off2 = R2.cardCtr && R2.dotCtr ? Math.hypot(R2.cardCtr[0] - R2.dotCtr[0], R2.cardCtr[1] - R2.dotCtr[1]) : null;
  const ratio = dist1 / dist2;   // 期望 off2 ≈ off1 * ratio（米语义随视深缩放）
  console.log(`[D] dist ${dist1.toFixed(1)}→${dist2.toFixed(1)} (${(dist2 / dist1).toFixed(2)}×)，卡片相对圆点偏移 ${off1?.toFixed(1)}→${off2?.toFixed(1)}px`);
  if (off1 != null && off2 != null) {
    const expect = off1 * ratio;
    const drift = Math.abs(off2 - expect) / expect;
    console.log(`[D] 期望 ${expect.toFixed(1)}px，实测 ${off2.toFixed(1)}px，偏差 ${(drift * 100).toFixed(0)}%`);
    A('D 镜头拉远卡片相对锚点按视深缩放（偏差 <15%）', drift < 0.15, `期望${expect.toFixed(0)} 实测${off2.toFixed(0)} 偏差${(drift * 100).toFixed(0)}%`);
  } else A('D 镜头拉远卡片相对锚点按视深缩放', false, '缺 dot/卡片位置');

  // ── Phase C：拖拽（fitModel 复位后）──
  await p.evaluate(() => window.__scGizmo?.fitModel?.());
  await settle();
  const before = await read();
  const nb = await p.locator('[data-ov-id="crd-probe"]').boundingBox();
  let dragOk = false;
  if (nb) {
    const sx = nb.x + nb.width / 2, sy = nb.y + nb.height / 2;
    await p.mouse.move(sx, sy);
    await p.mouse.down();
    await p.mouse.move(sx + 180, sy - 90, { steps: 8 });
    await p.mouse.up();
    await p.waitForTimeout(1200);
    dragOk = true;
  }
  const after = await read();
  const moved = before.cardCtr && after.cardCtr ? Math.hypot(after.cardCtr[0] - before.cardCtr[0], after.cardCtr[1] - before.cardCtr[1]) : null;
  const anchorJump = before.anchor && after.anchor ? Math.hypot(after.anchor[0] - before.anchor[0], after.anchor[1] - before.anchor[1], after.anchor[2] - before.anchor[2]) : null;
  console.log(`[C] 拖拽前 anchor=${before.anchor} off=${before.offsetPx} center=${before.cardCtr?.map((v) => v.toFixed(0))} cam=${before.camPos?.map((v) => v.toFixed(1))}`);
  console.log(`[C] 拖拽后 anchor=${after.anchor} off=${after.offsetPx?.map((v) => v.toFixed(2))} center=${after.cardCtr?.map((v) => v.toFixed(0))} cam=${after.camPos?.map((v) => v.toFixed(1))}`);
  console.log(`[C] 卡片屏幕移动 ${moved?.toFixed(1)}px，anchor 位移 ${anchorJump?.toFixed(2)}m`);
  if (dragOk) {
    A('C 拖拽松手卡片停在松手处（位移 ≥120px，不回弹）', moved != null && moved >= 120, `位移${moved?.toFixed(0)}px`);
    A('C 拖拽松手 anchor 不被拽到远处（<12m）', anchorJump != null && anchorJump < 12, `anchor 位移${anchorJump?.toFixed(2)}m`);
  } else A('C 拖拽松手卡片停在松手处', false, '拖拽未执行');

  // ── Phase A：贴墙 ──
  const bA = await read();
  const snapped = await p.evaluate(() => window.__scGizmo?.snapCard?.('crd-probe') ?? null);
  await p.waitForTimeout(800);
  const aA = await read();
  const jump = bA.cardCtr && aA.cardCtr ? Math.hypot(aA.cardCtr[0] - bA.cardCtr[0], aA.cardCtr[1] - bA.cardCtr[1]) : null;
  console.log(`[A] 贴墙=${snapped}；前 anchor=${bA.anchor} off=${bA.offsetPx?.map((v) => v.toFixed(2))}；后 anchor=${aA.anchor} off=${aA.offsetPx?.map((v) => v.toFixed(2))}；卡片跳变 ${jump?.toFixed(1)}px`);
  if (snapped) A('A 贴墙后卡片屏幕位置基本不变（<60px）', jump != null && jump < 60, `跳变${jump?.toFixed(1)}px`);
  else console.log('  （未命中表面，跳过 A 断言）');

  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('Z1 无脚本异常', real.length === 0, real.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch {} }
  await b.close();
  process.exit(fail ? 1 : 0);
}
