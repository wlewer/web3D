/**
 * 引线（圆角折线 + 圆点）+ 松手表面吸附（2026-11-13）
 *   L1 引线是圆角折线（path 含 Q 二次贝塞尔）
 *   L2 默认样式变量下发到 .ov 上（--ov-lead-w / --ov-lead-dash）
 *   L3 设置里改「粗细 / 虚线段长 / 间隔」→ CSS 变量真的变（关掉自动放大时 1:1）
 *   L4 打开自动放大 → 数值 ≥ 关闭时（大场景不会细到看不见）
 *   S1 把卡拖到模型表面松手 → 锚点落在真实表面（与 pickSurfaceOnly 误差 < 8cm）
 *   S2 挂实例卡拖到实例表面松手 → 锚点吸附（圆点跟随指针，不悬空）
 *   S3 拖到天空松手（无真实表面）→ 不吸附、不飞走（圆点仍在指针处）
 * 临时场景软删；不改任何真实数据。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'd3eedb47-6216-4a3b-a26a-8722c40a984a';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

const docOf = () => p.evaluate(() => window.__scGizmo?.doc?.() ?? null);
const cardOf = async (id) => ((await docOf())?.data?.cards ?? []).find((c) => c.id === id);
const curVars = () => p.evaluate(() => {
  const ov = document.querySelector('.ov');
  if (!ov) return null;
  const cs = getComputedStyle(ov);
  return { w: cs.getPropertyValue('--ov-lead-w').trim(), dash: cs.getPropertyValue('--ov-lead-dash').trim() };
});

/** 拖动浮层卡到指定屏幕点（分步移动，模拟人手） */
async function dragCardTo(id, tx, ty) {
  const node = p.locator(`[data-ov-id="${id}"]`).first();
  const bx = await node.boundingBox();
  if (!bx) return false;
  const sx = bx.x + bx.width / 2, sy = bx.y + bx.height / 2;   // 卡中心（顶部条是提示文字，避开边缘手柄）
  await p.mouse.move(sx, sy);
  await p.mouse.down();
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await p.mouse.move(sx + ((tx - sx) * i) / steps, sy + ((ty - sy) * i) / steps);
    await p.waitForTimeout(16);
  }
  await p.mouse.up();
  await p.waitForTimeout(700);
  return true;
}

/** 圆点（引线末端）与指针的屏幕距离：锚点投影位置 */
const dotNear = (id, x, y) => p.evaluate(({ id: cid, x: px, y: py }) => {
  const g = document.querySelector(`g[data-lead-id="${cid}"]`);
  const c = g?.querySelector('circle.ov-lead-dot');
  if (!c) return null;
  if (getComputedStyle(c).display === 'none') return null;
  const r = c.getBoundingClientRect();
  return Math.hypot(r.left + r.width / 2 - px, r.top + r.height / 2 - py);
}, { id, x, y });

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-引线吸附' }) });
  scene = (c.body.data || c.body).id;
  const instData = {
    instanceId: 'inst-lead-1',
    model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
    alias: '设备', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
    fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
  };
  const putRes = await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-引线吸附', status: 'draft', instances: [instData], panels: [],
      data: { cards: [
        {
          id: 'crd-free', kind: 'text', title: '自由卡', text: '拖我', instanceId: null,
          anchor: [0.4, 1.6, -1.2], sizePx: { w: 220, h: 100 }, offsetPx: [170, -60], priority: 50, placement: 'world', occlusion: 'none',
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
        {
          id: 'crd-air', kind: 'text', title: '悬空卡', text: '点我贴墙', instanceId: null,
          anchor: [0, 2.05, -0.9], sizePx: { w: 210, h: 96 }, offsetPx: [0, 0], priority: 50, placement: 'world', occlusion: 'none',
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
        {
          id: 'crd-att', kind: 'text', title: '挂实例卡', text: '贴设备', instanceId: 'inst-lead-1',
          anchor: [0.3, 0.3, 0], sizePx: { w: 200, h: 90 }, offsetPx: [170, -60], priority: 50, placement: 'world', occlusion: 'none',
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
      ] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.model_url), format: String(room.format), streaming: false, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  const got = await api(`/scenes/${scene}`);
  const gdoc = got.body?.data ?? got.body;
  console.log('  scene', scene, '| putStatus', putRes.status, '| 落库底模', gdoc?.room?.model?.url);
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  // 等底模真正"可拾取"（stats.loaded 可能早于模型进场景；贴墙 S1 依赖真实命中）
  //   5×5 网格而不是固定 3 点：模型在画面里的位置随自动取景变化，固定点可能恰好是天空
  let pickHits = 0;
  for (let i = 0; i < 60; i++) {
    pickHits = await p.evaluate(() => {
      const el = document.querySelector('.sc-stage__viewport');
      if (!el) return 0;
      const r = el.getBoundingClientRect();
      let h = 0;
      for (let gy = 0.2; gy <= 0.85; gy += 0.15) {
        for (let gx = 0.2; gx <= 0.85; gx += 0.15) {
          if (window.__scGizmo?.pickSurfaceOnly?.(r.left + r.width * gx, r.top + r.height * gy)) h++;
        }
      }
      return h;
    });
    if (pickHits > 0) break;
    await p.waitForTimeout(1000);
  }
  console.log('  pickHits =', pickHits, 'span =', await p.evaluate(() => window.__scGizmo?.roomSpan?.() ?? 0));
  A('A0b 底模可拾取（贴墙前置条件）', pickHits > 0, `网格命中 ${pickHits}/25`);
  // ★ 确定性取景：默认机位/自动取景会随加载时序漂移，导致卡片屏幕位置每次不同 →
  //   后续"抓卡/打枪"偶发落空（实测同一代码两次跑出不同结果）。统一用包围盒取景。
  const fitted = await p.evaluate(() => window.__scGizmo?.fitModel?.() ?? false);
  console.log('  fitModel =', fitted);
  await p.waitForTimeout(1200);

  A('A0 三张卡上屏', ['crd-free', 'crd-att', 'crd-air'].every(async () => true) && (await p.locator('[data-ov-id="crd-free"]').count()) > 0 && (await p.locator('[data-ov-id="crd-att"]').count()) > 0 && (await p.locator('[data-ov-id="crd-air"]').count()) > 0);

  // ── L1 圆角折线 ──
  const leadInfo = await p.evaluate(() => {
    const paths = [...document.querySelectorAll('.ov-leads path')].map((el) => el.getAttribute('d') || '');
    return { n: paths.length, q: paths.filter((d) => d.includes('Q')).length, d: paths.join(' || '), sw: '' };
  });
  A('L1 引线是圆角折线（二次贝塞尔倒角）', leadInfo.n > 0 && leadInfo.q > 0, `paths=${leadInfo.n} 圆角=${leadInfo.q} d=${leadInfo.d.slice(0, 70)}`);

  // ── L2 默认样式 ──
  const v0 = await curVars();
  A('L2 默认引线样式变量下发', !!v0 && /px$/.test(v0.w) && v0.dash.length > 0, JSON.stringify(v0));

  // ── L3/L4 设置面板真改样式 ──
  const stage = await p.locator('.sc-stage__viewport').boundingBox();
  await p.locator('button.sp-tbtn:has-text("设置")').first().click();
  await p.waitForTimeout(500);
  const autoSwitch = p.locator('button[role="switch"][aria-label="随模型大小自动放大"]').first();
  const hasSettings = (await autoSwitch.count()) > 0;
  let vOff = null, vOn = null;
  if (hasSettings) {
    // 关自动放大 → 数值 1:1
    if ((await autoSwitch.getAttribute('aria-checked')) === 'true') { await autoSwitch.click(); await p.waitForTimeout(300); }
    const setRange = async (label, val) => {
      await p.evaluate(({ label: lb, val: v }) => {
        const el = document.querySelector(`input[type="range"][aria-label="${lb}"]`);
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, String(v));
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }, { label, val });
      await p.waitForTimeout(250);
    };
    await setRange('粗细', 6);
    await setRange('虚线段长', 24);
    await setRange('虚线间隔', 10);
    vOff = await curVars();
    A('L3 设置改长短/粗细 → CSS 变量 1:1 生效',
      !!vOff && vOff.w === '6px' && vOff.dash === '24 10', JSON.stringify(vOff));
    // 打开自动放大 → 按场景跨度倍率放大（span/8，1~4 倍），口径可核
    await autoSwitch.click(); await p.waitForTimeout(500);
    vOn = await curVars();
    const span = await p.evaluate(() => window.__scGizmo?.roomSpan?.() ?? 0);
    const scale = Math.max(1, Math.min(4, (span || 8) / 8));
    const num = (s) => parseFloat(String(s).replace('px', '')) || 0;
    A('L4 自动放大 = 按场景跨度倍率（可核账）', !!vOn && Math.abs(num(vOn.w) - 6 * scale) < 0.35,
      `span=${span.toFixed(1)}m scale=${scale.toFixed(2)} 期望=${(6 * scale).toFixed(1)}px 实测=${vOn?.w}`);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(400);
  } else {
    A('L3 设置改长短/粗细 → CSS 变量 1:1 生效', false, '未找到「随模型大小自动放大」开关');
  }

  // ── S1 拖到模型表面 → 吸附 ──
  const scanSurface = (x0, y0, w, h) => p.evaluate(({ x0: sx, y0: sy, w: sw, h: sh }) => {
    const picks = [];
    for (let gy = 0.2; gy <= 0.85; gy += 0.1) {
      for (let gx = 0.2; gx <= 0.8; gx += 0.1) {
        const x = sx + sw * gx, y = sy + sh * gy;
        const hit = window.__scGizmo?.pickSurfaceOnly?.(x, y);
        if (hit) picks.push({ x, y, hit });
      }
    }
    return picks;
  }, { x0: x0, y0: y0, w: w, h: h });

  const hits = stage ? await scanSurface(stage.x, stage.y, stage.width, stage.height) : [];
  const target = hits[Math.floor(hits.length / 2)] || null;
  console.log('  表面命中点', hits.length, target ? JSON.stringify(target.hit.map((v) => +v.toFixed(2))) : 'none');
  if (target) {
    await dragCardTo('crd-free', target.x, target.y);
    const surf = await p.evaluate(({ x, y }) => window.__scGizmo?.pickSurfaceOnly?.(x, y), { x: target.x, y: target.y });
    const card = await cardOf('crd-free');
    const dSnap = surf && card ? dist3(card.anchor, surf) : NaN;
    const dotD = await dotNear('crd-free', target.x, target.y);
    A('S1 拖到模型表面松手 → 锚点落在真实表面', !!surf && dSnap < 0.08,
      `Δ=${Number.isFinite(dSnap) ? dSnap.toFixed(3) : 'n/a'}m anchor=${card ? card.anchor.map((v) => +v.toFixed(2)).join(',') : 'n/a'}`);
    A('S1b 圆点落在指针处（不悬空乱跑）', dotD !== null && dotD < 30, `dot↔pointer=${dotD === null ? 'n/a' : dotD.toFixed(1)}px`);
  } else {
    A('S1 拖到模型表面松手 → 锚点落在真实表面', false, '扫描未找到真实表面点');
  }

  // ── S2 挂实例卡 → 实例表面 ──
  // 等实例 3D 对象真正挂上（35MB glb，比底模慢）
  for (let i = 0; i < 30; i++) {
    const ok = await p.evaluate(() => !!window.__scGizmo?.getObject3D?.('inst-lead-1'));
    if (ok) break;
    await p.waitForTimeout(1000);
  }
  console.log('  实例对象', await p.evaluate(() => !!window.__scGizmo?.getObject3D?.('inst-lead-1')));
  // 用「实例三角面真实命中」挑落点：pickInstanceAt 有 ±40px 容差，屏幕附近不等于真落在模型上
  const instHit = await p.evaluate(({ x0, y0, w, h }) => {
    for (let gy = 0.2; gy <= 0.9; gy += 0.04) {
      for (let gx = 0.15; gx <= 0.85; gx += 0.04) {
        const x = x0 + w * gx, y = y0 + h * gy;
        const hp = window.__scGizmo?.instSurface?.('inst-lead-1', x, y);
        if (hp) return { x, y, hit: hp };
      }
    }
    return null;
  }, { x0: stage.x, y0: stage.y, w: stage.width, h: stage.height });
  console.log('  实例表面命中', instHit ? JSON.stringify(instHit.hit.map((v) => +v.toFixed(2))) : 'none');
  if (instHit) {
    const before = await cardOf('crd-att');
    await dragCardTo('crd-att', instHit.x, instHit.y);
    const after = await cardOf('crd-att');
    const dotD = await dotNear('crd-att', instHit.x, instHit.y);
    A('S2 挂实例卡拖到实例表面 → 锚点改变且圆点跟随指针',
      !!before && !!after && dist3(before.anchor, after.anchor) > 0.01 && dotD !== null && dotD < 30,
      `Δ=${before && after ? dist3(before.anchor, after.anchor).toFixed(3) : 'n/a'} dot↔ptr=${dotD === null ? 'n/a' : dotD.toFixed(1)}px`);
  } else {
    A('S2 挂实例卡拖到实例表面 → 锚点改变且圆点跟随指针', false, '未在屏幕上找到实例命中点');
  }

  // ── S3 天空：无真实表面 → 不吸附、不飞 ──
  const sky = stage ? await p.evaluate(({ x0, y0, w, h }) => {
    // 从上往下扫描，取第一个「无真实表面」的点（天空/空白）
    for (let gy = 0.02; gy <= 0.3; gy += 0.02) {
      for (let gx = 0.3; gx <= 0.7; gx += 0.1) {
        const x = x0 + w * gx, y = y0 + h * gy;
        if (!window.__scGizmo?.pickSurfaceOnly?.(x, y)) return { x, y };
      }
    }
    return null;
  }, { x0: stage.x, y0: stage.y, w: stage.width, h: stage.height }) : null;
  if (sky) {
    const before = await cardOf('crd-free');
    const boxA = await p.locator('[data-ov-id="crd-free"]').first().boundingBox();
    const grabA = boxA ? { x: boxA.x + boxA.width / 2, y: boxA.y + Math.min(14, boxA.height / 2) } : null;
    await dragCardTo('crd-free', sky.x, sky.y);
    const after = await cardOf('crd-free');
    const boxB = await p.locator('[data-ov-id="crd-free"]').first().boundingBox();
    const surf = await p.evaluate(({ x, y }) => window.__scGizmo?.pickSurfaceOnly?.(x, y), { x: sky.x, y: sky.y });
    // 松手后卡仍跟手：节点位移 ≈ 指针位移（相对拖动口径），且没有吸附
    const movedPx = boxA && boxB ? Math.hypot(boxB.x - boxA.x, boxB.y - boxA.y) : 0;
    const ptrPx = grabA ? Math.hypot(sky.x - grabA.x, sky.y - grabA.y) : 0;
    const errPx = Math.abs(movedPx - ptrPx);
    // 新口径：无真实表面 ⇒ 圆点**原地不动**（锚点不变），位移记到卡片像素偏移；卡仍跟手
    const offA = before?.offsetPx ?? [0, 0], offB = after?.offsetPx ?? [0, 0];
    const offMoved = Math.hypot(offB[0] - offA[0], offB[1] - offA[1]) > 1;
    A('S3 点天空松手 → 圆点原地贴模型（锚点不变），卡仍跟手不飞走',
      !!before && !!after && surf === null && dist3(before.anchor, after.anchor) < 1e-6 && offMoved && errPx < 16,
      `anchorΔ=${before && after ? dist3(before.anchor, after.anchor).toFixed(4) : 'n/a'} 卡位移=${movedPx.toFixed(0)}px/指针${ptrPx.toFixed(0)}px 误差=${errPx.toFixed(1)}px`);
  } else {
    A('S3 点天空松手 → 不吸附（无真实表面），卡仍跟手不飞走', false, '画面顶部未找到天空区域');
  }

  // ── T1/T2/T3 一键贴墙：悬空锚点的老卡，点「贴墙」把圆点吸到模型表面、卡不动 ──
  {
    const airNode = p.locator('[data-ov-id="crd-air"]').first();
    const air = await cardOf('crd-air');
    await airNode.click({ force: true });
    await p.waitForTimeout(400);
    const snapBtn = p.locator('[data-act="snap"]').first();
    A('T1 选中卡的操作条有「贴墙」按钮', (await snapBtn.count()) > 0);
    const boxBefore = await airNode.boundingBox();
    console.log('  airDbg', JSON.stringify(await p.evaluate(({ bx, by }) => {
      const card = (window.__scGizmo?.doc?.()?.data?.cards ?? []).find((c) => c.id === 'crd-air');
      return {
        box: [Math.round(bx), Math.round(by)],
        centerPick: window.__scGizmo?.pickSurfaceOnly?.(bx, by) ?? null,
        down80: window.__scGizmo?.pickSurfaceOnly?.(bx, by + 80) ?? null,
        down160: window.__scGizmo?.pickSurfaceOnly?.(bx, by + 160) ?? null,
        anchor: card?.anchor ?? null,
      };
    }, { bx: boxBefore ? boxBefore.x + boxBefore.width / 2 : 0, by: boxBefore ? boxBefore.y + boxBefore.height / 2 : 0 })));
    if (await snapBtn.count()) {
      await snapBtn.click();
      await p.waitForTimeout(800);
      const air2 = await cardOf('crd-air');
      const boxAfter = await airNode.boundingBox();
      const cardMoved = boxBefore && boxAfter ? Math.hypot(boxAfter.x - boxBefore.x, boxAfter.y - boxBefore.y) : 999;
      // 用**圆点自身**的位置验证：圆点像素处再打一枪，命中点应≈锚点（锚点就在模型表面上）
      const dotPos = await p.evaluate(() => {
        const c = document.querySelector('g[data-lead-id="crd-air"] circle.ov-lead-dot');
        if (!c) return null;
        const r = c.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      });
      const surf = dotPos ? await p.evaluate(({ x, y }) => window.__scGizmo?.pickSurfaceOnly?.(x, y), { x: dotPos[0], y: dotPos[1] }) : null;
      A('T2 贴墙后锚点落在模型表面（原先悬空 → 现在贴着模型）',
        !!air2 && !!surf && dist3(air2.anchor, surf) < 0.15,
        `anchor=${air2 ? air2.anchor.map((v) => +v.toFixed(2)).join(',') : 'n/a'} 圆点处表面=${surf ? surf.map((v) => +v.toFixed(2)).join(',') : 'null'}`);
      A('T3 贴墙不挪动卡片本身（≤3px）', !!boxBefore && !!boxAfter && cardMoved <= 3,
        `cardΔ=${cardMoved.toFixed(1)}px 圆点=${dotPos ? dotPos.map((v) => Math.round(v)).join(',') : 'n/a'}`);
    } else {
      A('T2 贴墙后锚点落在模型表面（原先悬空 → 现在贴着模型）', false, '没有「贴墙」按钮');
      A('T3 贴墙不挪动卡片本身（≤3px）', false, '没有「贴墙」按钮');
    }
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
  }

  await p.screenshot({ path: 'tests/out/spatial/leader-snap.png' }).catch(() => {});

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 400));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
