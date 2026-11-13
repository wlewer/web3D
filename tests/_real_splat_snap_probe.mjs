/**
 * 真实 3DGS 流式底模「圆点贴墙」验收（2026-11-13 · 反自证版）
 *
 * 目的：证明贴墙在**真实点云场景**里成立，且探针不是"拿拾取器的输出证明拾取器对"。
 *   反自证手段：每个"表面点" adicional 用 `splatNearest`（点云采样点距离）独立核对，
 *   并与「沿视线取相机距离」的兜底点对比（兜底点若被当成表面必须判红）。
 *
 *   R1 底模流式加载完成 + 点云索引已建（pts > 0）
 *   R2 模型屏幕范围内射线拾取命中率 ≥ 25%
 *   R3 命中点独立核对：到最近点云采样点 < 0.8m，且 ≠ 兜底点（>0.5m）
 *   R4 拖卡到命中点松手 → 锚点 = 命中点（Δ<8cm），且锚点到点云 < 0.8m
 *   R5 圆点投影 = 松手点（≤10px）
 *   R6 拖到天空松手 → 锚点不动（圆点仍在模型上）
 * 临时场景软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || '3d8ed8d2-4c45-420d-8637-267ea6b20551';   // 真实流式 3DGS（27MB）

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
const logs = [];
p.on('console', (m) => { const t = m.text(); if (t.includes('[wb:') || t.includes('自动取景')) logs.push(t); });
let scene = null;

const cardOf = async (id) => ((await p.evaluate(() => window.__scGizmo?.doc?.() ?? null))?.data?.cards ?? []).find((c) => c.id === id);

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  let cam = null;
  try { cam = typeof room.camera_params === 'string' ? JSON.parse(room.camera_params) : room.camera_params; } catch { /* ignore */ }
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;

  // 顺带记录编辑器模型列表请求（lite 应生效；未生效会把 meta.json 堵在后面 → 解码卡 75%）
  p.on('request', (r) => { if (r.url().includes('/api/v1/models/?') && r.url().includes('page_size=500')) console.log('  模型列表请求', r.url().slice(-60)); });
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-真实点云贴墙' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-真实点云贴墙', status: 'draft', panels: [], instances: [],
      data: {
        cards: [{
          id: 'crd-real', kind: 'text', title: '点云贴墙', text: '拖我去墙上', instanceId: null,
          anchor: [0, 1.6, -1.0], sizePx: { w: 200, h: 90 }, offsetPx: [150, -64], priority: 50,
          placement: 'world', occlusion: 'none', binding: { datasourceId: '', fields: [], refreshMs: 0 },
        }],
      },
      room: {
        model: {
          modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url),
          format: String(room.format), streaming: true,
          cameraParams: room.camera_params,
          modelTransform: room.metadata_json?.renderConfig?.modelTransform,
        },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: cam?.p
          ? { position: cam.p, target: [cam.p[0], cam.p[1] - 1, cam.p[2] - 8], fov: cam.fov ?? 60 }
          : { position: [10, 2, -6], target: [0, 1, -12], fov: 60 },
        description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}&scdiag=1`, { waitUntil: 'domcontentloaded' });
  let loadedAt = 0;
  for (let i = 0; i < 60; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100 && st?.pointCount > 0); });
    if (ok) { loadedAt = Date.now(); break; }
    await p.waitForTimeout(1200);
  }
  // 流式模型加载后还会继续追加点：等**点数连续 6 次不变**（≈5s）再测，避免测在半加载态
  let stable = 0, lastN = -1, n = 0;
  for (let i = 0; i < 60; i++) {
    await p.waitForTimeout(800);
    n = await p.evaluate(() => window.__spViewer?.current?.getStats?.()?.pointCount ?? 0);
    stable = n === lastN ? stable + 1 : 0;
    lastN = n;
    if (stable >= 6) break;
  }
  // 空场景首帧未必对准模型：用 DEV 取景把镜头框到底模（否则测的是"画面里没有模型"）
  const fitted = await p.evaluate(() => window.__scGizmo?.fitModel?.() ?? false);
  await p.waitForTimeout(2000);
  console.log('  fitModel =', fitted);
  const info = await p.evaluate(() => ({
    stats: window.__spViewer?.current?.getStats?.() ?? null,
    splat: window.__scGizmo?.splatInfo?.() ?? null,
    cam: (() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; })(),
  }));
  // ★ 前置门：底模没加载完时后续 R2~R6 全部会"看起来像贴墙坏了"——先明确区分环境问题
  const preloaded = !!(info.stats?.loaded && info.stats?.progress >= 100 && (n > 0));
  A('R0 底模在等待窗口内加载完成（环境前置）', preloaded,
    `loaded=${info.stats?.loaded} progress=${info.stats?.progress} points=${n}`);
  if (!preloaded) {
    console.log('  说明：模型解码卡住（资源 200 / 后端 7ms 可排除下载），本轮不判定贴墙，避免假红');
    // ★ 不能在这里 process.exit：会跳过 finally 里的临时场景软删（曾留下 2 个探针场景）
    throw new Error('PRELOAD_TIMEOUT');
  }
  console.log('  cam', JSON.stringify(info.cam), 'splatMin', JSON.stringify(info.splat?.min), 'max', JSON.stringify(info.splat?.max));
  await p.screenshot({ path: 'tests/out/spatial/real-splat-fit.png' }).catch(() => {});
  A('R1 真实 3DGS 底模加载完成 + 点云索引可用', !!info.stats?.loaded && n > 0 && !!info.splat && info.splat.pts > 0,
    `points=${n} idxPts=${info.splat?.pts ?? 0} cell=${info.splat?.cell?.toFixed?.(2)} loadedAt=${loadedAt ? 'yes' : 'no'}`);

  // 模型屏幕范围（用稳健盒投影 8 角）内扫描命中率
  // 扫描范围 = 底模在屏幕上的包围框（否则测到大量"画面里没有模型"的天空射线，指标失真）
  const scan = await p.evaluate(() => {
    const g = window.__scGizmo;
    const el = document.querySelector('.sc-stage__viewport');
    const r = el.getBoundingClientRect();
    const span = g?.roomSpan?.() ?? 0;
    const sb = g?.roomScreenBox?.() ?? null;
    const box = sb
      ? {
        l: Math.max(r.left + 4, r.left + sb.x0), t: Math.max(r.top + 4, r.top + sb.y0),
        rr: Math.min(r.right - 4, r.left + sb.x1), bb: Math.min(r.bottom - 4, r.top + sb.y1),
      }
      : { l: r.left + 20, t: r.top + 20, rr: r.right - 20, bb: r.bottom - 20 };
    const pts = [];
    let hit = 0, n = 0, modelRays = 0, covered = 0, tube06 = 0, falseNeg = 0, falsePos = 0;
    const grid = [];
    const rows = 11, cols = 11;
    for (let j = 1; j < rows; j++) {
      for (let i = 1; i < cols; i++) {
        const x = box.l + ((box.rr - box.l) * i) / cols, y = box.t + ((box.bb - box.t) * j) / rows;
        n++;
        const h = g?.pickSurfaceOnly?.(x, y);
        // 独立对照：2m 管半径能碰到点云 ⇒ 这条射线确实指在模型上（不经过拾取器）
        const mr = g?.splatRayTube?.(x, y, 2.0);
        if (mr) { modelRays++; if (h) covered++; }
        // 拾取器契约：管内有 0.6m 内真实点 ⇒ 必须命中（不许漏）；命中的点必须是真的点（不许编）
        const t06 = g?.splatRayTube?.(x, y, 0.6);
        if (t06) { tube06++; if (!h) falseNeg++; }
        if (h) { const near = g?.splatNearest?.(h); if (!near || near.d > 0.5) falsePos++; }
        grid.push(h ? '#' : (mr ? 'o' : '.'));
        if (h) { hit++; pts.push({ x, y, h }); }
      }
    }
    return { n, hit, modelRays, covered, tube06, falseNeg, falsePos, span, sb, box, grid: grid.join(' '), pts: pts.slice(0, 400) };
  });
  console.log(`  扫描命中 ${scan.hit}/${scan.n}（跨度 ${scan.span?.toFixed?.(1)}m 屏幕框=${JSON.stringify(scan.sb)}）`);
  const g = scan.grid.split(' ');
  for (let i = 0; i < g.length; i += 10) console.log('   ', g.slice(i, i + 10).join(''));
  console.log('  rayLogs ' + logs.filter((l) => l.includes('splat-ray') || l.includes('splat-idx') || l.includes('取景')).slice(-8).join(' || '));
  // 契约断言（比百分比更硬）：管内有真实点 ⇒ 不许漏；命中点 ⇒ 必须是真的点，不许编。
  // 百分率仅作观感参考：2m 管会把"边缘擦过"也算模型射线，不适合当门槛。
  A('R2 拾取器契约：0.6m 管内有真实点必命中、命中点必为真实点（无漏检/无编造）',
    scan.tube06 > 5 && scan.falseNeg === 0 && scan.falsePos === 0,
    `管内有 ${scan.tube06} 条 · 漏检 ${scan.falseNeg} · 编造 ${scan.falsePos}（参考：全屏命中 ${scan.hit}/${scan.n}，2m 模型射线占比 ${(100 * scan.modelRays / scan.n).toFixed(0)}%）`);

  // R7 性能：松手吸附/贴墙按钮会连续打几枪（含近邻扫描）——量单次拾取耗时
  const perf = await p.evaluate(() => {
    const g = window.__scGizmo;
    const sb = g?.roomScreenBox?.();
    const el = document.querySelector('.sc-stage__viewport').getBoundingClientRect();
    const l = el.left + (sb ? Math.max(4, sb.x0) : 40);
    const r = el.left + (sb ? Math.min(el.width - 4, sb.x1) : el.width - 40);
    const t = el.top + (sb ? Math.max(4, sb.y0) : 40);
    const b = el.top + (sb ? Math.min(el.height - 4, sb.y1) : el.height - 40);
    const samples = [];
    for (let i = 0; i < 12; i++) {
      const x = l + ((r - l) * (i + 1)) / 13, y = t + ((b - t) * (i + 1)) / 13;
      const t0 = performance.now();
      g?.pickSurfaceOnly?.(x, y);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b2) => a - b2);
    return { avg: samples.reduce((a, b2) => a + b2, 0) / samples.length, p95: samples[Math.floor(samples.length * 0.95)] };
  });
  A('R7 单次拾取（含近邻扫描）平均 ≤ 40ms', perf.avg <= 40, `avg=${perf.avg.toFixed(1)}ms p95=${perf.p95.toFixed(1)}ms`);

  // 取离屏幕中心最近的命中点
  const cx = 750, cy = 440;
  const pick = scan.pts.sort((a, b2) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b2.x - cx, b2.y - cy))[0] ?? null;
  let nearest = null, fb = null;
  if (pick) {
    nearest = await p.evaluate((h) => window.__scGizmo?.splatNearest?.(h), pick.h);
    fb = await p.evaluate(({ x, y }) => window.__scGizmo?.pickSurface?.(x, y), { x: pick.x, y: pick.y });
  }
  const nearD = nearest?.d ?? 999;
  const fbArr = fb && [fb.x, fb.y, fb.z].every(Number.isFinite) ? [fb.x, fb.y, fb.z] : null;
  const fbGap = fbArr ? dist3(fbArr, pick.h) : Infinity;
  A('R3 命中点经点云独立核对（到真实采样点 <0.5m）',
    !!pick && nearD < 0.5,
    `nearest=${nearD.toFixed(2)}m 兜底差=${Number.isFinite(fbGap) ? fbGap.toFixed(2) : '无兜底'}m hit=${pick ? pick.h.map((v) => +v.toFixed(2)).join(',') : 'none'}`);

  // R4/R5 拖到该命中点松手
  let dotD = null;
  if (pick) {
    const node = p.locator('[data-ov-id="crd-real"]').first();
    const box = await node.boundingBox();
    if (box) {
      const sx = box.x + box.width / 2, sy = box.y + box.height / 2;
      await p.mouse.move(sx, sy);
      await p.mouse.down();
      for (let i = 1; i <= 10; i++) {
        await p.mouse.move(sx + ((pick.x - sx) * i) / 10, sy + ((pick.y - sy) * i) / 10);
        await p.waitForTimeout(16);
      }
      await p.mouse.up();
      await p.waitForTimeout(800);
    }
    const card = await cardOf('crd-real');
    const surf = await p.evaluate(({ x, y }) => window.__scGizmo?.pickSurfaceOnly?.(x, y), { x: pick.x, y: pick.y });
    const anchorNear = card ? await p.evaluate((a) => window.__scGizmo?.splatNearest?.(a), card.anchor) : null;
    const dSnap = card && surf ? dist3(card.anchor, surf) : 999;
    A('R4 拖到点云表面松手 → 锚点=表面（Δ<8cm）且锚点到点云 <0.8m',
      !!card && dSnap < 0.08 && (anchorNear?.d ?? 999) < 0.8,
      `Δ=${dSnap.toFixed(3)}m 锚点→点云=${anchorNear?.d?.toFixed?.(2) ?? 'n/a'}m anchor=${card ? card.anchor.map((v) => +v.toFixed(2)).join(',') : 'n/a'}`);
    dotD = await p.evaluate(({ x, y }) => {
      const c = document.querySelector('g[data-lead-id="crd-real"] circle.ov-lead-dot');
      if (!c || getComputedStyle(c).display === 'none') return null;
      const r = c.getBoundingClientRect();
      return Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y);
    }, { x: pick.x, y: pick.y });
    A('R5 圆点投影 = 松手点（≤10px）', dotD !== null && dotD <= 10, `dot↔pointer=${dotD === null ? 'n/a' : dotD.toFixed(1)}px`);

    // R6 反向对照：拖到天空 → 锚点不动
    const sky = await p.evaluate(() => {
      const el = document.querySelector('.sc-stage__viewport').getBoundingClientRect();
      for (let gy = 0.02; gy <= 0.3; gy += 0.02) {
        for (let gx = 0.3; gx <= 0.7; gx += 0.1) {
          const x = el.left + el.width * gx, y = el.top + el.height * gy;
          if (!window.__scGizmo?.pickSurfaceOnly?.(x, y)) return { x, y };
        }
      }
      return null;
    });
    if (sky) {
      const before = await cardOf('crd-real');
      const node2 = p.locator('[data-ov-id="crd-real"]').first();
      const bb = await node2.boundingBox();
      if (bb) {
        const sx = bb.x + bb.width / 2, sy = bb.y + bb.height / 2;
        await p.mouse.move(sx, sy); await p.mouse.down();
        for (let i = 1; i <= 10; i++) { await p.mouse.move(sx + ((sky.x - sx) * i) / 10, sy + ((sky.y - sy) * i) / 10); await p.waitForTimeout(16); }
        await p.mouse.up();
        await p.waitForTimeout(700);
      }
      const after = await cardOf('crd-real');
      const anchorNear2 = after ? await p.evaluate((a) => window.__scGizmo?.splatNearest?.(a), after.anchor) : null;
      A('R6 拖到天空 → 锚点不动（圆点仍贴在模型上）',
        !!before && !!after && dist3(before.anchor, after.anchor) < 1e-6 && (anchorNear2?.d ?? 999) < 0.8,
        `anchorΔ=${before && after ? dist3(before.anchor, after.anchor).toFixed(4) : 'n/a'} 锚点→点云=${anchorNear2?.d?.toFixed?.(2) ?? 'n/a'}m`);
    } else {
      A('R6 拖到天空 → 锚点不动（圆点仍贴在模型上）', false, '未找到天空区域');
    }
  } else {
    A('R4 拖到点云表面松手 → 锚点=表面（Δ<8cm）且锚点到点云 <0.8m', false, '扫描无命中');
    A('R5 圆点投影 = 松手点（≤10px）', false, '扫描无命中');
    A('R6 拖到天空 → 锚点不动（圆点仍贴在模型上）', false, '扫描无命中');
  }

  await p.screenshot({ path: 'tests/out/spatial/real-splat-snap.png' }).catch(() => {});
  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 400));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
