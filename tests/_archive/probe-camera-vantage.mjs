/**
 * probe-camera-vantage.mjs — 机位因果实证（2026-10-14）
 * 假设：LOD 终态「白雾/发暗」= autoFit 机位扎树冠（前景近景大高斯糊满镜头）。
 * 验证：用 viewer 自带 restore-camera 协议把相机移到 4 个方位（同距离同高度），
 * 若某方位画面立刻写实清晰（≈sog 参照）⇒ 机位是观感主因，渲染路径无罪。
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'lod-vantage');
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1100, height: 640 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&webgl&noui=1', { waitUntil: 'domcontentloaded' });

// 等 bounds + 数据基本到位
let ctr = null, rad = 0;
for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { c: f.center, r: f.radius, p: f.progress } : null; });
  if (s && s.c && s.r > 0) { ctr = s.c; rad = s.r; if (s.p >= 0.99) break; }
  await page.waitForTimeout(1000);
}
ctr = [ctr[0], ctr[1], ctr[2]];   // CDP 传回可能是类数组对象，归一成数组
console.log('bounds center=', ctr.map((v) => +v.toFixed(1)).join(','), 'radius=', +rad.toFixed(1));
await page.waitForTimeout(20000);   // 让终态数据基本到齐再开始方位采样

const d = rad * 1.1;
for (const deg of [0, 90, 180, 270, 315]) {
  const a = (deg * Math.PI) / 180;
  const pos = [ctr[0] + Math.sin(a) * d, ctr[1] + rad * 0.15, ctr[2] + Math.cos(a) * d];
  await page.evaluate(([p, t]) => {
    window.postMessage({ type: 'restore-camera', content: { position: p, target: t } }, '*');
  }, [pos, ctr]);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(OUT, `vantage-${deg}.png`) });
  console.log(`vantage-${deg}.png 已存 (pos=${pos.map((v) => +v.toFixed(0)).join(',')})`);
}
await b.close();
