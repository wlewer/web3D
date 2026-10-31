/**
 * probe-shrink-diag-1017.mjs —— 诚品生活童装店「萎缩一团」根因对照取证
 * 假设：DB 保存镜头（distance=1.29，position 在包围盒内部）是旧坐标系遗留，
 *       重转换后模型跨度 ±2.6~2.9 → 相机在点云内部 → 画面=近处巨斑小簇。
 * 对照：A=DB保存镜头（复刻 showcase 行为） B=bbox 固化镜头（fallback 口径）
 * 输出：tests/out/shrink-diag-1017/{A-saved-cam.png, B-bbox-cam.png, console.log}
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join('d:', 'HBuilderProjects', 'web3D', 'tests', 'out', 'shrink-diag-1017');
mkdirSync(OUT, { recursive: true });
const CONTENT = '/static-models/converted/%E8%AF%9A%E5%93%81%E7%94%9F%E6%B4%BB%E7%AB%A5%E8%A3%85%E5%BA%97/meta.json';

// DB camera_params（models_3d.id=6b09feb4，2026-10-17 读取）
const savedCam = {
  position: [-2.02851918327419, 0.275041572972193, 1.291221320172065],
  angles: [-12.241404249681835, -30.880535952223862, 0],
  distance: 1.2863840290747408, fov: 75, mode: 'orbit',
};

// bbox 固化相机（showcase fallbackCamera 同口径，probe-ply-shrink-e2e CAM=1 逻辑）
const meta = await fetch(`http://127.0.0.1:5173${CONTENT}`).then(r => r.json());
const mn = meta.means.mins, mx = meta.means.maxs;
const c = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
const half = Math.hypot((mx[0] - mn[0]) / 2, (mx[1] - mn[1]) / 2, (mx[2] - mn[2]) / 2);
const dist = half / Math.sin(55 / 2 * Math.PI / 180);
const dir = [2, 1, 2], dl = Math.hypot(...dir);
const pos = [c[0] + dir[0] / dl * dist, c[1] + dir[1] / dl * dist, c[2] + dir[2] / dl * dist];
const dx = pos[0] - c[0], dy = pos[1] - c[1], dz = pos[2] - c[2];
const dd = Math.hypot(dx, dy, dz) || 1;
const bboxCam = {
  position: pos,
  angles: [Math.asin(-dy / dd) * 180 / Math.PI, Math.atan2(dx, dz) * 180 / Math.PI, 0],
  distance: dd, fov: 55,
};
console.log('savedCam.distance =', savedCam.distance.toFixed(3), ' bboxCam.distance =', bboxCam.distance.toFixed(3));
console.log('savedCam 在包围盒内:', savedCam.position.every((v, i) => v >= mn[i] && v <= mx[i]));

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const lines = [];
async function shoot(name, cam) {
  const page = await b.newPage({ viewport: { width: 1100, height: 700 } });
  page.on('console', (msg) => {
    const t = `[${msg.type()}] ${msg.text()}`;
    if (/camera|error|GSplat|Sog|wb:/i.test(t)) lines.push(`[${name}] ${t.slice(0, 160)}`);
  });
  const q = new URLSearchParams({
    content: CONTENT, webgl: '', noui: '1', noanim: '1',
    camera: JSON.stringify(cam),
  });
  await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?${q.toString()}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(25000);
  writeFileSync(join(OUT, `${name}.png`), await page.screenshot({ type: 'png', timeout: 15000 }));
  console.log(`[${name}] 截图完成`);
  await page.close();
}
await shoot('A-saved-cam', savedCam);
await shoot('B-bbox-cam', bboxCam);
writeFileSync(join(OUT, 'console.log'), lines.join('\n'));
await b.close();
console.log('ALL DONE →', OUT);
