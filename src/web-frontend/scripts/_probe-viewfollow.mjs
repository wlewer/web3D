// 视角跟随验证：把相机转向密集盒外的偏移点（模拟用户环绕后注视别处），
// 等 watchdog（≤13s）自动重建 ⇒ stats.center 应移动到新注视点附近。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
// 计算偏移注视点：密集中心 + R*[1, 0, 0]，相机放在其外侧 2.5R 处看向它
const t = await page.evaluate(() => {
  const st = window.__wbStrategiesState();
  const c0 = st.center;
  const R = 343;
  const target = [c0[0] + R, c0[1], c0[2]];
  const pos = [target[0] + R * 1.8, target[1] + R * 0.6, target[2] + R * 1.2];
  window.postMessage({ type: 'restore-camera', content: { position: pos, target } }, '*');
  return { target, before: c0 };
});
console.log('移镜前 center =', JSON.stringify(t.before), '；新注视点 =', JSON.stringify(t.target));
// 等 watchdog：2.5s 周期 + 10s 冷却（首次无冷却）⇒ 最多 ~15s
let after = null;
for (let i = 0; i < 20; i += 1) {
  await sleep(1500);
  after = await page.evaluate(() => window.__wbStrategiesState().center);
  if (after && Math.sqrt((after[0]-t.target[0])**2+(after[1]-t.target[1])**2+(after[2]-t.target[2])**2) < 343*0.35) break;
}
const d = after ? Math.sqrt((after[0]-t.target[0])**2+(after[1]-t.target[1])**2+(after[2]-t.target[2])**2) : -1;
console.log('移镜后 center =', JSON.stringify(after), `；距新注视点 ${d.toFixed(0)}（<120=跟随成功）`);
const ok = Number.isFinite(d) && d < 343 * 0.35;
console.log(ok ? '✅ 中心跟随镜头注视点' : '❌ 未跟随');
await browser.close();
process.exit(ok ? 0 : 1);
