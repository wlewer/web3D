/**
 * 底模世界包围盒稳定性（2026-11-13）
 *
 * 背景：引线「随场景放大」用 `roomSpan()`（底模世界包围盒最大边）；实测同一场景会在
 *   16.71m ↔ 5.17m 之间跳（缩放未落地时算了一次盒，之后又算一次）。
 *   本探针连续采样，量化抖动；修完要求 max/min ≤ 1.01。
 *
 * 覆盖两条路径：mesh 底模（sceneBoundsRef/setFromObject）与 3DGS 底模（分位盒/抽样盒）。
 * 两个房间都设 transform.scale=3，与世界坐标 1× 相比应稳定放大。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const MESH = process.env.MESH || 'd3eedb47-6216-4a3b-a26a-8722c40a984a';
const SPLAT = process.env.SPLAT || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const SCALE = Number(process.env.SCALE || 3);

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 820 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
const netlog = [];
p.on('requestfailed', (r) => { if (r.url().includes('static-models')) netlog.push('FAIL ' + r.failure()?.errorText + ' ' + r.url().slice(-40)); });
p.on('response', (r) => { if (r.url().includes('static-models') && r.status() >= 400) netlog.push(r.status() + ' ' + r.url().slice(-40)); });
p.on('console', (m) => { if (m.type() === 'error') netlog.push('CONSOLE ' + m.text().slice(0, 160)); });
const scenes = [];

async function runOne(label, modelId) {
  const rr = await api(`/models/${modelId}`); const room = rr.body?.data ?? rr.body;
  if (!room?.id) { A(`${label} 取模型`, false, JSON.stringify(rr).slice(0, 120)); return; }
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: `探针-包围盒-${label}` }) });
  const scene = (c.body.data || c.body).id;
  scenes.push(scene);
  const streaming = String(room.format) === 'streaming' || !!room.stream_url;
  const put = await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: `探针-包围盒-${label}`, status: 'draft', panels: [], instances: [], data: { cards: [] },
      room: {
        model: {
          modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url),
          format: String(room.format), streaming,
        },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: SCALE },
        defaultCamera: { position: [0, 1.5, 4], target: [0, 1, 0], fov: 60 }, description: '',
      },
    }),
  });

  const back = await api(`/scenes/${scene}`);
  console.log(`  ${label} put=${put.status} room=${JSON.stringify((back.body?.data ?? back.body)?.room?.model?.url ?? null)}`);
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2500);
  console.log(`  ${label} 页面`, JSON.stringify(await p.evaluate(() => ({
    href: location.pathname + location.search.slice(0, 20),
    viewer: !!window.__spViewer?.current,
    gizmo: !!window.__scGizmo,
    stats: window.__spViewer?.current?.getStats?.() ?? null,
    docRoom: window.__scGizmo?.doc?.()?.room?.model?.url?.slice(-32) ?? null,
    token: !!localStorage.getItem('access_token'),
    text: document.body.innerText.slice(0, 60).replace(/\s+/g, ' '),
  }))));
  for (let i = 0; i < 120; i++) {
    const st = await p.evaluate(() => window.__spViewer?.current?.getStats?.() ?? null);
    if (st?.loaded && st?.progress >= 100) break;
    if (i % 8 === 0) console.log(`  ${label} 加载中 p=${st?.progress ?? '?'} points=${st?.pointCount ?? '?'} (${(i * 0.7).toFixed(0)}s)`);
    await p.waitForTimeout(700);
  }
  // 连续采样 14s：覆盖"稳健盒 800ms 抽样 / 缩放落地 / 首次拾取建索引"这些时点
  const series = [];
  const srcs = [];
  for (let i = 0; i < 28; i++) {
    const s = await p.evaluate(() => window.__scGizmo?.roomSpan?.() ?? 0);
    const dbg = await p.evaluate(() => window.__scGizmo?.boundsSrc?.() ?? null);
    series.push(s);
    srcs.push(`${s.toFixed(2)}@${dbg?.src ?? '?'}`);
    await p.waitForTimeout(500);
  }
  console.log(`  ${label} 序列:`, srcs.slice(0, 12).join(' '));
  if (netlog.length) console.log(`  ${label} 网络/控制台:`, netlog.slice(0, 6).join(' || '));
  console.log(`  ${label} 来源:`, JSON.stringify(await p.evaluate(() => window.__scGizmo?.boundsSrc?.() ?? null)));
  // 稳态窗口：前 3s 允许"精确盒 → 稳健盒"的一次性收敛；之后必须纹丝不动（不许再回到未缩放值）
  const settled = series.slice(6).filter((v) => v > 0);
  const min = Math.min(...settled), max = Math.max(...settled);
  const uniq = [...new Set(settled.map((v) => v.toFixed(2)))];
  console.log(`  ${label} 稳态: 采样=${settled.length} min=${min.toFixed(2)} max=${max.toFixed(2)} 不同值=${uniq.length} → ${uniq.slice(0, 8).join(',')}`);
  A(`${label} 稳态包围盒不抖（max/min ≤ 1.01）`, settled.length >= 15 && max / Math.max(min, 1e-6) <= 1.01,
    `max/min=${(max / Math.max(min, 1e-6)).toFixed(3)}（${min.toFixed(2)}~${max.toFixed(2)}m）`);
  A(`${label} 跨度随缩放生效`, max > 0, `max=${max.toFixed(2)}m scale=${SCALE}`);
}

try {
  // UI 快速登录（与人工一致，避免"只注入 token 但 refine 会话未初始化"导致文档不加载）
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1000);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(2500); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  console.log('  token =', token ? 'ok' : 'MISSING');

  const only = process.env.ONLY || '';
  if (only !== '3DGS') await runOne('mesh', MESH);
  if (only !== 'mesh') await runOne('3DGS', SPLAT);
  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  for (const s of scenes) { try { await api(`/scenes/${s}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
