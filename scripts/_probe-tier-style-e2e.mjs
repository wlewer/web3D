// 分层锚点 E2E：?wbprofile 注入测试档案 → 断言 m38 已应用 + m15/m27 运行时相位真的用档案值
// 用法：node scripts/_probe-tier-style-e2e.mjs [场景名]
import { chromium } from 'playwright';
import fs from 'node:fs';

const SCENE = process.argv[2] || '雅鹿展台';
const PROFILE = './_e2e-profile.json';
const JSON_PATH = 'D:/HBuilderProjects/web3D/backend/static/supersplat-viewer26/_e2e-profile.json';
const fails = [];
const ok = (cond, msg, extra = '') => { console.log((cond ? '  ✅ ' : '  ❌ ') + msg + (extra ? ' · ' + extra : '')); if (!cond) fails.push(msg); };

const PROFILE_JSON = {
  schema: 'wb-effects/v1',
  id: 'e2e-tier-style@1',
  name: 'E2E 分层锚点',
  durations: { presets: [8, 15, 30] },
  tiers: [
    { key: 'L1', grade: 'grayscale(1)', tone: 0.7, colorMix: 0.0 },
    { key: 'L2', grade: 'sepia(0.5)', tone: 0.2, colorMix: 0.1 },
    { key: 'L3', grade: 'saturate(1.6)', colorMix: 0.8 },
    { key: 'L4', grade: 'contrast(1.1)', tone: 1.0, colorMix: 1.0, skelScale: 1.0 },
  ],
};
fs.writeFileSync(JSON_PATH, JSON.stringify(PROFILE_JSON, null, 2), 'utf8');

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
// 与验收脚本同口径：8s 档，避免四层演出拖太久
await ctx.addInitScript(() => { try { localStorage.setItem('wb:fxdur', '8'); } catch (e) { } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => { const s = String(e); if (!/renderNextFrame/.test(s)) errs.push(s.slice(0, 160)); });

await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 14 && !card; i++) {
  const hit = p.locator('.showcase-card').filter({ hasText: SCENE }).first();
  if (await hit.count().catch(() => 0)) card = hit;
  else { await p.mouse.wheel(0, 3000); await p.waitForTimeout(800); }
}
const die = async (m) => { try { fs.unlinkSync(JSON_PATH); } catch (e) { } console.log(m); await b.close(); process.exit(2); };
if (!card) await die('FAIL NO_CARD');
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) await die('FAIL NO_FRAME');

const baseUrl = await f.evaluate(() => location.href);
console.log('viewer=', baseUrl.slice(0, 120));

const waitApplied = async (fr) => {
  for (let i = 0; i < 200; i++) {
    const st = await fr.evaluate(() => (window.__wbEffects && window.__wbEffects.state) ? window.__wbEffects.state() : null).catch(() => null);
    if (st && st.applied) return st;
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
};
const phase = (fr) => fr.evaluate(() => window.__wbPhase || null).catch(() => null);
const engineState = (fr) => fr.evaluate(() => ({
  oc: window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null,
  ocActive: !!(window.__wbOctreeFx && window.__wbOctreeFx.active),   // getter 不在 state() 拷贝里
  sk: window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null,
})).catch(() => null);
const tierStyleOf = (st) => (st && st.tierStyle) || {};

// ===== 用例 1：强制演出（?wbentry=1），验证 L1/L2 锚点真的进相位 =====
const url1 = baseUrl + (baseUrl.includes('?') ? '&' : '?') + 'wbentry=1&wbprofile=' + encodeURIComponent(PROFILE);
await f.goto(url1).catch(() => { });
await p.waitForTimeout(1200);
f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || f;

const app1 = await waitApplied(f);
ok(!!app1, 'm38 已应用 URL 档案');
ok(!!app1 && app1.source === 'url', '档案来源 = url', app1 && app1.source);
const ts = (app1 && app1.tierStyles) || {};
ok(ts.L1 && Math.abs(ts.L1.tone - 0.7) < 1e-6 && Math.abs(ts.L1.colorMix) < 1e-6, 'm38 分发 L1 tone=0.7/colorMix=0', JSON.stringify(ts.L1));
ok(ts.L2 && Math.abs(ts.L2.tone - 0.2) < 1e-6 && Math.abs(ts.L2.colorMix - 0.1) < 1e-6, 'm38 分发 L2 tone=0.2/colorMix=0.1', JSON.stringify(ts.L2));
ok(ts.L4 && Math.abs(ts.L4.skelScale - 1.0) < 1e-6, 'm38 分发 L4 skelScale=1.0', JSON.stringify(ts.L4));

// 等待路线自报（octree 激活 = LOD；m15 相位推进 = quad）——冷启动时 1s 内可能都没就绪
let es1 = null, lod = false, routeKnown = false;
for (let i = 0; i < 160 && !routeKnown; i++) {
  es1 = await engineState(f);
  if (es1 && es1.ocActive === true) { lod = true; routeKnown = true; break; }
  if (es1 && es1.sk && es1.sk.installed && es1.sk.count > 0 && es1.sk.phase && es1.sk.phase !== 'idle' && es1.sk.phase !== 'off') {
    lod = false; routeKnown = true; break;
  }
  const ph0 = await phase(f);
  if (ph0 && ['L1', 'L2', 'L3', 'L4'].includes(ph0.phase)) { lod = false; routeKnown = true; break; }
  await p.waitForTimeout(250);
}
ok(routeKnown, '路线已判定', (lod ? 'LOD' : 'quad') + (es1 ? (' ocActive=' + !!es1.ocActive + ' oc.count=' + ((es1.oc && es1.oc.count) || 0) + ' sk.count=' + ((es1.sk && es1.sk.count) || 0) + ' sk.phase=' + ((es1.sk && es1.sk.phase) || '-') + ' oc={' + (es1.oc ? ('inst=' + es1.oc.installed + ',patched=' + es1.oc.patched + ',rend=' + es1.oc.renderers + ',reason=' + (es1.oc.reason || '') + ',err=' + (es1.oc.error || '')) : '-') + '}') : ''));
if (lod) {
  console.log('route= LOD');
  const snap = tierStyleOf(es1.oc);
  ok(Math.abs((snap.L1 || {}).tone - 0.7) < 1e-6, 'm27 收到 L1.tone=0.7', JSON.stringify(snap.L1));
  const setP = async (v) => { await f.evaluate((x) => { window.__wbOctreeFx.setProgress(x); }, v); await p.waitForTimeout(500); const st = await f.evaluate(() => window.__wbOctreeFx.state()); return st; };
  let st = await setP(0.1);
  ok(st.phase === 'L1' && Math.abs(st.tone - 0.7) < 0.02 && Math.abs(st.colorMix) < 0.02, 'LOD L1 相位用档案值', `ph=${st.phase} tone=${st.tone} cm=${st.colorMix}`);
  st = await setP(0.5);
  // 与 m27 同式反算期望值（锚点 L2.tone=0.2 / L2.colorMix=0.1 → L3.colorMix=0.8）
  const f2 = (0.5 - 0.35) / 0.65;
  const expTone = 0.2 + 0.8 * Math.pow(f2, 1.5);
  const expCm = 0.1 + (0.8 - 0.1) * (f2 / 0.6);
  ok(st.phase === 'L2' && Math.abs(st.tone - expTone) < 0.02 && Math.abs(st.colorMix - expCm) < 0.02,
    'LOD L2 相位按档案锚点插值', `tone=${st.tone.toFixed(3)}≈${expTone.toFixed(3)} cm=${st.colorMix.toFixed(3)}≈${expCm.toFixed(3)}`);
  st = await setP(0.8);
  ok(st.phase === 'L3' && st.colorMix >= 0.8 && st.colorMix <= 0.88, 'LOD L3 上色终点≈0.8', `tone=${st.tone.toFixed(3)} cm=${st.colorMix.toFixed(3)}`);
  st = await setP(1);
  ok(st.phase === 'L4' && Math.abs(st.tone - 1) < 1e-6 && Math.abs(st.colorMix - 1) < 1e-6 && Math.abs(st.skelScale - 1.0) < 1e-6, 'LOD L4 终态用档案值', `tone=${st.tone} cm=${st.colorMix} skel=${st.skelScale}`);
} else {
  console.log('route= quad');
  const snap = tierStyleOf(es1.sk);
  ok(Math.abs((snap.L2 || {}).tone - 0.2) < 1e-6, 'm15 收到 L2.tone=0.2', JSON.stringify(snap.L2));
  // 用 m15 自带 holdAt 把相位钉在指定时间比例（确定性，不受加载/缓存快慢影响）
  let sk0 = null;
  for (let i = 0; i < 160; i++) {
    sk0 = (await engineState(f)).sk;
    if (sk0 && sk0.ready && sk0.l1Ms > 0 && sk0.spanMs > 0) break;
    await p.waitForTimeout(250);
  }
  ok(!!(sk0 && sk0.ready && sk0.l1Ms > 0), 'm15 时间轴已标定');
  const hold = async (v) => {
    const held = await f.evaluate((x) => window.__wbSkeleton.holdAt(x), v).catch(() => false);
    await p.waitForTimeout(400);
    const st = await f.evaluate(() => window.__wbSkeleton.state());
    return { held, st };
  };
  const h1 = await hold(0.05);
  ok(h1.held && h1.st.phase === 'L1' && Math.abs(h1.st.tone - 0.7) < 0.01 && h1.st.colorMix < 0.01,
    'quad L1 相位用档案值', `held=${h1.held} ph=${h1.st.phase} tone=${h1.st.tone.toFixed(3)} cm=${h1.st.colorMix.toFixed(3)}`);
  const frac = (sk0.l1Ms + 0.5 * sk0.spanMs) / (sk0.l1Ms + sk0.spanMs);
  const h2 = await hold(frac);
  const expTone2 = 0.2 + 0.8 * Math.pow(0.5, 1.5);
  const expCm2 = 0.1 + (0.8 - 0.1) * Math.pow(0.5, 1.5);
  ok(h2.held && h2.st.phase === 'L2' && Math.abs(h2.st.tone - expTone2) < 0.02 && Math.abs(h2.st.colorMix - expCm2) < 0.02,
    'quad L2 相位按档案锚点插值', `tone=${h2.st.tone.toFixed(3)}≈${expTone2.toFixed(3)} cm=${h2.st.colorMix.toFixed(3)}≈${expCm2.toFixed(3)}`);
  await f.evaluate(() => window.__wbSkeleton.endHold()).catch(() => { });
}

// ===== 用例 2（quad）：重载为演出模式，等 L4 → skelScale 必须 = 档案值 1.0 =====
if (!lod) {
  const sep = baseUrl.includes('?') ? '&' : '?';
  await f.goto(baseUrl + sep + 'wbprofile=' + encodeURIComponent(PROFILE)).catch(() => { });
  await p.waitForTimeout(1500);
  f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || f;
  const app2 = await waitApplied(f);
  ok(!!app2, '重载后档案已应用');
  let ph4 = null;
  for (let i = 0; i < 480 && !ph4; i++) {
    await p.waitForTimeout(250);
    const cur = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url()));
    if (!cur) continue;
    const ph = await phase(cur);
    if (ph && ph.phase === 'L4' && ph.skelScale != null) ph4 = ph;
  }
  ok(!!ph4 && Math.abs(ph4.skelScale - 1.0) < 1e-6, 'quad L4 终态 skelScale=1.0（档案值）', ph4 ? `tone=${ph4.tone} cm=${ph4.colorMix} skel=${ph4.skelScale}` : 'timeout');
}

console.log('pageerrors=', errs.slice(0, 3));
console.log(fails.length ? 'RESULT FAIL: ' + fails.join(' | ') : 'RESULT OK');
try { fs.unlinkSync(JSON_PATH); console.log('临时档案已删除'); } catch (e) { console.log('清理失败(手动删):', JSON_PATH); }
await b.close();
process.exit(fails.length ? 1 : 0);
