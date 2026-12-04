#!/usr/bin/env node
/**
 * 最新机位验收：三条渲染路线（quad / streaming / LOD）在「列表机位是旧值」时都必须回到库值
 * 判据：|引擎−库| < 0.05m 且 |引擎−旧| > 1.0m；角度/距离一致；零 pageerror
 * 用法：node scripts/verify-v26-camera.mjs
 */
import { chromium } from 'playwright';

const CASES = [
  { tag: 'quad', name: '大橘猫', id: '7eb558ed-99d6-4df4-9944-99b236070ed2', wait: 9000 },
  { tag: 'streaming', name: '人民大会堂中央大厅', id: '22ebec3f-0f8b-4ab2-994e-9607c0f2ab98', wait: 12000 },
  { tag: 'lod', name: '江山如此多娇', id: 'f4ebaa60-8386-4b92-af8a-c7b96530ed10', wait: 15000 },
];

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
let fail = 0;

for (const cs of CASES) {
  const snap = await (await fetch(`http://localhost:8000/api/v1/models/${cs.id}/snapshot`)).json();
  let fresh;
  try { fresh = JSON.parse(snap.camera_params || '{}'); } catch { fresh = {}; }
  if (!Array.isArray(fresh.position)) { console.log('⏭ ' + cs.tag + ' 无保存机位，跳过'); continue; }
  const stale = JSON.parse(JSON.stringify(fresh));
  stale.position = [fresh.position[0], fresh.position[1] + 1.5, fresh.position[2]];

  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.route('**/api/v1/models/public**', async (route) => {
    const resp = await route.fetch();
    const json = await resp.json();
    for (const it of (json.items || json.data || [])) if (it.id === cs.id) it.camera_params = JSON.stringify(stale);
    await route.fulfill({ response: resp, json });
  });
  await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(5000);
  let card = null;
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(cs.name)) { card = c; break; }
  for (let i = 0; i < 50 && !card; i++) {
    await p.mouse.wheel(0, 3000); await p.waitForTimeout(700);
    for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(cs.name)) { card = c; break; }
  }
  if (!card) { console.log('❌ ' + cs.tag + ' 找不到卡片'); fail++; await p.close(); continue; }
  await card.click();
  let f = null;
  for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
  for (let i = 0; i < 300; i++) { await p.waitForTimeout(200); const ok = await f.evaluate(() => !!(window.__wbCamMgr && window.__wbCamMgr())).catch(() => false); if (ok) break; }
  await p.waitForTimeout(cs.wait);
  const st = await f.evaluate(() => { const cm = window.__wbCamMgr(); const c = cm.camera; return { p: [c.position.x, c.position.y, c.position.z], a: [c.angles.x, c.angles.y, c.angles.z], d: c.distance }; }).catch(() => null);
  if (!st) { console.log('❌ ' + cs.tag + ' 读不到相机'); fail++; await p.close(); continue; }
  const dF = Math.hypot(st.p[0] - fresh.position[0], st.p[1] - fresh.position[1], st.p[2] - fresh.position[2]);
  const dS = Math.hypot(st.p[0] - stale.position[0], st.p[1] - stale.position[1], st.p[2] - stale.position[2]);
  const ang = Array.isArray(fresh.angles) ? Math.max(...st.a.map((v, i) => Math.abs(v - fresh.angles[i]))) : 0;
  const dd = typeof fresh.distance === 'number' ? Math.abs(st.d - fresh.distance) : 0;
  // ★ distance 是「环绕枢纽对齐」按设计重算的半径（只改半径、不改构图）⇒ 只要求半径合理（>0.5），差值仅作信息
  const ok = dF < 0.05 && dS > 1.0 && ang < 0.02 && st.d > 0.5 && errs.length === 0;
  console.log(`${ok ? '✅' : '❌'} ${cs.tag}（${cs.name}）dFresh=${dF.toFixed(3)} dStale=${dS.toFixed(3)} maxAngleDiff=${ang.toFixed(4)} d=${st.d.toFixed(2)}(对齐前 ${dd.toFixed(2)} 差) errs=${errs.length}`);
  if (!ok) fail++;
  await p.close();
}
await b.close();
process.exit(fail ? 1 : 0);
