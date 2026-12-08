/**
 * 实例方向键微调验收（#2）：选中商品 → PageUp → 断言世界 Y 增 0.05（Shift 则 0.2）。
 * 数据卫生：克隆真实场景到临时场景，结束软删。
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const SCENE_HINT = process.argv[2] || '大佛寺';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const page = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
let tmpScene = null;
try {
  await page.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  let q = page.locator('text=快速登录').first();
  if (!(await q.count())) { await page.evaluate(() => localStorage.clear()); await page.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1000); q = page.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await page.waitForTimeout(1800); }
  token = await page.evaluate(() => localStorage.getItem('access_token') || '');
  for (let r = 0; r < 4 && !token; r++) { await page.waitForTimeout(1200); token = await page.evaluate(() => localStorage.getItem('access_token') || ''); if (!token) { await page.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1000); const qq = page.locator('text=快速登录').first(); if (await qq.count()) { await qq.click(); await page.waitForTimeout(1600); } token = await page.evaluate(() => localStorage.getItem('access_token') || ''); } }
  if (!token) throw new Error('登录失败');

  const list = await api('/scenes');
  const rows = (list?.data ?? []).filter((s) => !s.deletedAt);
  const target = rows.find((s) => (s.name || '').includes(SCENE_HINT)) ?? rows[0];
  const detail = await api(`/scenes/${target.id}`);
  const src = detail?.data ?? detail;
  if (!(src.instances?.length)) throw new Error('该场景无实例');
  const created = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: `探针-实例微调-${Date.now()}` }) });
  tmpScene = (created?.data ?? created)?.id;
  await api(`/scenes/${tmpScene}`, { method: 'PUT', body: JSON.stringify({ name: '探针-实例微调', status: 'draft', room: src.room, instances: src.instances, cruise: src.cruise ?? null, panels: src.panels ?? [], coverUrl: src.coverUrl ?? null, data: src.data ?? null, panelCullM: src.panelCullM ?? null }) });
  console.log(`场景 ${target.name}(${target.id}) 实例数 ${src.instances.length} → 临时 ${tmpScene}`);

  await page.goto(`${WEB}/spatial-editor?scene=${tmpScene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 80; i++) { const ok = await page.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); }); if (ok) break; await page.waitForTimeout(1500); }
  await page.waitForTimeout(1500);

  // 模型飞层默认已打开（flyout 初始 'models'）；若不可见再点「空间」打开
  const instRows = page.locator('#sp-sec-tree .sp-row:not(.sp-row--base)');
  if (!(await instRows.first().isVisible().catch(() => false))) {
    await page.locator('.sp-rail__btn', { hasText: '空间' }).first().click().catch(() => {});
    await page.waitForTimeout(700);
  }
  const n = await instRows.count();
  console.log(`实例行数 ${n}`);
  if (!n) throw new Error('无实例行');
  await instRows.first().click();
  await page.waitForTimeout(2500); // 等聚焦飞行停稳

  const read = () => page.evaluate(() => {
    const id = window.__spDebug?.selectedId ?? null;
    const obj = id ? window.__scGizmo?.getObject3D?.(id) : null;
    const cam = window.__spViewer?.current?.getCamera?.();
    const mm = obj ? (obj.matrixWorld ? [obj.matrixWorld.elements[12], obj.matrixWorld.elements[13], obj.matrixWorld.elements[14]] : [obj.position?.x, obj.position?.y, obj.position?.z]) : null;
    return { id, pos: obj ? [obj.position.x, obj.position.y, obj.position.z] : null, world: mm, camReady: !!cam };
  });

  const before = await read();
  console.log('before:', JSON.stringify(before));
  A('N0 选中了实例', !!before.id, `id=${before.id}`);
  if (!before.pos) throw new Error('拿不到实例对象位置');

  // PageUp → y +0.05
  await page.keyboard.press('PageUp');
  await page.waitForTimeout(700);
  const afterUp = await read();
  const dy = (afterUp.pos[1] - before.pos[1]);
  console.log(`  PageUp 后 y: ${before.pos[1]} → ${afterUp.pos[1]}  Δ=${dy}`);
  A('N1 PageUp 微调 +0.05（±0.01）', Math.abs(dy - 0.05) < 0.01, `Δy=${dy.toFixed(3)}`);

  // Shift+PageUp → y +0.2
  await page.keyboard.down('Shift'); await page.keyboard.press('PageUp'); await page.keyboard.up('Shift');
  await page.waitForTimeout(700);
  const afterBig = await read();
  const dy2 = (afterBig.pos[1] - afterUp.pos[1]);
  console.log(`  Shift+PageUp 后 y: ${afterUp.pos[1]} → ${afterBig.pos[1]}  Δ=${dy2}`);
  A('N2 Shift+PageUp 微调 +0.2（±0.02）', Math.abs(dy2 - 0.2) < 0.02, `Δy=${dy2.toFixed(3)}`);
} catch (e) {
  console.error('探针异常:', e);
  fail++;
} finally {
  if (tmpScene) { try { await api(`/scenes/${tmpScene}`, { method: 'DELETE' }); console.log('已软删临时场景'); } catch {} }
  await b.close();
}
console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
