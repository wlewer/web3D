/** 巡航编辑：Shift+拖 航点是否改高度；结束后按备份 JSON 原样恢复 */
import { chromium } from 'playwright';
import fs from 'node:fs';
const SCENE = '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const api = async (path, opts = {}) => p.evaluate(async ([q, o]) => {
  const t = localStorage.getItem('access_token') || '';
  const r = await fetch(q, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` } });
  return r.json();
}, [path, opts]);
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1000);
  const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  const doc0 = (await api(`/api/v1/scenes/${SCENE}`)).data;
  fs.writeFileSync('tests/out/spatial/_scene_backup.json', JSON.stringify(doc0));
  const wpBefore = JSON.parse(JSON.stringify(doc0.cruise.waypoints));

  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`, { waitUntil: 'domcontentloaded' });
  for (let i=0;i<40;i++){ await p.waitForTimeout(1500); const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.()); const ov=await p.locator('text=/加载模型数据/').count(); if (s?.loaded && s?.progress>=100 && ov===0) break; }
  await p.waitForTimeout(1500);
  await p.locator('.sp-tool[aria-label*="巡航编辑"]').click();
  await p.waitForTimeout(600);
  console.log('tool', (await p.evaluate(()=>window.__spDebug)).tool);
  let m = null;
  for (let k = 0; k < 5 && !m; k += 1) {
    await p.locator('.sp-tl__kf').nth(k).click(); await p.waitForTimeout(1600);
    m = await p.evaluate(() => {
    const v=window.__spViewer?.current; const cam=v?.getCamera?.(); const g=v?.getScene?.()?.getObjectByName?.('cruise-waypoints');
    if (!g||!cam) return null;
    const r=document.querySelector('.sp-viewport canvas').getBoundingClientRect();
    const lp=document.querySelector('.sp-panel--l').getBoundingClientRect();
    const rp=document.querySelector('.sp-panel--r').getBoundingClientRect();
    for (const o of g.children.filter(x=>x.userData?.wpId)) { const v3=o.position.clone().project(cam);
      const x=r.left+(v3.x*0.5+0.5)*r.width, y=r.top+(-v3.y*0.5+0.5)*r.height;
      if (v3.z<1 && x>lp.right+20 && x<rp.left-20 && y>r.top+20 && y<r.bottom-20) return {x,y,id:o.userData.wpId}; }
    return null;
    });
  }
  console.log('marker', m);
  if (m) {
    await p.keyboard.down('Shift');
    await p.mouse.move(m.x, m.y); await p.mouse.down();
    await p.mouse.move(m.x, m.y - 60, { steps: 10 });
    await p.mouse.up();
    await p.keyboard.up('Shift');
    await p.waitForTimeout(2600);
  }
  const doc1 = (await api(`/api/v1/scenes/${SCENE}`)).data;
  const changed = JSON.stringify(doc1.cruise.waypoints) !== JSON.stringify(wpBefore);
  const pickY = (ws, id) => (ws.find(w=>w.id===id)?.position || [])[1];
  console.log('shift-drag changed?', changed, 'y', pickY(wpBefore, m?.id), '→', pickY(doc1.cruise.waypoints, m?.id));
} finally {
  // 原样恢复（只回写文档字段）
  const doc = JSON.parse(fs.readFileSync('tests/out/spatial/_scene_backup.json', 'utf-8'));
  await api(`/api/v1/scenes/${SCENE}`, { method: 'PUT', body: JSON.stringify({
    name: doc.name, status: doc.status, room: doc.room, instances: doc.instances, cruise: doc.cruise,
    panels: doc.panels ?? [], coverUrl: doc.coverUrl ?? null, panelCullM: doc.panelCullM ?? null, data: doc.data ?? null,
  }) });
  console.log('restored');
  await b.close();
}
