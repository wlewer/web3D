/**
 * 引线「随模型大小自动放大」在**真实大场景**（3DGS 房间）的取值（2026-11-13）
 *   口径：width = clamp(用户值,0.6,6) × clamp(span/8, 1, 4)；dash/gap 同倍率。
 *   span 来自底模稳健世界包围盒最大边（与自动环绕圈同一真源）。
 *   ROOM_SCALE=3 模拟大场景（房间世界跨度 ≈ 16.7m）⇒ 倍率必须 > 1，否则就是死值（大场景看不见）。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const ROOM_SCALE = process.env.ROOM_SCALE || '10';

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
let scene = null;

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-引线倍率' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-引线倍率', status: 'draft', panels: [], instances: [],
      data: {
        overlay: { leader: { width: 2, dash: 6, gap: 5, auto: true } },
        cards: [{
          id: 'crd-scale', kind: 'text', title: '倍率', text: 'x', instanceId: null,
          anchor: [0, 1.5, -1.5], sizePx: { w: 220, h: 100 }, offsetPx: [150, -50], priority: 50,
          placement: 'world', occlusion: 'none', binding: { datasourceId: '', fields: [], refreshMs: 0 },
        }],
      },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: Number(ROOM_SCALE) },
        defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  // 稳健包围盒是底模就绪后再抽样（800ms 延时）→ 等 span 出现
  // 包围盒会先按"缩放未生效"的尺寸算出来 → 等它收敛（取 10s 内的最大值 = 稳态尺寸）
  let span = 0;
  for (let i = 0; i < 14; i++) {
    const v = await p.evaluate(() => window.__scGizmo?.roomSpan?.() ?? 0);
    span = Math.max(span, v);
    await p.waitForTimeout(700);
  }
  await p.waitForTimeout(600);
  const v = await p.evaluate(() => {
    const ov = document.querySelector('.ov');
    if (!ov) return null;
    const cs = getComputedStyle(ov);
    return { w: cs.getPropertyValue('--ov-lead-w').trim(), dash: cs.getPropertyValue('--ov-lead-dash').trim() };
  });
  const dbg = await p.evaluate(() => window.__scGizmo?.leaderDbg?.() ?? null);
  // 引线口径必须与「其它功能同一真源」：leader 用的跨度 == roomSpan()（同一个 getter）
  const leaderSpan = Number(dbg?.spanM ?? 0) || span;
  const scale = Math.max(1, Math.min(4, (leaderSpan || 8) / 8));
  const num = (s) => parseFloat(String(s).replace('px', '')) || 0;
  console.log('  leaderDbg', JSON.stringify(dbg));
  console.log('  leaderDbg', JSON.stringify(await p.evaluate(() => window.__scGizmo?.leaderDbg?.() ?? null)));
  const docScale = await p.evaluate(() => window.__scGizmo?.doc?.()?.room?.transform?.scale ?? null);
  const ws = await p.evaluate(() => { const m = window.__spViewer?.current?.getModel?.(); return m ? [m.matrixWorld.elements[0], m.matrixWorld.elements[5], m.matrixWorld.elements[10]] : null; });
  console.log(`  span=${span.toFixed(2)}m leaderSpan=${leaderSpan.toFixed(2)}m scale=${scale.toFixed(3)} docScale=${docScale} worldScale=${JSON.stringify(ws)} vars=${JSON.stringify(v)}`);
  A('E1 底模跨度可读（稳健世界包围盒）', span > 0, `${span.toFixed(2)}m`);
  // 一致性口径：两者都取"窗口内出现次数最多的值"（getter 偶发回落到含飞点的精确盒，单次读数不公平）
  const samples = [];
  for (let i = 0; i < 8; i++) { samples.push(await p.evaluate(() => window.__scGizmo?.roomSpan?.() ?? 0)); await p.waitForTimeout(400); }
  const freq = new Map();
  samples.filter((v) => v > 0).forEach((v) => { const k = Math.round(v * 10) / 10; freq.set(k, (freq.get(k) ?? 0) + 1); });
  const modeSpan = [...freq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  A('E1b 引线跨度与 roomSpan() 稳态值同源（众数口径）', Math.abs(leaderSpan - modeSpan) <= 0.2, `leader=${leaderSpan.toFixed(2)} room众数=${modeSpan.toFixed(2)} 采样=${samples.map((v) => v.toFixed(1)).join(',')}`);
  A('E2 大场景（跨度>8m）自动放大（不是死值 1×）', span > 8 && scale > 1.2, `span=${span.toFixed(2)}m scale=${scale.toFixed(2)}`);
  A('E3 粗细 = 2 × 倍率（可核账）', !!v && Math.abs(num(v.w) - 2 * scale) < 0.25, `期望 ${(2 * scale).toFixed(2)}px 实测 ${v?.w}`);
  const [d1, d2] = String(v?.dash || '').split(/\s+/).map((x) => parseFloat(x) || 0);
  A('E4 虚线 = 6 / 间隔 5 × 倍率（可核账）', !!v && Math.abs(d1 - 6 * scale) < 0.3 && Math.abs(d2 - 5 * scale) < 0.3,
    `期望 ${(6 * scale).toFixed(2)}/${(5 * scale).toFixed(2)} 实测 ${v?.dash}`);
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
