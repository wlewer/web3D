/**
 * #93 附带：单击聚焦（fly-to focus）指向何处 —— 聚焦后视线与「指向内容真值中心」的夹角
 *   内容真值中心 = 碰撞体 gridBounds 中心（与 sceneBound 无血缘，非自证）。
 * 用法：node logs/_probe_focus93.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = 'D:/HBuilderProjects/web3D/logs/_fit93_verify/focus';
fs.mkdirSync(OUT, { recursive: true });
const CS = {
  name: '冰河期哺乳动物展厅',
  dir: '%E5%86%B0%E6%B2%B3%E6%9C%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85',
  camera: { position: [0.9156959454320517, 0.18377952110046158, -2.189399007751799], angles: [-24.27179721080774, 116.82538919161095, 0], distance: 2.659562574247269, fov: 60 },
  contentCenter: [0.4, 1.2, -1.2],
};
const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-angle=d3d11', '--use-gl=angle', '--enable-webgpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
});
const rows = [];
for (const variant of ['off', 'on']) {
  const logs = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('console', (m) => logs.push(m.text()));
  const q = new URLSearchParams();
  q.set('content', `/static-models/converted/${CS.dir}/lod-meta.json`);
  q.set('collision', `/static-models/converted/${CS.dir}/scene.voxel.json`);
  q.set('camera', JSON.stringify(CS.camera));
  q.set('noanim', '1');
  if (variant === 'off') q.set('wbtight', '0');
  await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?${q.toString()}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  for (let i = 0; i < 150; i++) {
    await page.waitForTimeout(1000);
    if (logs.some(l => l.includes('restoreCameraState 完成'))) break;
  }
  await page.waitForTimeout(3000);
  // 单击画面左上 1/4 处 = 聚焦（orbit 中心切到 sceneBound.center，方位按点击方向）
  await page.evaluate(() => window.postMessage({ type: 'fly-to', content: { kind: 'focus', x: 420, y: 300 } }, '*'));
  await page.waitForTimeout(6000);
  const st = await page.evaluate(() => {
    const c = window.__wbCam();
    const sb = window.__wbSceneBound;
    return { p: c.p, a: c.a, d: c.d, mode: c.mode, ctr: [sb.center.x, sb.center.y, sb.center.z] };
  }).catch(() => null);
  const angTo = (s, target) => {
    const pr = s.a[0] * Math.PI / 180, yr = s.a[1] * Math.PI / 180;
    const f = [-Math.cos(pr) * Math.sin(yr), Math.sin(pr), -Math.cos(pr) * Math.cos(yr)];
    const v = [target[0] - s.p[0], target[1] - s.p[1], target[2] - s.p[2]];
    const vl = Math.hypot(...v) || 1, fl = Math.hypot(...f) || 1;
    return +(Math.acos(Math.max(-1, Math.min(1, (f[0] * v[0] + f[1] * v[1] + f[2] * v[2]) / (vl * fl)))) * 180 / Math.PI).toFixed(2);
  };
  rows.push({
    model: CS.name, variant, afterFocus: st,
    angle_to_boxCenter: st ? angTo(st, st.ctr) : null,
    angle_to_contentCenter: st ? angTo(st, CS.contentCenter) : null,
    camToContentCenter: st ? +Math.hypot(st.ctr[0] - CS.contentCenter[0], st.ctr[1] - CS.contentCenter[1], st.ctr[2] - CS.contentCenter[2]).toFixed(2) : null,
  });
  await page.screenshot({ path: `${OUT}/focus_${variant}.png` });
  console.log(JSON.stringify(rows[rows.length - 1], null, 1));
  fs.writeFileSync(`${OUT}/focus93.json`, JSON.stringify(rows, null, 1));
  await page.close();
}
await browser.close();
