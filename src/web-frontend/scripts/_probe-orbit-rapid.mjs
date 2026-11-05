// 环绕「不稳定 / 像飞行」高频拖拽压测取证
// 用法：node scripts/_probe-orbit-rapid.mjs ["卡片关键字"]
//
// 记录：所有 inputEvent（dblclick/navigateTo/frame…）与 cameraMode 变化（带栈），
// 以及每次拖拽后 pivot（相机焦点）漂移、distance 变化。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY = process.argv[2] || '宁夏大学';
const BASE = 'http://127.0.0.1:5173';

const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: KEY }).first().click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const frame = await iframeEl.contentFrame();
for (let i = 0; i < 120; i += 1) {
  const s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(2000);
const fr = await iframeEl.boundingBox();
const cx = fr.x + fr.width * 0.45;
const cy = fr.y + fr.height * 0.55;

await frame.evaluate(() => {
  const g = window.__wbGlobal();
  window.__evLog = [];
  window.__modeLog = [];
  g.events.on('inputEvent', (name, ev) => {
    window.__evLog.push({ t: Math.round(performance.now()), name, stack: String(new Error().stack || '').split('\n').slice(1, 6).join(' | ') });
  });
  g.events.on('cameraMode:changed', (v, p) => {
    window.__modeLog.push({ t: Math.round(performance.now()), v, p, stack: String(new Error().stack || '').split('\n').slice(1, 8).join(' | ') });
  });
});

const pose = async () => frame.evaluate(() => {
  const c = window.__wbCam && window.__wbCam();
  if (!c) return null;
  const [pitch, yaw] = c.a;
  const cp = Math.cos(pitch * Math.PI / 180), sp = Math.sin(pitch * Math.PI / 180);
  const cyw = Math.cos(yaw * Math.PI / 180), syw = Math.sin(yaw * Math.PI / 180);
  const f = [-syw * cp, sp, -cyw * cp];
  const pivot = c.p.map((v, i) => v + f[i] * c.d);
  const sb = window.__wbSceneBound;
  return {
    m: c.mode, d: +c.d.toFixed(4), p: c.p.map((x) => +x.toFixed(3)),
    pivot: pivot.map((x) => +x.toFixed(3)),
    center: sb && sb.center ? [sb.center.x, sb.center.y, sb.center.z].map((x) => +x.toFixed(3)) : null,
  };
});

const dist3 = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : NaN);

// 快速拖拽：不等待收敛，紧接着下一次按下（模拟用户连续甩动）
const dragBurst = async (n, gap) => {
  for (let i = 0; i < n; i += 1) {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let k = 1; k <= 8; k += 1) { await page.mouse.move(cx + 9 * k, cy + 4 * k); await sleep(12); }
    await page.mouse.up();
    await sleep(gap);
  }
  await sleep(1200);
};

console.log(`\n===== 压测：卡片=${KEY} =====`);
console.log('  进场：', await pose());

await page.locator('button[aria-label^="环绕"]').first().click();
await sleep(1300);
const base = await pose();
console.log(`  点环绕后：mode=${base.m} d=${base.d} pivot=${base.pivot} 场景中心=${base.center} pivot距中心=${dist3(base.pivot, base.center).toFixed(3)}`);

for (let round = 1; round <= 3; round += 1) {
  const before = await pose();
  await dragBurst(6, round === 1 ? 60 : 150);
  const after = await pose();
  console.log(`  连续拖拽组#${round}（间隔 ${round === 1 ? 60 : 150}ms×6）：mode ${before.m}→${after.m} `
    + `d ${before.d}→${after.d} pivot漂移=${dist3(before.pivot, after.pivot).toFixed(3)}`);
}

// 慢速拖拽对照（每组都等 1.2s）
for (let i = 1; i <= 3; i += 1) {
  const before = await pose();
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let k = 1; k <= 10; k += 1) { await page.mouse.move(cx + 7 * k, cy + 4 * k); await sleep(20); }
  await page.mouse.up();
  await sleep(1200);
  const after = await pose();
  console.log(`  慢速拖拽#${i}：mode ${before.m}→${after.m} d ${before.d}→${after.d} pivot漂移=${dist3(before.pivot, after.pivot).toFixed(3)}`);
}

const evs = await frame.evaluate(() => window.__evLog);
const modes = await frame.evaluate(() => window.__modeLog);
console.log(`\n----- inputEvent（${evs.length} 条）-----`);
const byName = {};
for (const e of evs) byName[e.name] = (byName[e.name] || 0) + 1;
console.log('  统计：', byName);
for (const e of evs) console.log(`  t=${e.t} ${e.name}\n    ${e.stack}`);
console.log(`\n----- cameraMode:changed（${modes.length} 条）-----`);
for (const e of modes) console.log(`  t=${e.t} ${e.p}→${e.v}\n    ${e.stack}`);

await browser.close();
