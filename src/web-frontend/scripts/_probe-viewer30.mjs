// viewer30 探针（可复现）：分配链 / 揭幕 / 三模式 / modelTransform / ?camera= / 控制台
// 用法：node scripts/_probe-viewer30.mjs ["卡片关键字"]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = process.argv[2] || '金台寺';
const BASE = 'http://127.0.0.1:5173';
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok }); console.log(`  ${ok ? '✅' : '❌'} ${name} — ${detail}`); };

const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

// ---------- A) showcase 分配链 + 揭幕 + 三按钮（父页视角） ----------
const page = await browser.newPage({ viewport: { width: 1300, height: 850 } });
await page.goto(`${BASE}/showcase?engine=iframe30`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForSelector('.showcase-card', { timeout: 90000 });
const card = page.locator('.showcase-card', { hasText: KEY });
check('showcase 列表含卡片', (await card.count()) > 0, KEY);
await card.first().click();
const el = await page.waitForSelector('iframe', { timeout: 90000 });
const src = String(await el.getAttribute('src'));
check('?engine=iframe30 命中 30', /supersplat-viewer30/.test(src), src.match(/\/app\/[^?]+/)?.[0] || src.slice(0, 60));

const f = await el.contentFrame();
let btn = false;
for (let i = 0; i < 90; i += 1) {
  btn = (await page.locator('button[aria-label^="飞行"]').count()) > 0;
  if (btn) break; await sleep(1000);
}
check('父页揭幕（viewer-loaded 打通）', btn, btn ? '三按钮列已出现' : '90s 未出现');

const st = () => f.evaluate(() => {
  const v = window.__viewer30;
  return v ? { loaded: v.state.loaded, prog: Math.round(v.state.progress), mode: v.state.cameraMode, walk: !!v.state.walkAllowed } : null;
});
const s0 = await st();
check('引擎 loaded', !!s0?.loaded, JSON.stringify(s0));

if (btn) {
  await page.locator('button[aria-label^="飞行"]').first().click(); await sleep(1200);
  const s1 = await st();
  await page.locator('button[aria-label^="环绕"]').first().click(); await sleep(1200);
  const s2 = await st();
  check('点「飞行」→ fly', s1?.mode === 'fly', `mode=${s1?.mode}`);
  check('点「环绕」→ orbit', s2?.mode === 'orbit', `mode=${s2?.mode}`);
  // 父页高亮跟随（读 inline 背景，避免 computed 过渡冻结的坑）
  const bg = await page.evaluate(() => Array.from(document.querySelectorAll('button[aria-label^="环绕"],button[aria-label^="飞行"]'))
    .map((b) => `${b.getAttribute('aria-label')}=${b.style.background}`));
  check('父页高亮跟随 orbit', bg.some((s) => s.startsWith('环绕') && s.includes('255, 138, 0')), bg.join(' | '));
}
await page.screenshot({ path: 'tests/out/v30-probe-showcase.png' });
await page.close();

// ---------- A2) 第二个入口 /supersplat-gallery（自动挂 iframe）----------
//   ★ 注意：/gallery 当前是「纯海报卡」（0 个 stream 卡 / 0 iframe），不能用来验证；
//     /supersplat-gallery 才是 3D 画廊（实测 ?engine=iframe30 时自动挂 6 个 viewer30 iframe）。
async function galleryEngines(query) {
  const pg = await browser.newPage({ viewport: { width: 1300, height: 860 } });
  await pg.goto(`${BASE}/supersplat-gallery${query}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  let found = [];
  for (let i = 0; i < 30; i += 1) {
    found = await pg.evaluate(() => Array.from(document.querySelectorAll('iframe'))
      .map((f) => (f.getAttribute('src') || '').match(/\/app\/[^?]+/)?.[0])
      .filter(Boolean));
    if (found.length) break;
    await sleep(1000);
  }
  await pg.close();
  return found;
}
const gal30 = await galleryEngines('?engine=iframe30');
check('第二入口(3D 画廊) ?engine=iframe30 → 30',
  gal30.length > 0 && gal30.every((x) => /viewer30/.test(x)),
  gal30.length ? `${gal30.length} 个 iframe，样本 ${gal30[0]}` : '未挂载 iframe（invalid）');
const galDef = await galleryEngines('');
check('第二入口默认仍 26（不受影响）',
  galDef.length > 0 && galDef.every((x) => /viewer26/.test(x)),
  galDef.length ? `${galDef.length} 个 iframe，样本 ${galDef[0]}` : '未挂载 iframe（invalid）');

// ---------- B) 直连引擎：modelTransform / ?camera= ----------
const p2 = await browser.newPage({ viewport: { width: 1000, height: 640 } });
const errs = [];
p2.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
const CONTENT = '/static-models/converted/%E8%B5%9B%E5%8D%9A%E8%9B%87%E5%A5%B3/meta.json';
const TF = { rotation: [0.5, 0, Math.PI], position: [0, 0.5, 0], scale: 1.1 };
const CAM = { position: [3, 2, 4], angles: [-15, 40, 0], fov: 60 };
const q = new URLSearchParams();
q.set('content', CONTENT);
q.set('modelTransform', JSON.stringify(TF));
q.set('camera', JSON.stringify(CAM));
await p2.goto(`${BASE}/app/supersplat-viewer30/index.html?${q.toString()}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
for (let i = 0; i < 90; i += 1) {
  if (await p2.evaluate(() => !!(window.__viewer30 && window.__viewer30.state.loaded)).catch(() => false)) break;
  await sleep(1000);
}
await sleep(2500);
const applied = await p2.evaluate(() => {
  const v = window.__viewer30;
  if (!v) return { err: 'no handle' };
  const out = {};
  try {
    const g = v.app.root.findComponents('gsplat')[0].entity;
    const q = g.getLocalRotation().getEulerAngles();
    out.rotDeg = [q.x, q.y, q.z].map((n) => +n.toFixed(2));
    const p = g.getLocalPosition();
    out.pos = [p.x, p.y, p.z].map((n) => +n.toFixed(2));
    out.scale = +g.getLocalScale().x.toFixed(2);
  } catch (e) { out.errG = String(e).slice(0, 80); }
  try {
    const c = v.app.root.findComponents('camera')[0].entity;
    const p = c.getPosition();
    out.camPos = [p.x, p.y, p.z].map((n) => +n.toFixed(2));
  } catch (e) { out.errC = String(e).slice(0, 80); }
  return out;
});
const tfOk = applied.rotDeg && Math.abs(applied.rotDeg[0] - 28.65) < 3 && Math.abs(applied.rotDeg[2] - 180) < 3;
check('modelTransform 已应用（splat 实体）', !!tfOk, JSON.stringify(applied));
const camOk = applied.camPos && Math.abs(applied.camPos[0] - CAM.position[0]) < 3;
check('?camera= 已应用（相机实体）', !!camOk, `camPos=${JSON.stringify(applied.camPos)} 期望≈${JSON.stringify(CAM.position)}`);
check('无 pageerror', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
await p2.screenshot({ path: 'tests/out/v30-probe-direct.png' });
await p2.close();

console.log(`\n汇总：${results.filter((r) => r.ok).length}/${results.length} 通过`);
await browser.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
