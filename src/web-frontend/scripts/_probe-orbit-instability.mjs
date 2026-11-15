// 「showcase 环绕不稳定 / 时常变回飞行」行为取证
// 用法：node scripts/_probe-orbit-instability.mjs ["卡片关键字"] [direct|wb]
//
// 目标：捕获拖拽过程中的 cameraMode 变化（含调用栈）与位姿/distance 轨迹，
// 判断是「模式被改写」还是「枢轴/distance 塌陷导致手感像飞行」。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY = process.argv[2] || '宁夏大学';
const MODE = process.argv[3] || 'wb';          // wb | direct
const BASE = 'http://127.0.0.1:5173';

const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript((m) => { try { localStorage.setItem('wb:mode', m); } catch { /* noop */ } }, MODE);
await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
const card = page.locator('.showcase-card', { hasText: KEY }).first();
await card.click();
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

// 在 iframe 内装记录器：模式变化（带调用栈）+ 100ms 位姿采样
await frame.evaluate(() => {
  const g = window.__wbGlobal();
  window.__modeLog = [];
  window.__poseLog = [];
  g.events.on('cameraMode:changed', (v, p) => {
    window.__modeLog.push({
      t: Math.round(performance.now()), v, p,
      gc: g.state.gamingControls,
      stack: String(new Error().stack || '').split('\n').slice(1, 9).join(' | '),
    });
  });
  window.__poseTimer = setInterval(() => {
    const c = window.__wbCam && window.__wbCam();
    if (!c) return;
    window.__poseLog.push({
      t: Math.round(performance.now()), m: c.mode, d: +c.d.toFixed(2),
      p: c.p.map((x) => +x.toFixed(2)),
    });
    if (window.__poseLog.length > 400) window.__poseLog.shift();
  }, 100);
});

const pose = async () => frame.evaluate(() => {
  const c = window.__wbCam && window.__wbCam();
  const g = window.__wbGlobal && window.__wbGlobal();
  return c ? {
    mode: c.mode, d: +c.d.toFixed(3), p: c.p.map((x) => +x.toFixed(3)),
    gc: g ? g.state.gamingControls : null,
    lock: !!document.pointerLockElement,
  } : null;
});

const drag = async (dx, dy, steps = 10) => {
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(cx + (dx * i) / steps, cy + (dy * i) / steps);
    await sleep(16);
  }
  await page.mouse.up();
  await sleep(1100);
};

const step = async (name, fn) => {
  const before = await pose();
  await fn();
  const after = await pose();
  const moved = before && after
    ? Math.hypot(...after.p.map((v, i) => v - before.p[i])).toFixed(2)
    : '?';
  console.log(`  ${name.padEnd(22)} mode ${before?.mode}→${after?.mode} d ${before?.d}→${after?.d} 位移=${moved} gc=${after?.gc} lock=${after?.lock}`);
};

console.log(`\n===== 取证：卡片=${KEY} wb=${MODE} =====`);
console.log(`  进场：`, await pose());

await step('点「环绕」', async () => {
  await page.locator('button[aria-label^="环绕"]').first().click();
  await sleep(1300);
});
for (let i = 1; i <= 4; i += 1) {
  await step(`环绕拖拽#${i}`, () => drag(70, 40));
}
await step('滚轮 -300', async () => { await page.mouse.move(cx, cy); await page.mouse.wheel(0, -300); await sleep(1200); });
await step('滚轮 +300', async () => { await page.mouse.move(cx, cy); await page.mouse.wheel(0, 300); await sleep(1200); });
await step('单击画布', async () => { await page.mouse.click(cx, cy); await sleep(1600); });
await step('双击画布', async () => { await page.mouse.click(cx, cy, { clickCount: 2, delay: 60 }); await sleep(2000); });
await step('按 W（应进 fly）', async () => { await page.keyboard.press('KeyW'); await sleep(1200); });
await step('再点「环绕」', async () => {
  await page.locator('button[aria-label^="环绕"]').first().click();
  await sleep(1300);
});
for (let i = 5; i <= 8; i += 1) {
  await step(`环绕拖拽#${i}`, () => drag(70, 40));
}
await step('拖拽后点「飞行」', async () => {
  await page.locator('button[aria-label^="飞行"]').first().click();
  await sleep(1300);
});
await step('飞行拖拽', () => drag(70, 40));
await step('回「环绕」再拖', async () => {
  await page.locator('button[aria-label^="环绕"]').first().click();
  await sleep(1300);
  await drag(70, 40);
});

// 汇总
const log = await frame.evaluate(() => window.__modeLog);
const poses = await frame.evaluate(() => window.__poseLog);
console.log('\n----- cameraMode:changed 事件（共 ' + log.length + ' 条）-----');
for (const r of log) console.log(`  t=${r.t}ms ${r.p}→${r.v} gc=${r.gc}\n    ${r.stack}`);

// 位姿采样里的模式跳变（每 100ms）
const jumps = [];
for (let i = 1; i < poses.length; i += 1) {
  if (poses[i].m !== poses[i - 1].m) jumps.push(`${poses[i - 1].t}ms ${poses[i - 1].m}→${poses[i].m}`);
}
console.log(`\n----- 位姿采样模式跳变：${jumps.length ? jumps.join('; ') : '无'} -----`);
const dmin = Math.min(...poses.map((x) => x.d));
const dmax = Math.max(...poses.map((x) => x.d));
console.log(`----- distance 范围：${dmin} ~ ${dmax}（采样 ${poses.length} 帧）-----`);

await browser.close();
