/**
 * 多标签页单写者锁（2026-11-13）
 *   W1 A 页独占编辑（无接管页）
 *   W2 B 页打开同场景 → B 显示接管页、A 不受影响
 *   W3 B 页编辑被拦：元件中心被接管页覆盖、方向键无效、服务端无写入
 *   W4 A 页（writer）改动能正常自动保存
 *   W5 B 点「在此接管编辑」→ B 恢复；A 在心跳窗口内降级为接管页
 *   W6 关闭 B → A 自动接管并恢复编辑，改动正常落库
 * 临时场景软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'd3eedb47-6216-4a3b-a26a-8722c40a984a';   // GLB 房间（加载快，便于双页并发）
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 820 } });
const pA = await ctx.newPage();
const errs = [];
pA.on('pageerror', (e) => errs.push('A:' + String(e)));
let scene = null, pB = null;

const waitReady = async (pg) => {
  for (let i = 0; i < 50; i++) {
    const ok = await pg.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) return true;
    await pg.waitForTimeout(1200);
  }
  return false;
};
const cardAnchor = (pg) => pg.evaluate(() => (window.__scGizmo?.doc?.()?.data?.cards ?? []).find((c) => c.id === 'crd-lock')?.anchor ?? null);
const serverAnchor = async () => {
  const r = await api(`/scenes/${scene}`);
  const d = r.body?.data ?? r.body;
  return (d?.data?.cards ?? d?.cards ?? []).find((c) => c.id === 'crd-lock')?.anchor ?? null;
};
const dist = (a, b2) => (a && b2 ? Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]) : 99);

try {
  await pA.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await pA.waitForTimeout(900);
  let q = pA.locator('text=快速登录').first();
  if (!(await q.count())) { await pA.evaluate(() => localStorage.clear()); await pA.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await pA.waitForTimeout(1000); q = pA.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await pA.waitForTimeout(1800); }
  token = await pA.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-单写者锁' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-单写者锁', status: 'draft', panels: [],
      instances: [{
        instanceId: 'inst-lk-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      data: { cards: [{
        id: 'crd-lock', kind: 'text', title: '锁测试卡', text: '底稿', instanceId: null,
        anchor: [0, 1.6, -1.5], sizePx: { w: 240, h: 110 }, priority: 50, placement: 'world', occlusion: 'none',
        binding: { datasourceId: '', fields: [], refreshMs: 0 },
      }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.model_url), format: String(room.format), streaming: false },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await pA.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  const okA = await waitReady(pA);
  await pA.waitForTimeout(1500);
  const lockA0 = await pA.locator('.sp-lockout').count();
  A('W1 A 页独占编辑（无接管页）', okA && lockA0 === 0, JSON.stringify({ okA, lockA0 }));

  // B 页同场景
  pB = await ctx.newPage();
  pB.on('pageerror', (e) => errs.push('B:' + String(e)));
  await pB.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  const okB = await waitReady(pB);
  await pB.waitForTimeout(2000);
  const lockB = await pB.locator('.sp-lockout').count();
  const lockA = await pA.locator('.sp-lockout').count();
  A('W2 B 显示接管页、A 不受影响', okB && lockB === 1 && lockA === 0, JSON.stringify({ okB, lockB, lockA }));

  // W3 B 编辑被拦
  const before = await serverAnchor();
  const blockedByOverlay = await pB.evaluate(() => {
    const cv = document.querySelector('.sc-stage__viewport canvas');
    if (!cv) return null;
    const r = cv.getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!el?.closest?.('.sp-lockout');
  });
  const bAnchor0 = await cardAnchor(pB);
  await pB.keyboard.press('ArrowRight').catch(() => {});
  await pB.waitForTimeout(2000);
  const bAnchor1 = await cardAnchor(pB);
  const afterB = await serverAnchor();
  A('W3 B 页编辑被拦（接管页覆盖 + 方向键无效 + 服务端无写入）',
    blockedByOverlay === true && dist(bAnchor0, bAnchor1) < 1e-6 && dist(before, afterB) < 1e-6,
    JSON.stringify({ blockedByOverlay, localMoved: +dist(bAnchor0, bAnchor1).toFixed(3), serverMoved: +dist(before, afterB).toFixed(3) }));

  // W4 A（writer）可保存
  const aAnchor0 = await cardAnchor(pA);
  await pA.locator('.sc-stage__viewport canvas').click({ position: { x: 200, y: 200 } }).catch(() => {});
  await pA.locator('[data-ov-id="crd-lock"]').first().click({ force: true }).catch(() => {});
  await pA.waitForTimeout(300);
  await pA.keyboard.press('ArrowRight');
  await pA.waitForTimeout(3000);
  const aAnchor1 = await cardAnchor(pA);
  const afterA = await serverAnchor();
  A('W4 A 页（writer）改动正常自动保存', dist(aAnchor0, aAnchor1) > 0.02 && dist(afterA, afterB) > 0.02,
    JSON.stringify({ localMoved: +dist(aAnchor0, aAnchor1).toFixed(3), serverMoved: +dist(afterB, afterA).toFixed(3) }));

  // W5 B 接管 → A 降级
  await pB.locator('.sp-lockout .sp-btn').click();
  await pB.waitForTimeout(1200);
  const lockB2 = await pB.locator('.sp-lockout').count();
  await pA.waitForTimeout(5500);   // 心跳窗口
  const lockA2 = await pA.locator('.sp-lockout').count();
  A('W5 B 接管后 B 恢复、A 降级为接管页', lockB2 === 0 && lockA2 === 1, JSON.stringify({ lockB2, lockA2 }));

  // W6 关闭 B → A 自动接管
  await pB.close();
  pB = null;
  await pA.waitForTimeout(6000);
  const lockA3 = await pA.locator('.sp-lockout').count();
  const beforeA2 = await serverAnchor();
  await pA.locator('[data-ov-id="crd-lock"]').first().click({ force: true }).catch(() => {});
  await pA.waitForTimeout(300);
  await pA.keyboard.press('ArrowLeft');
  await pA.waitForTimeout(3000);
  const afterA2 = await serverAnchor();
  A('W6 关闭 B 后 A 自动接管并可正常落库', lockA3 === 0 && dist(beforeA2, afterA2) > 0.02, JSON.stringify({ lockA3, moved: +dist(beforeA2, afterA2).toFixed(3) }));

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (pB) await pB.close(); } catch { /* ignore */ }
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
