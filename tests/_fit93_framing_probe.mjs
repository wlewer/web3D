/**
 * #93 产品通道决定性取证：保存镜头恢复 + 「环绕枢纽对齐模型中心」用的取景盒
 *   等待真就绪标记（[engine] ✅ restoreCameraState 完成 / 🎯 环绕枢纽对齐），
 *   再量：枢纽对齐前后 distance、对齐后轨道焦点与内容真值(碰撞体地面/相机)的关系、
 *   拖拽 90° 后模型是否仍在画面中心（截图 + 视线与「内容中心方向」夹角）。
 * 用法：node logs/_probe_pivot93.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = 'D:/HBuilderProjects/web3D/logs/_fit93_verify/pivot';
fs.mkdirSync(OUT, { recursive: true });

const CASES = [
  {
    name: '冰河期哺乳动物展厅',
    dir: '%E5%86%B0%E6%B2%B3%E6%9C%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85',
    camera: { position: [0.9156959454320517, 0.18377952110046158, -2.189399007751799], angles: [-24.27179721080774, 116.82538919161095, 0], distance: 2.659562574247269, fov: 60 },
    // 碰撞体真值：grid_span [7.2,4.0,26.4]，地面 y≈0.045，相机列 floor_y 0.4
    contentHint: { floorY: 0.045, span: [7.2, 4.0, 26.4] },
    contentCenter: [0.4, 1.2, -1.2],
  },
  {
    name: '2026年丽水世界摄影',
    dir: '2026%E5%B9%B4%E4%B8%BD%E6%B0%B4%E4%B8%96%E7%95%8C%E6%91%84%E5%BD%B1',
    camera: { position: [-14.54073301615108, 2.6669806458258867, -29.03275482383799], angles: [-10.614267074993146, 4.739466513122515, 0], distance: 3.3763636324302753, fov: 60 },
    contentHint: { floorY: 2.262, span: [32.8, 8.8, 66.4] },
    contentCenter: [-5.2, 1.2, -23.6],
  },
];

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-angle=d3d11', '--use-gl=angle', '--enable-webgpu', '--enable-unsafe-swiftshader',
    '--no-sandbox', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
});
const results = [];

for (const cs of CASES) {
  for (const variant of ['off', 'on']) {
    const logs = [];
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('console', (m) => logs.push(m.text()));
    page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
    const q = new URLSearchParams();
    q.set('content', `/static-models/converted/${cs.dir}/lod-meta.json`);
    q.set('collision', `/static-models/converted/${cs.dir}/scene.voxel.json`);
    q.set('camera', JSON.stringify(cs.camera));
    q.set('noanim', '1');
    if (variant === 'off') q.set('wbtight', '0');
    await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?${q.toString()}`, { waitUntil: 'domcontentloaded', timeout: 120000 });

    // 等 restoreCameraState + 枢纽对齐日志出现（真就绪），最长 150s
    let readyAt = -1;
    for (let i = 0; i < 150; i++) {
      await page.waitForTimeout(1000);
      if (logs.some(l => l.includes('restoreCameraState 完成') || l.includes('config.camera 为 null') || l.includes('瞬态坏位'))) { readyAt = i; break; }
    }
    await page.waitForTimeout(4000);
    const pivotLog = logs.filter(l => l.includes('环绕枢纽对齐') || l.includes('restoreCameraState') || l.includes('瞬态坏位') || l.includes('[wb:fit] LOD'));
    const st = await page.evaluate(() => {
      const c = window.__wbCam();
      const sb = window.__wbSceneBound;
      const he = sb.halfExtents, mn = sb.getMin(), mx = sb.getMax();
      return {
        cam: { p: c.p, a: c.a, d: +c.d.toFixed(3), mode: c.mode },
        sbCenter: [+sb.center.x.toFixed(2), +sb.center.y.toFixed(2), +sb.center.z.toFixed(2)],
        sbExt: [+(mx.x - mn.x).toFixed(2), +(mx.y - mn.y).toFixed(2), +(mx.z - mn.z).toFixed(2)],
        HL: +Math.hypot(he.x, he.y, he.z).toFixed(2),
        tight: window.__wbFitTight || null,
      };
    }).catch(() => null);

    // 相机状态（位置 + 欧拉角 + **独立内容中心**）：内容中心取自碰撞体 gridBounds
    // （由真实高斯点云体素化而来，与 sceneBound 无血缘 ⇒ 偏离角不是自证）
    const ang = () => page.evaluate((cc) => {
      const c = window.__wbCam();
      return { p: c.p, a: c.a, d: c.d, ctr: cc };
    }, cs.contentCenter).catch(() => null);

    const before = await ang();
    // 水平拖拽 260px（≈ 官方 0.3°/px ⇒ 78°）
    await page.mouse.move(720, 450);
    await page.mouse.down();
    for (let i = 1; i <= 13; i++) await page.mouse.move(720 + i * 20, 450, { steps: 1 });
    await page.mouse.up();
    await page.waitForTimeout(3500);
    const after = await ang();
    await page.screenshot({ path: `${OUT}/${cs.name}_orbit90_${variant}.png` });

    // 偏离角：相机在轨道球面上，计算「相机→内容中心」与「相机视线」夹角
    const offAngle = (s) => {
      if (!s) return null;
      const [pitch, yaw] = s.a;
      const pr = pitch * Math.PI / 180, yr = yaw * Math.PI / 180;
      // PlayCanvas 相机前向（欧拉 X=pitch, Y=yaw，局部 -Z 前向）：
      //   f = (−cos p·sin y, sin p, −cos p·cos y)
      const fx = -Math.cos(pr) * Math.sin(yr), fy = Math.sin(pr), fz = -Math.cos(pr) * Math.cos(yr);
      const vx = s.ctr[0] - s.p[0], vy = s.ctr[1] - s.p[1], vz = s.ctr[2] - s.p[2];
      const vl = Math.hypot(vx, vy, vz) || 1;
      const dot = (fx * vx + fy * vy + fz * vz) / (vl * Math.hypot(fx, fy, fz));
      return +(Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI).toFixed(2);
    };
    const focusDist = (s) => s ? +Math.hypot(s.ctr[0] - s.p[0], s.ctr[1] - s.p[1], s.ctr[2] - s.p[2]).toFixed(2) : null;

    const row = {
      model: cs.name, variant, readyAtSec: readyAt,
      pivotLogs: pivotLog,
      camAfterRestore: st && st.cam, sbCenter: st && st.sbCenter, sbExt: st && st.sbExt, HL: st && st.HL,
      tight: st && st.tight,
      savedCamPos: cs.camera.position,
      restoreErr: st ? +Math.hypot(st.cam.p[0] - cs.camera.position[0], st.cam.p[1] - cs.camera.position[1], st.cam.p[2] - cs.camera.position[2]).toFixed(3) : null,
      offAngle_beforeDrag: offAngle(before), offAngle_afterDrag: offAngle(after),
      camToContentCenter: focusDist(before),
      boxCenter_minus_content: st ? +Math.hypot(st.sbCenter[0] - cs.contentCenter[0], st.sbCenter[1] - cs.contentCenter[1], st.sbCenter[2] - cs.contentCenter[2]).toFixed(2) : null,
      orbit_d_after: after && +after.d.toFixed(3),
    };
    results.push(row);
    console.log(`\n### ${cs.name} [${variant}]`);
    console.log(JSON.stringify(row, null, 1));
    fs.writeFileSync(`${OUT}/pivot93.json`, JSON.stringify(results, null, 1));
    await page.close();
  }
}
await browser.close();
