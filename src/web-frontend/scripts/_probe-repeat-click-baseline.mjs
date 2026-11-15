// 判据校验：「重复点环绕有 0.067 扰动」到底是按钮扰动，还是拖拽后的阻尼尾巴？
// 做法：同一模型同一拖拽，A 组不点按钮空闲同样时长，B 组按 3 次「环绕」，比 Δ。
//   判据：A≈B ⇒ 按钮零扰动（差异来自惯性衰减）；B≫A ⇒ 按钮确实扰动。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = process.argv[2] || 'meta浙江科技';
const BASE = 'http://127.0.0.1:5173';

const POSE = `(() => {
  const fwd = (pitchDeg, yawDeg) => {
    const cp = Math.cos(pitchDeg * Math.PI / 180), sp = Math.sin(pitchDeg * Math.PI / 180);
    const cy = Math.cos(yawDeg * Math.PI / 180), sy = Math.sin(yawDeg * Math.PI / 180);
    return [-sy * cp, sp, -cy * cp];
  };
  if (typeof window.__wbCam === 'function') {
    const c = window.__wbCam();
    if (c) return { pos: c.p, fwd: fwd(c.a[0], c.a[1]), dist: c.d, mode: c.mode };
  }
  return null;
})()`;
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const angDeg = (a, b) => Math.acos(Math.max(-1, Math.min(1, a.fwd.reduce((s, v, i) => s + v * b.fwd[i], 0)))) * 180 / Math.PI;
const drift = (a, b) => Math.max(d3(a.pos, b.pos), angDeg(a, b) * 10, Math.abs(a.dist - b.dist));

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
await sleep(1500);
const fr = await iframeEl.boundingBox();
const cx = fr.x + fr.width * 0.42, cy = fr.y + fr.height * 0.5;
const pose = () => frame.evaluate(POSE);
async function drag() {
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy, { steps: 6 });
  await page.mouse.move(cx + 60, cy + 45, { steps: 6 });
  await page.mouse.up();
  await sleep(1400);
}
// 与套件同一套 settle（速率阈值收敛）
const settle = async () => {
  let prev = await pose();
  for (let i = 0; i < 25; i += 1) {
    await sleep(100);
    const cur = await pose();
    if (d3(prev.pos, cur.pos) < 1e-4 && angDeg(prev, cur) < 1e-3 && Math.abs(prev.dist - cur.dist) < 1e-4) return cur;
    prev = cur;
  }
  return prev;
};
const clickOrbit = async () => { await page.locator('button[aria-label^="环绕"]').first().click(); await sleep(1300); };

// A) 空闲组：拖拽 → settle → 空闲 3.9s（等同 3 次点击耗时）
await drag();
const aIdle = await settle();
await sleep(3900);
const bIdle = await settle();
console.log(`A 空闲 3.9s：Δ=${drift(aIdle, bIdle).toFixed(5)}  (Δang=${angDeg(aIdle, bIdle).toFixed(5)}° Δpos=${d3(aIdle.pos, bIdle.pos).toFixed(5)})`);

// B) 点击组：拖拽 → settle → 点 3 次环绕
await drag();
const aClick = await settle();
for (let i = 0; i < 3; i += 1) await clickOrbit();
const bClick = await settle();
console.log(`B 点 3 次环绕：Δ=${drift(aClick, bClick).toFixed(5)}  (Δang=${angDeg(aClick, bClick).toFixed(5)}° Δpos=${d3(aClick.pos, bClick.pos).toFixed(5)})`);

// C) 点击组 + 长等待：完全静止后再点，验证「按钮本身零位移」
await sleep(6000);
const aStill = await settle();
for (let i = 0; i < 3; i += 1) await clickOrbit();
await sleep(600);
const bStill = await pose();
console.log(`C 静止后点 3 次：Δ=${drift(aStill, bStill).toFixed(5)}  (Δang=${angDeg(aStill, bStill).toFixed(5)}° Δpos=${d3(aStill.pos, bStill.pos).toFixed(5)})`);
await browser.close();
