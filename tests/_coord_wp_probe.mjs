import { chromium } from 'playwright';
import fs from 'node:fs';
const SCENE = '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const ok = (n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
const apiOn = async (page, path, opts = {}) => page.evaluate(async ([q,o]) => {
  const tk = localStorage.getItem('access_token')||'';
  const r = await fetch(q, { ...o, headers: { 'Content-Type':'application/json', Authorization:`Bearer ${tk}` } });
  return r.json();
}, [path, opts]);
const api = (path, opts = {}) => apiOn(p, path, opts);
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1000);
  const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2500);
  const doc0 = (await api(`/api/v1/scenes/${SCENE}`)).data;
  fs.writeFileSync('tests/out/spatial/_scene_backup.json', JSON.stringify(doc0));
  for (let i=0;i<40;i++){ await p.waitForTimeout(1500); const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.()); const ov=await p.locator('text=/加载模型数据/').count(); if (s?.loaded && s?.progress>=100 && ov===0) break; }
  await p.waitForTimeout(1500);

  // ① 底模坐标：Enter 提交后画面必须重绘
  await p.locator('.sp-row--base').click(); await p.waitForTimeout(400);
  if ((await p.evaluate(()=>window.__spDebug)).roomLocked) { await p.locator('.sp-lockbtn').click(); await p.waitForTimeout(300); }
  const orig = (await p.evaluate(()=>window.__spDebug)).roomPos;
  const f0 = await p.evaluate(()=>window.__spViewer.current.getStats().frame);
  const inp = p.locator('.sp-coord input').first();
  await inp.click(); await inp.fill(String(Number(orig[0]) + 1)); await inp.press('Enter');
  await p.waitForTimeout(900);
  const f1 = await p.evaluate(()=>window.__spViewer.current.getStats().frame);
  ok('底模坐标提交 → 画面重绘', f1 - f0 > 0, `Δframe=${f1 - f0}`);
  // 点别的面板（失焦）也能提交：再改一次并点行
  const inp2 = p.locator('.sp-coord input').first();
  await inp2.click(); await inp2.fill(String(Number(orig[0]) + 2));
  await p.locator('.sp-pane-stack .sp-row').nth(1).click(); await p.waitForTimeout(800);
  const afterBlur = (await p.evaluate(()=>window.__spDebug)).roomPos;
  ok('点别处（失焦）也提交', Number(afterBlur?.[0]) === Number(orig[0]) + 2, `${orig?.[0]} → ${afterBlur?.[0]}`);

  // ② 航点数值编辑：选 kf3 → 右栏改 Y → 3D 标记跟动 + 落库
  await p.locator('.sp-tl__kf').nth(2).click(); await p.waitForTimeout(700);
  ok('选中航点 → 右栏出现巡航航点面板', (await p.locator('.sp-panel--r').innerText()).includes('巡航航点'));
  const yInput = p.locator('.sp-panel--r input[aria-label="position-Y"]');
  const wpBefore = await yInput.inputValue();
  await yInput.click(); await yInput.fill(String(Number(wpBefore) + 3)); await yInput.press('Enter');
  await p.waitForTimeout(2500);
  const doc1 = (await api(`/api/v1/scenes/${SCENE}`)).data;
  const id = (await p.evaluate(()=>window.__spDebug)).waypointId;
  const wpDoc = (doc1.cruise.waypoints||[]).find(w=>w.id===id);
  ok('航点 Y 数值 → 写进文档', Math.abs(wpDoc.position[1] - (Number(wpBefore)+3)) < 0.01, `${wpBefore} → ${wpDoc.position[1]}`);

  // ③ 拥挤点位截图
  const tl = await p.locator('.sp-tl').boundingBox();
  if (tl) await p.screenshot({ path: 'tests/out/spatial/S1-crowded-kf.png', clip: tl });
} finally {
  const doc = JSON.parse(fs.readFileSync('tests/out/spatial/_scene_backup.json','utf-8'));
  const body = { name: doc.name, status: doc.status, room: doc.room, instances: doc.instances, cruise: doc.cruise,
    panels: doc.panels ?? [], coverUrl: doc.coverUrl ?? null, panelCullM: doc.panelCullM ?? null, data: doc.data ?? null };
  try { await api(`/api/v1/scenes/${SCENE}`, { method:'PUT', body: JSON.stringify(body) }); }
  catch { const p2 = await ctx.newPage(); await p2.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' }); await p2.waitForTimeout(1500); await apiOn(p2, `/api/v1/scenes/${SCENE}`, { method:'PUT', body: JSON.stringify(body) }); }
  console.log('restored backup');
  await b.close();
}
