/**
 * 右栏现状审计（2026-11-13 夜）：逐状态截图 + 文本转储，供布局收敛用。
 * 状态：无选中（底模/环绕/概览三个页签）· 选中卡片 · 选中展签。
 * 只操作临时场景，结束软删。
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
  await p.screenshot({ path: `tests/out/spatial/rpane-${tag}.png` }).catch(() => {});
  const txt = await p.evaluate(() => {
    const el = document.querySelector('.sp-rpane') ?? document.querySelector('.sp-right') ?? document.querySelector('aside.sp-right');
    return el ? (el.innerText || '').replace(/\n{2,}/g, '\n') : '(no .sp-rpane)';
  });
  console.log(`\n===== ${tag} =====\n${txt.slice(0, 1400)}`);
};

try {
  const lr = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
  token = (await lr.json())?.data?.access_token ?? '';
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('access_token', t), token);

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-右栏审计' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-右栏审计', status: 'draft',
      instances: [{
        instanceId: 'inst-rp', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '设备A', transform: { position: [0, 0.5, -1.2], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [],
        info: { tagline: '测试设备', summary: '用于右栏审计。' }, posterImage: null, shotCamera: null,
      }],
      panels: [{
        id: 'pnl-rp', instanceId: null, component: 'sign', title: '展签A', text: '展签正文',
        anchor: [0.8, 1.2, -1.0], size: { w: 0.5, h: 0.3 }, rotationY: 0,
      }],
      data: { cards: [{
        id: 'crd-rp', kind: 'entity', title: '标签卡A', text: '卡片正文', instanceId: 'inst-rp',
        anchor: [0.3, 0.3, 0], sizePx: { w: 240, h: 104 }, offsetPx: [150, -64], priority: 60,
        placement: 'world', occlusion: 'none', binding: { datasourceId: '', fields: [], refreshMs: 0 },
      }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.model_url), format: String(room.format), streaming: false },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 3.2], target: [0, 1, -1], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => (window.__scGizmo?.roomSpan?.() ?? 0) > 0);
    if (ok) break; await p.waitForTimeout(500);
  }
  await p.waitForTimeout(1200);

  await dump('none-base');
  for (const [label, tag] of [['环绕', 'none-orbit'], ['概览', 'none-overview'], ['底模', 'none-base2']]) {
    await p.locator('.sp-rpane-tab', { hasText: label }).first().click().catch(() => {});
    await p.waitForTimeout(500);
    await dump(tag);
  }

  // 选中卡片：点浮层节点
  await p.locator('[data-ov-id="crd-rp"]').first().click({ force: true }).catch(() => {});
  await p.waitForTimeout(800);
  await dump('card');

  // 选中展签：点右栏列表或左栏「标注」→ 展签项
  const signItem = p.locator('.sp-rail__btn', { hasText: '标注' }).first();
  if (await signItem.count()) { await signItem.click().catch(() => {}); await p.waitForTimeout(600); }
  const signRow = p.locator('.sp-flyout, .sp-left').locator('text=展签A').first();
  if (await signRow.count()) { await signRow.click().catch(() => {}); await p.waitForTimeout(800); await dump('panel'); }
  else console.log('（未能选中展签，跳过 panel 状态）');

  console.log('\nerrs', errs.slice(0, 3).join(' | ') || 'none');
} catch (e) {
  console.log('异常', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  await b.close();
}
