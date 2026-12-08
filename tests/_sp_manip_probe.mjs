/**
 * 空间编辑器 · 操控性能探针（2026-11-26）
 *
 * 目标：把「操作组件（选中 / Gizmo 拖拽 / 卡片拖拽 / 环绕）」的**主线程成本**量成数：
 *   - 每个动作窗口内的 rAF 间隔 median/p95/max、>50ms 空窗次数
 *   - longtask 条数与总时长（PerformanceObserver）
 *   - 浮层内核 p95 tick（window.__overlayKernels）
 *   - 选中落地时延（点击 → 右栏标题/操作条出现）
 *
 * 临时场景：茶馆（小场景，加载稳）+ 一张标签卡 + 一块展签；跑完删除。
 * 用法：node tests/_sp_manip_probe.mjs [label]
 */
import { chromium } from 'playwright';

const WEB = 'http://localhost:5173';
const API = 'http://localhost:8000/api/v1';
const SRC_SCENE = process.env.MP_SRC || '6c8868de-5796-4286-83a9-d6a9dec70c1e'; // 默认 画板5·茶馆；MP_SRC 可换重场景
const LABEL = process.argv[2] || 'baseline';
const ONLY = process.env.MP_ONLY || '';
const GIZMO_MS = Number(process.env.MP_GIZMO_MS || 0);
const INST_MS = Number(process.env.MP_INST_MS || 0);
const SELONLY = process.env.MP_SELONLY === '1';
const SELSORT_OFF = process.env.MP_SELSORT === 'off';

let token = '';
let sceneId = null;
const api = async (path, opt = {}) => {
  const r = await fetch(`${API}${path}`, {
    ...opt,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opt.headers || {}) },
  });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};

const b = await chromium.launch({
  headless: true,
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--window-size=1600,960'],
});
const p = await (await b.newContext({ viewport: { width: 1500, height: 860 } })).newPage();
p.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 160)));
const cmsgs = [];
p.on('console', (m) => { const t = m.text(); if (/wb:splat|splat-idx|Splat model/.test(t)) cmsgs.push(t.slice(0, 240)); });

const results = {};
const cdp = await p.context().newCDPSession(p);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
const startCpu = async () => { await cdp.send('Profiler.start'); };
const stopCpu = async () => {
  const { profile } = await cdp.send('Profiler.stop');
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parentOf = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parentOf.set(c, n.id);
  const acc = new Map();
  let total = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const dt = profile.timeDeltas[i] || 0;
    total += dt;
    const n = byId.get(profile.samples[i]);
    if (!n) continue;
    const f = n.callFrame || {};
    const key = `${f.functionName || '(anon)'} @ ${String(f.url || '').split('/').pop()}:${f.lineNumber}`;
    acc.set(key, (acc.get(key) || 0) + dt);
  }
  const top = [...acc.entries()].sort((a, b) => b[1] - a[1]);
  const stackOf = (sampleId) => {
    const out = [];
    let id = sampleId;
    for (let i = 0; i < 10 && id; i++) {
      const n = byId.get(id);
      if (!n) break;
      const f = n.callFrame || {};
      out.push(`${f.functionName || '(anon)'}@${String(f.url || '').split('/').pop()}:${f.lineNumber}`);
      id = parentOf.get(id);
    }
    return out.join(' <- ');
  };
  // 为 top 里的关键节点找一个真实样本，打印调用栈
  const stacks = [];
  for (const [key] of top.slice(0, 8)) {
    if (key.startsWith('(idle)') || key.startsWith('(program)')) continue;
    const idx = profile.samples.findIndex((sid) => {
      const n = byId.get(sid);
      if (!n) return false;
      const f = n.callFrame || {};
      return `${f.functionName || '(anon)'} @ ${String(f.url || '').split('/').pop()}:${f.lineNumber}` === key;
    });
    if (idx >= 0) stacks.push(`${key}  ||  ${stackOf(profile.samples[idx])}`);
  }
  return { totalMs: total / 1000, top: top.slice(0, 14).map(([k, v]) => [k, Math.round(v / 100) / 10]), stacks };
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
  const camP = room.defaultCamera?.position ?? [0, 1, 3];
  const camT = room.defaultCamera?.target ?? [0, 0, 0];
  const dl = Math.hypot(camT[0] - camP[0], camT[1] - camP[1], camT[2] - camP[2]) || 1;
  const dir = [(camT[0] - camP[0]) / dl, (camT[1] - camP[1]) / dl, (camT[2] - camP[2]) / dl];
  const right = [dir[2], 0, -dir[0]];
  const at = (k, side = 0) => [camP[0] + dir[0] * k + right[0] * side, camP[1] + dir[1] * k, camP[2] + dir[2] * k + right[2] * side];
  const cardAnchor = at(1.6);
  const signAnchor = at(2.2, 0.55);
  const yaw = Math.round((Math.atan2(camP[0] - signAnchor[0], camP[2] - signAnchor[2]) * 180) / Math.PI * 10) / 10;

  const created = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: `探针-操控${LABEL}` }) });
  sceneId = (created?.data ?? created)?.id;
  await api(`/scenes/${sceneId}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: `探针-操控${LABEL}`, status: 'draft', cruise: null, coverUrl: null, panelCullM: null,
      data: {
        cards: [{
          id: 'crd-manip-1', kind: 'entity', title: '操控探针卡', instanceId: null, anchor: cardAnchor,
          sizePx: { w: 240, h: 110 }, priority: 50, placement: 'world', occlusion: 'dim', offsetPx: [0, 0],
          content: { rows: [{ cells: ['编号', 'M-1'] }, { cells: ['状态', '开启'] }] },
          binding: { datasourceId: '', fields: [], refreshMs: 5000 },
        }],
      },
      instances: [],
      panels: [{
        id: 'pnl-manip-sign', title: '操控探针展签', instanceId: null, anchor: signAnchor,
        size: { w: 0.4, h: 0.25 }, rotationY: yaw, component: 'sign',
        text: '操控探针正文', binding: { datasourceId: '', fields: [], refreshMs: 5000 },
      }],
      room,
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${sceneId}${process.env.MP_DIAG ? '&scdiag=1' : ''}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 60; i++) {
    const ok = await p.evaluate((sid) => window.__spDebug?.sceneId === sid && !!window.__spViewer?.current, sceneId);
    if (ok) break;
    await p.waitForTimeout(800);
  }
  const loadIters = process.env.MP_SRC ? 220 : 80;
  for (let i = 0; i < loadIters; i++) {
    const ok = await p.evaluate(() => { const s = window.__spViewer?.current?.getStats?.(); return !!(s?.loaded && s?.progress >= 100); });
    if (ok) break;
    await p.waitForTimeout(700);
  }
  await p.waitForTimeout(1200);
  const idx = await p.evaluate(() => window.__spSplatIdx?.() ?? null);
  console.log('  splatIdx:', JSON.stringify(idx));
  if (cmsgs.length) console.log('  diagLogs:', JSON.stringify(cmsgs.slice(-6)));

  // 采集器：rAF 间隔 + longtask
  await p.evaluate(() => {
    const w = window;
    w.__mp = { raf: [], long: [], on: false };
    const tick = (t) => {
      if (w.__mp.on) {
        const arr = w.__mp.raf;
        if (arr.length) arr[arr.length - 1].d = t - arr[arr.length - 1].t;
        arr.push({ t, d: 0 });
        if (arr.length > 6000) arr.splice(0, 2000);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    try {
      w.__mp.obs = new PerformanceObserver((list) => {
        if (!w.__mp.on) return;
        for (const e of list.getEntries()) w.__mp.long.push({ d: e.duration, t: e.startTime });
      });
      w.__mp.obs.observe({ type: 'longtask', buffered: false });
    } catch { /* 无 longtask 支持 */ }
  });

  const mark = async (fn) => {
    await p.evaluate(() => { window.__mp.raf = []; window.__mp.long = []; window.__mp.on = true; window.__mp.t0 = performance.now(); });
    const t0 = Date.now();
    const extra = await fn();
    const wall = Date.now() - t0;
    const seg = await p.evaluate(() => {
      window.__mp.on = false;
      const ds = window.__mp.raf.map((r) => r.d).filter((d) => d > 0);
      const sorted = [...ds].sort((a, b) => a - b);
      const q = (f) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))] : 0);
      return {
        frames: ds.length,
        med: q(0.5), p95: q(0.95), max: sorted[sorted.length - 1] ?? 0,
        over50: ds.filter((d) => d > 50).length,
        hz: ds.length ? 1000 / (ds.reduce((a, b) => a + b, 0) / ds.length) : 0,
        longN: window.__mp.long.length,
        longMs: window.__mp.long.reduce((a, b) => a + b.d, 0),
        longMax: window.__mp.long.reduce((a, b) => Math.max(a, b.d), 0),
        longAt: window.__mp.long.map((e) => [Math.round(e.t - window.__mp.t0), Math.round(e.d)]),
      };
    });
    return { ...seg, wall, ...(extra || {}) };
  };

  const box = await p.locator('.sc-stage__viewport').boundingBox().catch(() => null);
  const cx = box ? box.x + box.width * 0.62 : 900;
  const cy = box ? box.y + box.height * 0.5 : 420;
  const empty = { x: cx, y: box ? box.y + box.height * 0.2 : 200 };

  // 0) 空闲
  results.idle = await mark(async () => { await p.waitForTimeout(900); });

  // 0.5) 拾取诊断：画布中心/四周的直接命中（"圆点吸不住"根因取证）
  results.pick = await (async () => {
    const b = await p.locator('.sc-stage__viewport').boundingBox().catch(() => null);
    if (!b) return { hits: null };
    const cx = b.x + b.width / 2; const cy = b.y + b.height / 2;
    const pts = [[cx, cy], [cx + 80, cy], [cx - 80, cy], [cx, cy + 80], [cx, cy - 80], [cx + 160, cy], [cx, cy + 160]];
    const hits = await p.evaluate((ps) => ps.map(([x, y]) => {
      const h = window.__spPickScene?.(x, y);
      return h ? h.map((v) => +v.toFixed(2)) : null;
    }), pts);
    return { hits };
  })();
  console.log('  pick:', JSON.stringify(results.pick));
  if (cmsgs.length) console.log('  pickLogs:', JSON.stringify(cmsgs.slice(-8)));

  // 1) 选中展签：点击 → 操作条可见 + 右栏标题出现
  if (ONLY !== 'card') {
  if (SELSORT_OFF) await p.evaluate(() => { window.__scForceSortMs = 600000; });
  await startCpu();
  results.select = await mark(async () => {
    const t = Date.now();
    const rowClicked = await p.evaluate(() => {
      const row = [...document.querySelectorAll('.sp-row')].find((r) => (r.textContent || '').includes('操控探针展签'));
      if (!row) return false;
      row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return true;
    });
    let selMs = null;
    for (let i = 0; i < 120; i++) {
      const ok = await p.evaluate(() => !!document.querySelector('.sc-panelactions'));
      if (ok) { selMs = Date.now() - t; break; }
      await p.waitForTimeout(8);
    }
    await p.waitForTimeout(500);
    return { rowClicked, selMs };
  });
  results.selectCpu = await stopCpu();
  if (SELONLY) {
    console.log('=== SELECT single-arm ===', JSON.stringify({ sortOff: SELSORT_OFF, sel: results.select }));
    if (sceneId) await api(`/scenes/${sceneId}`, { method: 'DELETE' }).catch(() => {});
    await b.close();
    process.exit(0);
  }
  }

  // 2) 面板 Gizmo 拖拽（模拟）：A/B 对比预览写库 33ms vs 150ms（量手势期间的渲染次数）
  if (ONLY !== 'card') {
    const arm = async (previewMs, rep, settle = 2200) => {
      const out = await p.evaluate(async (ms) => {
        window.__panelPreviewMs = ms;
        window.__scRenders = 0;
        const tc = window.__spPanelTc;
        const obj = tc?.object;
        if (!tc || !obj) return null;
        tc.dispatchEvent({ type: 'mouseDown' });
        const raf = () => new Promise((r) => requestAnimationFrame(r));
        for (let i = 0; i < 60; i++) {
          obj.position.x += 0.004;
          tc.dispatchEvent({ type: 'objectChange' });
          await raf();
        }
        const renders = window.__scRenders;                 // ★ 手势期间（含过渡落地）的渲染次数
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return { renders };
      }, previewMs);
      await p.waitForTimeout(settle);   // 让本轮过渡排空、不发散到下一臂
      return { arm: `P${previewMs}#${rep}`, previewMs, renders: out?.renders ?? null };
    };
    const gizmoRows = [];
    if (GIZMO_MS) {
      gizmoRows.push(await arm(GIZMO_MS, 1, 3500));
    } else {
      gizmoRows.push(await arm(33, 1));
      gizmoRows.push(await arm(150, 1));
      gizmoRows.push(await arm(33, 2));
      gizmoRows.push(await arm(150, 2));
    }
    for (const r of gizmoRows) console.log('  gizmoArm:', JSON.stringify(r));
    results.gizmo = { arms: gizmoRows };
  }
  if (GIZMO_MS) {
    console.log('=== GIZMO single-arm ===');
    for (const r of results.gizmo.arms) console.log(JSON.stringify(r));
    if (sceneId) await api(`/scenes/${sceneId}`, { method: 'DELETE' }).catch(() => {});
    await b.close();
    process.exit(0);
  }

  // 3) 卡片拖拽（真实鼠标 60 步）
  await p.evaluate(() => {
    window.__scRenderStat = { reasons: {}, total: 0, skipped: 0, locked: 0, paints: 0 };
    window.__scRenders = 0;
    // 追 requestRender 的调用来源（谁在每帧置脏）
    const v = window.__spViewer?.current;
    if (v?.requestRender && !v.__wrapped) {
      const orig = v.requestRender.bind(v);
      window.__mpRenderStacks = [];
      v.requestRender = (...a) => {
        if (window.__mpTrace) window.__mpRenderStacks.push(String(new Error().stack || '').split(/\n/).slice(1, 7).join(' | '));
        orig(...a);
      };
      v.__wrapped = true;
    }
    window.__mpTrace = true;
  });
  results.card = await mark(async () => {
    const r0 = await p.evaluate(() => {
      const n = document.querySelector('[data-ov-id="crd-manip-1"]');
      const b = n?.getBoundingClientRect();
      return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null;
    });
    if (!r0) return { ok: false };
    await startCpu();
    await p.mouse.move(r0.x, r0.y);
    await p.mouse.down();
    let hud = null;
    for (let i = 1; i <= 60; i++) {
      await p.mouse.move(r0.x + (150 * i) / 60, r0.y + (-36 * i) / 60);
      if (i === 30) {
        hud = await p.evaluate(() => {
          const h = [...document.querySelectorAll('.sc-carddrag-hud')].find((x) => x.style.display !== 'none');
          return h ? (h.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) : null;
        });
      }
    }
    await p.mouse.up();
    await p.waitForTimeout(250);
    await p.waitForTimeout(1200); // 等空闲吸附 + 自动保存
    const doc = await api(`/scenes/${sceneId}`);
    const dd = doc?.data ?? doc;
    const c = (dd?.data?.cards ?? []).find((x) => x.id === 'crd-manip-1');
    const anchorChanged = c ? Math.hypot(c.anchor[0] - cardAnchor[0], c.anchor[1] - cardAnchor[1], c.anchor[2] - cardAnchor[2]) : null;
    const snapDbg = await p.evaluate(() => window.__cardSnapDbg ?? null);
    if (snapDbg) console.log('  snapDbg:', JSON.stringify(snapDbg));
    const st = await p.evaluate(() => {
      window.__mpTrace = false;
      const m = new Map();
      for (const s of window.__mpRenderStacks || []) m.set(s, (m.get(s) || 0) + 1);
      window.__mpRenderStacks = [];
      return { stat: window.__scRenderStat ?? null, renders: window.__scRenders ?? null, stacks: [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4) };
    });
    if (st.stacks?.length) for (const [stk, n] of st.stacks) console.log(`  renderDriver x${n}:`, stk);
    return { ok: true, paints: st.stat?.paints ?? null, total: st.stat?.total ?? null, reasons: st.stat?.reasons ?? null, anchorChanged, offsetWorld: c?.offsetWorld ?? null, renders: st.renders ?? null, hud };
  });
  results.cardCpu = await stopCpu();

  // 3.5) 卡片改尺寸（右下角手柄 80px）：量"不再每帧全编辑器重渲染"
  results.resize = await mark(async () => {
    await p.evaluate(() => { window.__scRenders = 0; window.__scRenderStat = { reasons: {}, total: 0, skipped: 0, locked: 0, paints: 0 }; });
    const r0 = await p.evaluate(() => {
      const n = document.querySelector('[data-ov-id="crd-manip-1"]');
      const b = n?.getBoundingClientRect();
      return b ? { x: b.right - 3, y: b.bottom - 3 } : null;
    });
    if (!r0) return { ok: false };
    await p.mouse.move(r0.x, r0.y);
    await p.mouse.down();
    let hud = null;
    for (let i = 1; i <= 20; i++) {
      await p.mouse.move(r0.x + (80 * i) / 20, r0.y + (40 * i) / 20);
      await p.waitForTimeout(16);
      if (i === 10) {
        hud = await p.evaluate(() => {
          const h = [...document.querySelectorAll('.sc-carddrag-hud')].find((x) => x.style.display !== 'none');
          return h ? (h.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) : null;
        });
      }
    }
    await p.mouse.up();
    await p.waitForTimeout(1200);   // 等松手一次提交 + 自动保存
    const out = await p.evaluate(() => ({ renders: window.__scRenders ?? null, paints: window.__scRenderStat?.paints ?? null }));
    const doc2 = await api(`/scenes/${sceneId}`);
    const c2 = ((doc2?.data ?? doc2)?.data?.cards ?? []).find((x) => x.id === 'crd-manip-1');
    return { ok: true, ...out, size: c2?.sizePx ?? null, hud };
  });

  // 4) 环绕拖拽（画布空白处）
  if (ONLY !== 'card') results.orbit = await mark(async () => {
    await p.mouse.move(empty.x, empty.y);
    await p.mouse.down();
    for (let i = 1; i <= 60; i++) await p.mouse.move(empty.x + (220 * i) / 60, empty.y + (10 * i) / 60);
    await p.mouse.up();
    await p.waitForTimeout(250);
    return { ok: true };
  });

  // 5) 回归：滚轮落在卡片上仍要能缩放相机（onGesture 只去掉 pointerdown、保留 wheel）
  results.wheelOverCard = await mark(async () => {
    const r0 = await p.evaluate(() => {
      const n = document.querySelector('[data-ov-id="crd-manip-1"]');
      const b = n?.getBoundingClientRect();
      return b ? { x: b.x + Math.min(b.width / 2, 60), y: b.y + b.height / 2 } : null;
    });
    if (!r0) return { ok: false };
    const before = await p.evaluate(() => {
      const v = window.__spViewer?.current; const c = v?.getCamera?.(); const oc = v?.getOrbitControls?.();
      return c && oc ? c.position.distanceTo(oc.target) : null;
    });
    await p.mouse.move(r0.x, r0.y);
    await p.mouse.wheel(0, -400);
    await p.waitForTimeout(650);
    const after = await p.evaluate(() => {
      const v = window.__spViewer?.current; const c = v?.getCamera?.(); const oc = v?.getOrbitControls?.();
      return c && oc ? c.position.distanceTo(oc.target) : null;
    });
    return { ok: before != null && after != null, before, after, delta: before != null && after != null ? +(before - after).toFixed(3) : null };
  });

  // 2.5) 实例/底模 Gizmo 拖拽（A/B：预览写库 33ms vs 150ms）——底模解锁后拖 wrapper
  if (INST_MS) {
    // 左栏「空间」→ 解锁底模 → 选中底模 → 等实例 TC 挂到 __room__
    await p.locator('.sp-rail__btn', { hasText: '空间' }).first().click({ force: true, timeout: 5000 }).catch(() => {});
    await p.waitForTimeout(400);
    await p.evaluate(() => {
      const lock = document.querySelector('.sp-lockbtn');
      if (lock && /锁定/.test(lock.textContent || '')) lock.click();
    });
    await p.waitForTimeout(300);
    await p.evaluate(() => {
      const row = document.querySelector('.sp-row--base');
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    let attached = null;
    for (let i = 0; i < 40; i++) {
      attached = await p.evaluate(() => (window.__spInstDrag?.() || null));
      if (attached?.attached === '__room__') break;
      await p.waitForTimeout(100);
    }
    const out = await p.evaluate(async (ms) => {
      if (ms > 0) window.__instPreviewMs = ms; else delete window.__instPreviewMs;
      window.__scRenders = 0;
      const tc = window.__spInstTc;
      const obj = tc?.object;
      if (!tc || !obj) return null;
      tc.dispatchEvent({ type: 'mouseDown' });
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      for (let i = 0; i < 60; i++) {
        obj.position.x += 0.002;
        tc.dispatchEvent({ type: 'objectChange' });
        await raf();
      }
      const renders = window.__scRenders;
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return { renders };
    }, INST_MS);
    await p.waitForTimeout(1500);
    console.log('  instArm:', JSON.stringify({ ms: INST_MS, attached: attached?.attached ?? null, renders: out?.renders ?? null }));
    if (sceneId) await api(`/scenes/${sceneId}`, { method: 'DELETE' }).catch(() => {});
    await b.close();
    process.exit(0);
  }

  results.overlay = await p.evaluate(() => {
    const kernels = window.__overlayKernels;
    if (!kernels) return null;
    const out = {};
    if (kernels instanceof Map) {
      for (const [id, k] of kernels) out[id] = { p95: k.p95TickMs?.(), stats: k.stats };
    }
    return out;
  });
  results.channel = await p.evaluate(() => ({
    dpr: window.devicePixelRatio,
    gl: (() => { try { const c = document.createElement('canvas'); const g = c.getContext('webgl2'); return g ? g.getParameter(g.VERSION) : null; } catch { return null; } })(),
    renderer: (() => { try { const c = document.createElement('canvas'); const g = c.getContext('webgl2'); const e = g?.getExtension('WEBGL_debug_renderer_info'); return g && e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : null; } catch { return null; } })(),
  }));

  console.log(`\n=== 操控基线 [${LABEL}] ===`);
  for (const k of ['idle', 'select', 'card', 'resize', 'orbit', 'wheelOverCard']) {
    const r = results[k];
    if (!r) continue;
    console.log(k.padEnd(7), JSON.stringify({
      frames: r.frames, hz: +r.hz.toFixed(1), med: +r.med.toFixed(1), p95: +r.p95.toFixed(1), max: +r.max.toFixed(1),
      over50: r.over50, longN: r.longN, longMs: Math.round(r.longMs), longMax: Math.round(r.longMax),
      ...(r.selMs != null ? { selMs: r.selMs } : {}),
      ...(r.upAt != null ? { upAt: r.upAt } : {}),
      ...(r.paints != null ? { paints: r.paints, total: r.total, reasons: r.reasons } : {}),
      ...(r.renders != null ? { renders: r.renders } : {}),
      ...(r.size ? { size: r.size } : {}),
      ...(r.hud !== undefined ? { hud: r.hud } : {}),
      ...(r.delta != null ? { wheelDelta: r.delta } : {}),
      ...(r.anchorChanged != null ? { anchorChanged: +r.anchorChanged.toFixed(3) } : {}),
      ...(r.offsetWorld ? { offsetWorld: r.offsetWorld.map((v) => +v.toFixed(3)) } : {}),
      longAt: r.longAt,
    }));
  }
  for (const k of ['selectCpu', 'cardCpu']) {
    const c = results[k];
    if (!c) continue;
    console.log(`
--- CPU ${k} total ${c.totalMs.toFixed(0)}ms ---`);
    for (const [k2, ms] of c.top) console.log(`  ${String(ms).padStart(7)}ms  ${k2}`);
    for (const st of c.stacks || []) console.log('   STACK', st);
  }
  console.log('overlay', JSON.stringify(results.overlay));
  console.log('channel', JSON.stringify(results.channel));
} catch (e) {
  console.error('PROBE ERROR', e);
} finally {
  if (sceneId) await api(`/scenes/${sceneId}`, { method: 'DELETE' }).catch(() => {});
  await b.close();
}
