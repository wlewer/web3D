/** F 聚焦扩展验收（#15）：选面板/卡片 → 按 F → 相机飞到对象锚点附近。数据卫生：临时场景软删。 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text(); try { return t ? JSON.parse(t) : null; } catch { return t; }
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
  const list = await api('/scenes');
  const target = (list?.data ?? []).filter((s) => !s.deletedAt).find((s) => (s.name || '').includes('大佛寺')) ?? (list?.data ?? [])[0];
  const src = (await api(`/scenes/${target.id}`))?.data ?? {};
  const created = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: `探针-F聚焦-${Date.now()}` }) });
  tmpScene = (created?.data ?? created)?.id;
  await api(`/scenes/${tmpScene}`, { method: 'PUT', body: JSON.stringify({ name: '探针-F聚焦', status: 'draft', room: src.room, instances: src.instances ?? [], cruise: src.cruise ?? null, panels: src.panels ?? [], coverUrl: src.coverUrl ?? null, data: src.data ?? null, panelCullM: src.panelCullM ?? null }) });
  console.log(`面板数 ${(src.panels ?? []).length} 实例数 ${(src.instances ?? []).length}`);

  await page.goto(`${WEB}/spatial-editor?scene=${tmpScene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 80; i++) { const ok = await page.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); }); if (ok) break; await page.waitForTimeout(1500); }
  await page.waitForTimeout(1500);

  const camPos = () => page.evaluate(() => { const c = window.__spViewer?.current?.getCamera?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });

  // 选一个面板（标注飞层）
  await page.locator('.sp-rail__btn', { hasText: '标注' }).first().click().catch(() => {});
  await page.waitForTimeout(700);
  const rows = page.locator('#sp-sec-refs .sp-row');
  const cnt = await rows.count();
  let panelSel = null;
  for (let i = 0; i < cnt; i++) {
    const tag = (await rows.nth(i).locator('.sp-row__tag').innerText().catch(() => '')) || '';
    if (tag.includes('展签') || tag.includes('面板') || tag.includes('海报') || tag.includes('视频')) { await rows.nth(i).click(); panelSel = tag; break; }
  }
  if (!panelSel) { await rows.first().click(); panelSel = '首行'; }
  await page.waitForTimeout(2500);
  const pid = await page.evaluate(() => window.__scGizmo?.selectedPanelId ?? null);
  console.log(`选中面板 ${panelSel} id=${pid}`);
  A('F0 选中了面板', !!pid, `id=${pid}`);
  const anchorBefore = await page.evaluate((id) => { const m = window.__scGizmo?.getPanelObject?.(id); return m ? [m.position.x, m.position.y, m.position.z] : null; }, pid);
  const camBefore = await camPos();

  await page.keyboard.press('f');
  await page.waitForTimeout(1800);
  const camAfter = await camPos();
  const dBefore = anchorBefore ? Math.hypot(camBefore[0] - anchorBefore[0], camBefore[1] - anchorBefore[1], camBefore[2] - anchorBefore[2]) : null;
  const dAfter = anchorBefore ? Math.hypot(camAfter[0] - anchorBefore[0], camAfter[1] - anchorBefore[1], camAfter[2] - anchorBefore[2]) : null;
  console.log(`  相机距面板锚点: ${dBefore?.toFixed(1)} → ${dAfter?.toFixed(1)}`);
  A('F1 按 F 后相机飞到面板附近（距离 < 6m）', dAfter != null && dAfter < 6, `d=${dAfter?.toFixed(1)}`);
} catch (e) { console.error('探针异常:', e); fail++; }
finally { if (tmpScene) { try { await api(`/scenes/${tmpScene}`, { method: 'DELETE' }); console.log('已软删临时场景'); } catch {} } await b.close(); }
console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
