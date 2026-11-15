// A/B：同一拖拽（120px）下，枢纽 d=1.249（旧）vs d=2.527（对齐后）时
// 模型代表点在屏幕上的漂移（解析投影：方位角/俯仰角 → 像素）
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: '宁夏大学' }).first().click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const frame = await iframeEl.contentFrame();
for (let i = 0; i < 120; i += 1) {
  const s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(2000);
const pose0 = await frame.evaluate(() => {
  const cam = window.__wbCamMgr().camera;
  return { p: [cam.position.x, cam.position.y, cam.position.z], a: [cam.angles.x, cam.angles.y, cam.angles.z], d: cam.distance, fov: cam.fov };
});
const screenPts = () => frame.evaluate(() => {
  const cam = window.__wbCamMgr().camera; const sb = window.__wbSceneBound;
  const c = sb.center, h = sb.halfExtents;
  const pts = [[c.x, c.y, c.z], [c.x + h.x * 0.5, c.y, c.z], [c.x, c.y, c.z + h.z * 0.5]];
  const H = window.innerHeight;
  const pitch = cam.angles.x * Math.PI / 180, yaw = cam.angles.y * Math.PI / 180;
  const f = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const r = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const u = [(-Math.sin(yaw) * -Math.sin(pitch)), Math.cos(pitch), (-Math.cos(yaw) * -Math.sin(pitch))];
  return pts.map((p) => {
    const d = [p[0] - cam.position.x, p[1] - cam.position.y, p[2] - cam.position.z];
    const z = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
    const x = d[0] * r[0] + d[1] * r[1] + d[2] * r[2];
    const y = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
    const k = (H / 2) / Math.tan(cam.fov * Math.PI / 360);
    return [x / z * k, -y / z * k];
  });
});
const setPose = (p) => frame.evaluate((q) => {
  const cm = window.__wbCamMgr(); const cam = cm.camera;
  cam.position.set(q.p[0], q.p[1], q.p[2]); cam.angles.set(q.a[0], q.a[1], q.a[2]); cam.distance = q.d; cm.snap();
}, p);
const setDist = (d) => frame.evaluate((dd) => { const cm = window.__wbCamMgr(); cm.camera.distance = dd; cm.snap(); }, d);
const fr = await iframeEl.boundingBox();
const cx = fr.x + fr.width * 0.45, cy = fr.y + fr.height * 0.55;
const drag = async () => {
  await page.mouse.move(cx, cy); await page.mouse.down();
  for (let k = 1; k <= 10; k += 1) { await page.mouse.move(cx + 12 * k, cy + 3 * k); await sleep(30); }
  await page.mouse.up(); await sleep(1400);
};
const run = async (label, d) => {
  await setPose(pose0);
  if (d && Math.abs(d - pose0.d) > 1e-6) await setDist(d);
  await sleep(700);
  const before = await screenPts();
  await drag();
  const after = await screenPts();
  const moves = before.map((b, i) => Math.hypot(after[i][0] - b[0], after[i][1] - b[1]));
  const cam = await frame.evaluate(() => {
    const c = window.__wbCamMgr().camera;
    return { p: [c.position.x, c.position.y, c.position.z].map((x) => +x.toFixed(3)), a: [c.angles.x, c.angles.y].map((x) => +x.toFixed(2)), d: +c.distance.toFixed(3) };
  });
  console.log(`[${label}] 相机=${JSON.stringify(cam)}`);
  console.log(`  屏幕漂移(px)：中心 ${moves[0].toFixed(0)} | +x半幅 ${moves[1].toFixed(0)} | +z半幅 ${moves[2].toFixed(0)}`);
};
console.log('进场 d=', pose0.d.toFixed(3), ' fov=', pose0.fov);
await run('old-d1249', 1.2494268175654462);
await run('new-d2527', pose0.d);
await browser.close();
