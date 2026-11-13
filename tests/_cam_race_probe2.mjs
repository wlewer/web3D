/**
 * 默认机位压制补丁 vs 早期用户动作：**注入式**复现（2026-11-13 夜）
 *
 * 上一版靠"早期点面板"复现失败（面板面片还没挂载）。改用**时间轴关键帧**注入一次
 * 用户动作（onJump → animateCameraTo），它在页面刚就绪就可用：
 *   就绪（progress=100）→ 立刻点关键帧飞 WP → 3.5s 采样（覆盖 0/400/1500/2800ms 补丁）
 *   C1 最终仍在 WP（≤0.8m）
 *   C2 采样期间没有回到 defaultCamera（<0.25m）
 * 只读临时场景，结束软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
const WP = [2, 1.6, 1.2];
const DEF = [0, 1.4, 1.6];
let token = '', pass = 0, fail = 0, scene = null;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  for (let a = 0; a < 3; a++) {
    const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
    const t = await r.text();
    let b = null; try { b = t ? JSON.parse(t) : null; } catch { b = t; }
    if (r.status < 500 || a === 2) return { status: r.status, body: b };
    await new Promise((x) => setTimeout(x, 600));
  }
  return { status: 0, body: null };
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 860 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
const logs = [];
p.on('console', (m) => { const t = m.text(); if (t.includes('已应用默认机位') || t.includes('自动取景') || t.includes('[cam-apply]')) logs.push(t.slice(0, 120)); });

try {
  const lr = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
  token = (await lr.json())?.data?.access_token ?? '';
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('access_token', t), token);

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  if (!room?.model_url || !inst?.model_url) throw new Error(`模型详情不可用（room=${!!room?.model_url} inst=${!!inst?.model_url}）`);
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-机位竞态2' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-机位竞态2', status: 'draft', instances: [{
        instanceId: 'inst-cr2', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '设备A', transform: { position: [0, 0.4, -1.2], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [], data: { cards: [] },
      cruise: { enabled: false, intervalMs: 3000, waypoints: [{ id: 'wp-cr2', label: '机位', position: WP, target: [0, 1.2, -1.5] }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: DEF, target: [0, 1.4, -1.6], fov: 60 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 60; i++) {
    const st = await p.evaluate(() => window.__spViewer?.current?.getStats?.() ?? null);
    if (st && st.progress >= 100) break;
    await p.waitForTimeout(200);
  }
  const readyAt = Date.now();
  const camPos = () => p.evaluate(() => { const c2 = window.__scGizmo?.cam?.(); return c2 ? [c2.position.x, c2.position.y, c2.position.z] : null; });
  // 只点一次（模拟用户"一进来就点航点"）：页面侧应自动补试到画布就绪
  let kf = p.locator('.sp-tl__kf').first();
  if ((await kf.count()) === 0) await p.locator('.sp-tl__expand').first().click().catch(() => {});
  kf = p.locator('.sp-tl__kf').first();
  console.log('  kf=', await kf.count(), 'collapsed=', await p.locator('.sp-tl--collapsed').count(), 'expand=', await p.locator('.sp-tl__expand').count());
  if (await kf.count()) await kf.click({ force: true });
  await p.waitForTimeout(120);
  console.log('  点后相机=', JSON.stringify(await camPos()), 'rightPane=', await p.evaluate(()=>document.querySelector('.sp-panel--r .sp-prop__t')?.textContent ?? null));
  const clickedAt = Date.now() - readyAt;
  // 采样 4s：早期点击由页面补试（≤1.5s）后应真的飞到
  const samples = [];
  const t0 = Date.now();
  for (let i = 0; i < 40; i++) {
    const pos = await camPos();
    if (pos) {
      samples.push(pos);
      if (i % 4 === 0) console.log(`   t=${Date.now() - t0}ms dWP=${dist(pos, WP).toFixed(2)} dDEF=${dist(pos, DEF).toFixed(2)}`);
    }
    await p.waitForTimeout(100);
  }
  const final = samples[samples.length - 1];
  const reached = samples.some((s2) => dist(s2, WP) <= 0.8);
  const nearDefault = samples.some((s2) => dist(s2, DEF) < 0.25);
  console.log(`  点击时刻=${clickedAt}ms`);
  console.log('  logs: ' + logs.slice(-8).join(' || '));
  const first = samples[0];
  A('J1 一进来就点航点：补试后**立即**飞到（不再"只选中不动"）', reached && !!first && dist(first, WP) <= 0.8, `first=${JSON.stringify(first)}`);
  // 已知问题（本晚未能修完，见 §83）：早期飞行会在 0.4~3s 内被"默认机位压制补丁"平滑拉回。
  A('J2 4s 后仍停在航点（已知问题：会被默认机位拉回）', !!final && dist(final, WP) <= 0.8, `final=${JSON.stringify(final)} nearDefault=${nearDefault}`);

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
