/**
 * 默认机位"压制补丁" vs 用户动作 的竞态（2026-11-13 夜）
 *
 * 背景：加载后 0/400/1500/2800ms 会重放 defaultCamera（压引擎自动取景）。
 *       用户在补丁前点了面板触发"飞到航点"，旧实现只监听 canvas 的 wheel/pointerdown，
 *       点 DOM 浮层不算"用户接管" ⇒ 后续补丁把镜头拽回默认机位（实测 4.9m）。
 *
 * 用例：就绪后**尽量早**点面板（飞行到 WP），随后 3.5s 采样相机：
 *   C1 飞行到位（≤0.8m）
 *   C2 补丁窗口内不被拉回默认机位（与 WP 的偏差始终 ≤0.8m，且不等于 defaultCamera）
 * 只读临时场景，结束软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
const WP = { position: [2, 1.6, 1.2], target: [0, 1.2, -1.5] };
const DEFAULT_CAM = { position: [0, 1.4, 1.6], target: [0, 1.4, -1.6], fov: 60 };

let token = '', pass = 0, fail = 0, scene = null;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 860 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

try {
  const lr = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
  token = (await lr.json())?.data?.access_token ?? '';
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('access_token', t), token);

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-机位竞态' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-机位竞态', status: 'draft', instances: [{
        instanceId: 'inst-cr', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '设备A', transform: { position: [0, 0.4, -1.2], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [{
        id: 'pnl-cr', instanceId: null, component: 'sign', title: '点我飞', text: '点我飞过去',
        anchor: [0, 1.2, -1.0], size: { w: 0.7, h: 0.42 }, rotationY: 0,
        interaction: { onClick: 'focusWaypoint', waypointId: 'wp-cr' },
      }],
      data: { cards: [] },
      cruise: { enabled: false, intervalMs: 3000, waypoints: [{ id: 'wp-cr', label: '机位', position: WP.position, target: WP.target }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: DEFAULT_CAM, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  // 就绪即行动（不等 4s 压制窗口）
  for (let i = 0; i < 30; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(400);
  }
  // 开交互预览（工具栏按钮），并等面板**真的挂上**再点（否则点在空处，测不到竞态）
  await p.locator('.sp-tool[aria-label*="交互预览"]').first().click().catch(() => {});
  for (let i = 0; i < 20; i++) {
    const mounted = await p.evaluate(() => !!window.__scGizmo?.getPanelObject?.('pnl-cr'));
    if (mounted) break;
    await p.waitForTimeout(100);
  }
  // 直接点面板中心：用 DOM 浮层（2D 模式才存在）→ 改用世界点投影
  const pt = await p.evaluate(() => {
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
  if (pt) await p.mouse.click(pt.x, pt.y);
  // 采样 3.5s（覆盖 400/1500/2800 三个补丁）
  const samples = [];
  for (let i = 0; i < 14; i++) {
    const pos = await p.evaluate(() => { const c2 = window.__scGizmo?.cam?.(); return c2 ? [c2.position.x, c2.position.y, c2.position.z] : null; });
    if (pos) samples.push(pos);
    await p.waitForTimeout(250);
  }
  const final = samples[samples.length - 1];
  const worst = Math.max(...samples.map((s) => dist(s, WP.position)));
  const nearDefault = samples.some((s) => dist(s, DEFAULT_CAM.position) < 0.25);
  A('C1 尽早点击面板 → 飞到航点', !!final && dist(final, WP.position) <= 0.8, `final=${JSON.stringify(final)}`);
  A('C2 3.5s 内不被默认机位拉回', !!final && worst <= 0.9 && !nearDefault,
    `worst=${worst.toFixed(2)}m nearDefault=${nearDefault}`);

  // 反证（说明探针能抓到"被拉回"）：直接把机位设回默认，再读，应判 nearDefault
  await p.evaluate((d) => window.__spViewer?.current?.loadCameraConfig?.({ position: d.position, target: d.target, zoom: 1 }), DEFAULT_CAM);
  await p.waitForTimeout(400);
  const back = await p.evaluate(() => { const c2 = window.__scGizmo?.cam?.(); return c2 ? [c2.position.x, c2.position.y, c2.position.z] : null; });
  A('C3 反证：机位回默认时探针能识别', !!back && dist(back, DEFAULT_CAM.position) < 0.25, `back=${JSON.stringify(back)}`);

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
