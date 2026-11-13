/**
 * 模型库选择器 + lite 列表端到端（2026-11-13）
 *   U1 编辑器打开底模选择器：模型卡片 ≥ 50（lite 列表仍能出全量）
 *   U2 500 条列表请求带 lite=1（真下发，不被白名单映射吞掉）
 *   U3 选中一个模型：抽屉关闭、room.model 仍是合法 URL、无脚本异常
 * 临时场景软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'd3eedb47-6216-4a3b-a26a-8722c40a984a';

let token = '', pass = 0, fail = 0, scene = null;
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
p.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
const listUrls = [];
p.on('request', (r) => { if (r.url().includes('/api/v1/models/?') && r.url().includes('page_size=500')) listUrls.push(r.url()); });

try {
  const lr = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
  token = (await lr.json())?.data?.access_token ?? '';
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('access_token', t), token);

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-模型选择器' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-模型选择器', status: 'draft', panels: [], instances: [], data: { cards: [] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.model_url), format: String(room.format), streaming: false },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 3.2], target: [0, 1, -1], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; return !!(v && (window.__scGizmo?.roomSpan?.() ?? 0) > 0); });
    if (ok) break; await p.waitForTimeout(500);
  }
  await p.waitForTimeout(1000);

  // 打开底模选择器（右栏「更换底模（从模型库选择）」）
  const openBtn = p.locator('button:has-text("更换底模")').first();
  if (await openBtn.count()) await openBtn.click();
  else await p.locator('text=更换底模').first().click({ force: true }).catch(() => {});
  await p.waitForTimeout(1500);

  const cards = p.locator('.sc-picker__card');
  let n = 0;
  for (let i = 0; i < 20; i++) { n = await cards.count(); if (n > 0) break; await p.waitForTimeout(500); }
  A('U1 底模选择器列出模型（≥50）', n >= 50, `卡片=${n}`);
  const url0 = listUrls[0] ?? '';
  A('U2 500 条列表请求带 lite=1', listUrls.length > 0 && url0.includes('lite=1'), url0.slice(-46) || '未捕获请求');

  // 选中第一张卡（等于换底模）：抽屉关闭 + room.model 仍有 URL
  if (n > 0) {
    await cards.first().click();
    await p.waitForTimeout(2500);
    const closed = (await p.locator('.ant-drawer-open').count()) === 0;
    const docRoom = await p.evaluate(() => window.__scGizmo?.doc?.()?.room?.model?.url ?? null);
    A('U3 选中模型后抽屉关闭、room.model 合法', closed && !!docRoom && docRoom.length > 8, `closed=${closed} room=${String(docRoom).slice(-28)}`);
  } else {
    A('U3 选中模型后抽屉关闭、room.model 合法', false, '没有卡片可点');
  }

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
