// A/B：官方 viewer 注入同一保存机位后拖拽 120px，与 showcase 的拖拽量级对比
// 注意：官方构建对 LOD meta.json 内容渲不出画面（截图全黑）⇒ 只取数值。
//   实测（宁夏大学）：角度增量与 showcase 逐位一致（-28.01→-32.51 / 0.65→-17.33），
//   相机位移 0.36(d=1.249) vs 0.71(d=2.527) 与轨道半径成正比 ⇒ 控制数学一致。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONTENT = '/static-models/converted/宁夏大学/meta.json';
const POSE = { position: [-1.0388469549123749, 0.8830028518561566, 2.1605985377962593], angles: [-28.012183512307345, 0.6549690977121243, 0], distance: 1.2494268175654462, fov: 75 };
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer/index.html?wb=1&content=${encodeURIComponent(CONTENT)}&noanim=1&noui=1`, { waitUntil: 'domcontentloaded' });
let ok = false;
for (let i = 0; i < 120; i += 1) {
  ok = await page.evaluate(() => !!(window.__viewer && window.__viewer.cameraManager && window.__viewer.cameraManager.camera)).catch(() => false);
  if (ok) break;
  await sleep(1000);
}
console.log('official camera ready:', ok);
const info = () => page.evaluate(() => {
  const cm = window.__viewer.cameraManager; const cam = cm.camera;
  const out = new (cam.position.constructor)(); cam.calcFocusPoint(out);
  const sb = window.__viewer.sceneBound;
  return {
    m: window.__viewer.global.state.cameraMode, d: +cam.distance.toFixed(3),
    p: [cam.position.x, cam.position.y, cam.position.z].map((x) => +x.toFixed(3)),
    a: [cam.angles.x, cam.angles.y].map((x) => +x.toFixed(2)),
    pv: [out.x, out.y, out.z].map((x) => +x.toFixed(3)),
    center: sb && sb.center ? [sb.center.x, sb.center.y, sb.center.z].map((x) => +x.toFixed(3)) : null,
    pvC: sb && sb.center ? +Math.hypot(out.x - sb.center.x, out.y - sb.center.y, out.z - sb.center.z).toFixed(3) : null,
  };
});
// 等场景加载
for (let i = 0; i < 120; i += 1) {
  const loaded = await page.evaluate(() => {
    const st = window.__viewer && window.__viewer.global && window.__viewer.global.state;
    return !!(st && st.loaded);
  }).catch(() => false);
  if (loaded) break;
  await sleep(1000);
}
await sleep(2500);
await page.evaluate((pose) => {
  const cm = window.__viewer.cameraManager; const g = window.__viewer.global;
  cm.camera.position.set(...pose.position);
  cm.camera.angles.set(...pose.angles);
  cm.camera.distance = pose.distance;
  cm.camera.fov = pose.fov;
  g.state.cameraMode = 'orbit';
  cm.snap();
}, POSE);
await sleep(900);
console.log('注入后:', JSON.stringify(await info()));
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/tests/out/official-pose-entry.png' });
const canvas = await page.locator('#application-canvas').boundingBox();
const cx = canvas.x + canvas.width * 0.45, cy = canvas.y + canvas.height * 0.55;
await page.mouse.move(cx, cy); await page.mouse.down();
for (let k = 1; k <= 10; k += 1) { await page.mouse.move(cx + 12 * k, cy + 3 * k); await sleep(30); }
await page.mouse.up();
await sleep(1300);
console.log('拖拽后:', JSON.stringify(await info()));
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/tests/out/official-pose-drag.png' });
await browser.close();
