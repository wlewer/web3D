// 基线取证（只读）：无碰撞体模型上，"单击聚焦"的取点深度 vs 真实表面深度。
// 用法：node scripts/_probe-pick-depth.mjs ["卡片关键字"]
//   fast=true  = 单击/双击实际走的路径（跳过 pickSurface，降级 AABB 进入面）
//   fast=false = 官方原版路径（pickSurface 真表面），作为真值
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = process.argv[2] || '赛博蛇女';
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: KEY }).first().click();
const el = await page.waitForSelector('iframe', { timeout: 60000 });
const f = await el.contentFrame();
for (let i = 0; i < 120; i += 1) {
  const s = await f.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(2500);
const box = await el.boundingBox();

const read = () => f.evaluate(() => {
  const c = window.__wbCam();
  return { p: c.p.map((v) => +v.toFixed(3)), a: c.a.map((v) => +v.toFixed(2)), d: +c.d.toFixed(3), mode: c.mode };
});
const pick = (x, y, fast) => f.evaluate(async ({ x, y, fast }) => {
  if (typeof window.__wbPickAt !== 'function') return { err: 'no __wbPickAt' };
  const t0 = performance.now();
  const r = await window.__wbPickAt(x, y, fast);
  const dt = Math.round(performance.now() - t0);
  return r && r.position
    ? { hit: r.position.toArray ? r.position.toArray().map((v) => +v.toFixed(3)) : [r.position.x, r.position.y, r.position.z].map((v) => +v.toFixed(3)), ms: dt }
    : { hit: null, ms: dt };
}, { x, y, fast });

// 选画面中心偏下一点（模型主体）
const cx = box.x + box.width * 0.5;
const cy = box.y + box.height * 0.55;
const before = await read();
console.log('点击前：', JSON.stringify(before));
console.log('屏幕点：', Math.round(cx), Math.round(cy), '（iframe 内局部坐标）');
const localX = cx - box.x;
const localY = cy - box.y;
const fastRes = await pick(localX, localY, true);
const slowRes = await pick(localX, localY, false);
console.log('fast（单击实际路径）：', JSON.stringify(fastRes));
console.log('pickSurface（官方真值）  ：', JSON.stringify(slowRes));

const dist = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : null);
if (fastRes.hit && slowRes.hit) {
  const dFast = dist(before.p, fastRes.hit);
  const dSlow = dist(before.p, slowRes.hit);
  console.log(`真值路径距离=${dSlow?.toFixed(2)}m  快路径距离=${dFast?.toFixed(2)}m  → 偏差=${(dSlow - dFast).toFixed(2)}m（${(dSlow / Math.max(dFast, 1e-6)).toFixed(2)}×）`);
}

// 真实单击一次，看相机轨道半径落到哪
await page.mouse.click(cx, cy);
await sleep(1800);
const after = await read();
console.log('单击后：', JSON.stringify(after), ' → distance 变化', before.d, '→', after.d);
await page.screenshot({ path: 'tests/out/pick-depth-baseline.png' });
await browser.close();
