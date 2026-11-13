/**
 * 右栏第二刀验收：面板/实例/航点（2026-11-13 夜）
 *   P1 展签内容页：无"小技巧"叙述；未绑定数据源时"字段/刷新"收起，只留一行说明
 *   P2 底部"移除这个引用"是小字次要且靠右
 *   P3 数据面板仍保留 内容/交互/呈现 三页签，交互页含 点击动作/试一下
 *   P4 实例选中：底部"从场景移除"小字靠右
 *   P5 各状态右栏无横向溢出
 * 临时场景用完软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'd3eedb47-6216-4a3b-a26a-8722c40a984a';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
let token = '', pass = 0, fail = 0, scene = null;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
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

const paneInfo = () => p.evaluate(() => {
  const pane = document.querySelector('.sp-panel--r');
  if (!pane) return null;
  const vis = (el) => !!(el && el.offsetParent !== null);
  const foot = pane.querySelector('.sp-prop--foot');
  const del = foot?.querySelector('button');
  const dr = del?.getBoundingClientRect(); const fr = foot?.getBoundingClientRect();
  return {
    tabs: [...pane.querySelectorAll('.sp-rpane-tab')].map((e) => e.textContent),
    txt: pane.innerText || '',
    fieldVisible: [...pane.querySelectorAll('.sp-field')].some((el) => vis(el) && /字段（显示名/.test(el.textContent || '')),
    refreshVisible: [...pane.querySelectorAll('.sp-field')].some((el) => vis(el) && /刷新间隔/.test(el.textContent || '')),
    delW: dr ? Math.round(dr.width) : 0,
    delRight: dr && fr ? Math.round(fr.right - dr.right) : -1,
    hasTest: [...pane.querySelectorAll('button')].some((e) => (e.textContent || '').includes('试一下')),
    overflowX: pane.scrollWidth - pane.clientWidth,
  };
});

try {
  const lr = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
  token = (await lr.json())?.data?.access_token ?? '';
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('access_token', t), token);

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-右栏验收2' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-右栏验收2', status: 'draft',
      instances: [{
        instanceId: 'inst-rp', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '设备A', transform: { position: [0, 0.5, -1.2], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [],
        info: { tagline: '测试设备', summary: '用于右栏验收。' }, posterImage: null, shotCamera: null,
      }],
      panels: [
        { id: 'pnl-sign', instanceId: null, component: 'sign', title: '展签A', text: '展签正文', anchor: [0.8, 1.2, -0.8], size: { w: 0.5, h: 0.3 }, rotationY: 0, autoRead: true },
        { id: 'pnl-kpi', instanceId: null, component: 'kpi', title: '指标A', anchor: [-0.8, 1.2, -0.8], size: { w: 0.6, h: 0.35 }, rotationY: 0,
          binding: { datasourceId: '', fields: [], refreshMs: 5000 } },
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
  await p.locator('.sp-rail__btn', { hasText: '标注' }).first().click().catch(() => {});
  await p.waitForTimeout(600);

  // 展签
  await p.locator('.sp-flyout__pane[data-on="1"]').locator('text=展签A').first().click().catch(() => {});
  await p.waitForTimeout(800);
  const s1 = await paneInfo();
  A('P1 展签内容页：无"小技巧"叙述 + 未绑定数据源时字段/刷新收起',
    !!s1 && !s1.txt.includes('小技巧') && !s1.fieldVisible && !s1.refreshVisible && /绑定数据源后可添加实时字段/.test(s1.txt),
    `tabs=${JSON.stringify(s1?.tabs)} field=${s1?.fieldVisible} refresh=${s1?.refreshVisible}`);
  A('P2 「移除这个引用」小字次要且靠右', !!s1 && s1.delW > 0 && s1.delW <= 140 && s1.delRight <= 24, `w=${s1?.delW} right=${s1?.delRight}`);
  A('P5a 展签右栏无横向溢出', !!s1 && s1.overflowX === 0, `overflowX=${s1?.overflowX}`);
  await p.screenshot({ path: 'tests/out/spatial/rpane3-sign-after.png' }).catch(() => {});

  // 数据面板
  await p.locator('.sp-flyout__pane[data-on="1"]').locator('text=指标A').first().click().catch(() => {});
  await p.waitForTimeout(800);
  const k1 = await paneInfo();
  await p.locator('.sp-panel--r .sp-rpane-tab', { hasText: '交互' }).first().click().catch(() => {});
  await p.waitForTimeout(500);
  const k2 = await paneInfo();
  A('P3 数据面板保留 内容/交互/呈现，交互页有「试一下」',
    !!k1 && k1.tabs.join('/') === '内容/交互/呈现' && !!k2 && k2.hasTest,
    `tabs=${JSON.stringify(k1?.tabs)} test=${k2?.hasTest}`);
  A('P5b 数据面板右栏无横向溢出', !!k1 && k1.overflowX === 0, `overflowX=${k1?.overflowX}`);

  // 实例（实例在「空间」flyout，不在「标注」）
  await p.locator('.sp-rail__btn', { hasText: '空间' }).first().click().catch(() => {});
  await p.waitForTimeout(500);
  await p.locator('.sp-flyout__pane[data-on="1"]').locator('text=设备A').first().click().catch(() => {});
  await p.waitForTimeout(800);
  const i1 = await paneInfo();
  A('P4 实例选中：底部「从场景移除」小字靠右', !!i1 && i1.delW > 0 && i1.delW <= 140 && i1.delRight <= 24 && i1.txt.includes('从场景移除'),
    `w=${i1?.delW} right=${i1?.delRight}`);
  A('P5c 实例右栏无横向溢出', !!i1 && i1.overflowX === 0, `overflowX=${i1?.overflowX}`);

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
