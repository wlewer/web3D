/**
 * 右栏现状审计 · 第二组（2026-11-13 夜）：展签 / 数据面板 / 实例 选中态
 * 逐状态截图 + 文本转储（页签切换后各存一份），供下一刀收敛用。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'd3eedb47-6216-4a3b-a26a-8722c40a984a';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
let token = '', scene = null;
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 860 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

const dump = async (tag) => {
  await p.screenshot({ path: `tests/out/spatial/rpane3-${tag}.png` }).catch(() => {});
  const info = await p.evaluate(() => {
    const pane = document.querySelector('.sp-panel--r');
    if (!pane) return null;
    return {
      tabs: [...pane.querySelectorAll('.sp-rpane-tab')].map((e) => e.textContent),
      hints: [...pane.querySelectorAll('.sp-coord__hint')].map((e) => (e.textContent || '').trim()),
      text: (pane.innerText || '').replace(/\n{2,}/g, '\n'),
      buttons: [...pane.querySelectorAll('button')].map((e) => (e.textContent || '').trim()).filter(Boolean),
    };
  });
  console.log(`\n===== ${tag} =====\n${JSON.stringify({ tabs: info?.tabs, buttons: info?.buttons, hints: info?.hints }, null, 1)}\n${info?.text?.slice(0, 900)}`);
};

try {
  const lr = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
  token = (await lr.json())?.data?.access_token ?? '';
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('access_token', t), token);

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-右栏审计2' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-右栏审计2', status: 'draft',
      instances: [{
        instanceId: 'inst-rp', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '设备A', transform: { position: [0, 0.5, -1.2], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] },
        notes: [{ id: 'n1', title: '标注一', anchor: [0, 0.4, 0.2], description: '标注正文', signStyle: 'pin', signSize: 'md' }],
        info: { tagline: '测试设备', summary: '用于右栏审计。' }, posterImage: null, shotCamera: null,
      }],
      panels: [
        { id: 'pnl-sign', instanceId: null, component: 'sign', title: '展签A', text: '展签正文', anchor: [0.8, 1.2, -0.8], size: { w: 0.5, h: 0.3 }, rotationY: 0, autoRead: true },
        { id: 'pnl-kpi', instanceId: null, component: 'kpi', title: '指标A', anchor: [-0.8, 1.2, -0.8], size: { w: 0.6, h: 0.35 }, rotationY: 0,
          binding: { datasourceId: '', fields: [{ label: '产量', value: '12' }], refreshMs: 5000 } },
      ],
      data: { cards: [] },
      cruise: { enabled: false, intervalMs: 3000, waypoints: [{ id: 'wp1', label: '机位1', position: [0, 1.6, 2.5], target: [0, 1, -1] }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.model_url), format: String(room.format), streaming: false },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 3.2], target: [0, 1, -1], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) { const ok = await p.evaluate(() => (window.__scGizmo?.roomSpan?.() ?? 0) > 0); if (ok) break; await p.waitForTimeout(500); }
  await p.waitForTimeout(1200);

  // 打开「标注」flyout，逐个点行
  await p.locator('.sp-rail__btn', { hasText: '标注' }).first().click().catch(() => {});
  await p.waitForTimeout(600);

  for (const [name, tag] of [['展签A', 'sign'], ['指标A', 'kpi']]) {
    const row = p.locator('.sp-flyout__pane[data-on="1"]').locator(`text=${name}`).first();
    if (await row.count()) { await row.click().catch(() => {}); await p.waitForTimeout(900); }
    await dump(`${tag}-content`);
    const tabs = await p.locator('.sp-panel--r .sp-rpane-tab').allInnerTexts().catch(() => []);
    for (const t of tabs.filter((x) => x !== '内容')) {
      await p.locator('.sp-panel--r .sp-rpane-tab', { hasText: t }).first().click().catch(() => {});
      await p.waitForTimeout(500);
      await dump(`${tag}-${t}`);
    }
  }

  // 实例选中（点左栏实例行）
  const instRow = p.locator('.sp-flyout__pane[data-on="1"]').locator('text=设备A').first();
  if (await instRow.count()) { await instRow.click().catch(() => {}); await p.waitForTimeout(900); await dump('instance'); }

  // 航点选中
  const wp = p.locator('text=机位1').first();
  if (await wp.count()) { await wp.click().catch(() => {}); await p.waitForTimeout(700); await dump('waypoint'); }

  console.log('\nerrs', errs.slice(0, 3).join(' | ') || 'none');
} catch (e) {
  console.log('异常', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  await b.close();
}
