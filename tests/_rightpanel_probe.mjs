/**
 * 右栏布局收敛验收（2026-11-13 夜）
 *   R1 场景设置只剩「底模 / 环绕」两个页签（概览并入底模）
 *   R2 底模页签内含「场景概览」四项计数（信息没丢，只是不再单独占页签）
 *   R3 只读信息不伪装输入框：底模「文件」行不是 input
 *   R4 解锁/锁回仍生效（状态文案跟着翻转）
 *   R5 卡片内容页：正文区旁提示 ≤1 条、底部不再有"N 张卡/小技巧"叙述
 *   R6 删除按钮变"小字次要"（宽 ≤ 120 且靠右）
 *   R7 改标题仍写回文档
 *   R8 右栏无横向溢出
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

try {
  const lr = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
  token = (await lr.json())?.data?.access_token ?? '';
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('access_token', t), token);

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-右栏验收' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-右栏验收', status: 'draft',
      instances: [{
        instanceId: 'inst-rp', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '设备A', transform: { position: [0, 0.5, -1.2], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [],
        info: { tagline: '测试设备', summary: '用于右栏验收。' }, posterImage: null, shotCamera: null,
      }],
      panels: [],
      data: { cards: [{
        id: 'crd-rp', kind: 'entity', title: '标签卡A', text: '卡片正文', instanceId: null,
        anchor: [0.2, 0.6, -0.6], sizePx: { w: 240, h: 104 }, offsetPx: [150, -64], priority: 60,
        placement: 'world', occlusion: 'none',
        content: { rows: [{ cells: ['序号', '点检标准', '状态'] }, { cells: ['1', '异音检查', '正常'] }] },
        binding: { datasourceId: '', fields: [], refreshMs: 0 },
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
  await p.waitForTimeout(1000);

  // ── 无选中：页签与底模页内容 ──
  const tabs = await p.locator('.sp-rpane-tab').allInnerTexts();
  A('R1 场景设置页签 = 底模 / 环绕（概览已并入）', tabs.length === 2 && tabs[0] === '底模' && tabs[1] === '环绕', JSON.stringify(tabs));

  const baseInfo = await p.evaluate(() => {
    const pane = document.querySelector('.sp-rpane');
    if (!pane) return null;
    const txt = pane.innerText || '';
    const inputs = [...pane.querySelectorAll('input')].map((el) => el.value);
    const ov = [...pane.querySelectorAll('.sp-ovcard__v')].map((el) => el.textContent);
    return { hasOverview: txt.includes('场景概览'), ov, inputs, fileInputVal: inputs.find((v) => /\.glb|\.ply|meta\.json/.test(v)) ?? null };
  });
  A('R2 底模页签内含场景概览四项计数', !!baseInfo && baseInfo.hasOverview && (baseInfo.ov?.length ?? 0) === 4, JSON.stringify(baseInfo?.ov));
  A('R3 只读「文件」不再是输入框', !!baseInfo && baseInfo.fileInputVal === null, `inputs=${JSON.stringify(baseInfo?.inputs)}`);
  await p.screenshot({ path: 'tests/out/spatial/rpane2-base.png' }).catch(() => {});

  // R4 解锁/锁回
  const unlockBtn = p.locator('.sp-rpane').locator('button:has-text("解锁纠偏")').first();
  const t0 = await p.locator('.sp-rpane .sp-kv').first().innerText().catch(() => '');
  if (await unlockBtn.count()) { await unlockBtn.click(); await p.waitForTimeout(400); }
  const t1 = await p.locator('.sp-rpane .sp-kv').first().innerText().catch(() => '');
  A('R4 解锁/锁回仍生效', /已锁定/.test(t0) && /已解锁/.test(t1), `${t0} → ${t1}`);

  // ── 卡片：内容页提示与底部 ──
  await p.locator('[data-ov-id="crd-rp"]').first().click({ force: true }).catch(() => {});
  await p.waitForTimeout(700);
  const cardPane = await p.evaluate(() => {
    const pane = document.querySelector('.sp-panel--r');
    if (!pane) return null;
    const hints = [...pane.querySelectorAll('.sp-coord__hint')].map((el) => el.textContent || '');
    const foot = pane.querySelector('.sp-prop--foot');
    const del = foot?.querySelector('button');
    const delRect = del?.getBoundingClientRect();
    const footRect = foot?.getBoundingClientRect();
    return {
      hints, footText: foot?.innerText ?? '', delW: delRect ? Math.round(delRect.width) : 0,
      delRight: delRect && footRect ? Math.round(footRect.right - delRect.right) : -1,
      tabs: [...pane.querySelectorAll('.sp-rpane-tab')].map((e) => e.textContent),
    };
  });
  A('R5 卡片内容页提示收敛（正文区 ≤1 条、底部无"张卡/小技巧"叙述）',
    !!cardPane && cardPane.hints.length <= 1 && !/张卡|小技巧/.test(cardPane.footText),
    `hints=${JSON.stringify(cardPane?.hints)} foot="${cardPane?.footText?.replace(/\s+/g, ' ').slice(0, 60)}"`);
  A('R6 删除按钮为小字次要且靠右', !!cardPane && cardPane.delW > 0 && cardPane.delW <= 120 && cardPane.delRight <= 24,   // 12px 是栏内边距
    `w=${cardPane?.delW} rightGap=${cardPane?.delRight}`);
  await p.screenshot({ path: 'tests/out/spatial/rpane2-card.png' }).catch(() => {});

  // R7 改标题写回文档
  const titleInput = p.locator('.sp-panel--r input').first();
  await titleInput.fill('标签卡B').catch(() => {});
  await titleInput.blur().catch(() => {});
  await p.waitForTimeout(700);
  const docTitle = await p.evaluate(() => (window.__scGizmo?.doc?.()?.data?.cards ?? []).find((c) => c.id === 'crd-rp')?.title ?? null);
  A('R7 改标题仍写回文档', docTitle === '标签卡B', `title=${docTitle}`);

  // R8 右栏无横向溢出
  const ovx = await p.evaluate(() => {
    const pane = document.querySelector('.sp-panel--r');
    return pane ? pane.scrollWidth - pane.clientWidth : -1;
  });
  A('R8 右栏无横向溢出', ovx === 0, `overflowX=${ovx}`);

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
