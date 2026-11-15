import { chromium } from 'playwright';
import fs from 'node:fs';
const SCENE = '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const API = 'http://127.0.0.1:8000/api/v1';
const ok = (n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
let token = '';
const api = async (path, opts = {}) => (await (await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type':'application/json', Authorization:`Bearer ${token}`, ...(opts.headers||{}) } })).json());
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
let backup = null;
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1200);
  const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(2000); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  backup = (await api(`/scenes/${SCENE}`)).data;
  fs.writeFileSync('tests/out/spatial/_scene_backup.json', JSON.stringify(backup));

  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`, { waitUntil: 'domcontentloaded' });
  for (let i=0;i<40;i++){ await p.waitForTimeout(1500); const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.()); const ov=await p.locator('text=/加载模型数据/').count(); if (s?.loaded && s?.progress>=100 && ov===0) break; }
  await p.waitForTimeout(1500);

  await p.locator('.sp-row--base').click(); await p.waitForTimeout(400);
  if ((await p.evaluate(()=>window.__spDebug)).roomLocked) { await p.locator('.sp-lockbtn').click(); await p.waitForTimeout(300); }
  const orig = (await p.evaluate(()=>window.__spDebug)).roomPos;
  const f0 = await p.evaluate(()=>window.__spViewer.current.getStats().frame);
  const inp = p.locator('.sp-coord input').first();
  await inp.click(); await inp.fill(String(Number(orig[0]) + 1)); await inp.press('Enter'); await p.waitForTimeout(900);
  const f1 = await p.evaluate(()=>window.__spViewer.current.getStats().frame);
  ok('底模坐标提交 → 画面重绘', f1 - f0 > 0, `Δframe=${f1-f0}`);
  const inp2 = p.locator('.sp-coord input').first();
  await inp2.click(); await inp2.fill(String(Number(orig[0]) + 2));
  await p.locator('.sp-pane-stack .sp-row').nth(1).click(); await p.waitForTimeout(800);
  ok('点别处（失焦）也提交', Number((await p.evaluate(()=>window.__spDebug)).roomPos?.[0]) === Number(orig[0]) + 2);

  await p.locator('.sp-tl__kf').nth(2).click(); await p.waitForTimeout(700);
  ok('选中航点 → 右栏出现巡航航点面板', (await p.locator('.sp-panel--r').innerText()).includes('巡航航点'));
  const yIn = p.locator('.sp-panel--r input[aria-label="position-Y"]');
  const y0 = await yIn.inputValue();
  await yIn.click(); await yIn.fill(String(Number(y0) + 3)); await yIn.press('Enter');
  await p.waitForTimeout(2600);
  const id = (await p.evaluate(()=>window.__spDebug)).waypointId;
  const doc1 = (await api(`/scenes/${SCENE}`)).data;
  const wp = (doc1.cruise.waypoints||[]).find(w=>w.id===id);
  ok('航点 Y 数值 → 写进文档', Math.abs(wp.position[1] - (Number(y0)+3)) < 0.01, `${y0} → ${wp.position[1]}`);
  const tl = await p.locator('.sp-tl').boundingBox();
  if (tl) await p.screenshot({ path: 'tests/out/spatial/S1-crowded-kf.png', clip: tl });
} finally {
  if (backup) {
    const d = backup;
    await api(`/scenes/${SCENE}`, { method:'PUT', body: JSON.stringify({ name:d.name,status:d.status,room:d.room,instances:d.instances,cruise:d.cruise,panels:d.panels??[],coverUrl:d.coverUrl??null,panelCullM:d.panelCullM??null,data:d.data??null }) });
    console.log('restored backup');
  }
  await b.close();
}
