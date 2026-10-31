/**
 * probe-refine-drain.mjs — 终态细化排空取证（2026-10-14）
 * 假设：终态白雾=粗层大高斯未替换（pendingNow 卡住），真机无此问题。
 * 观察：progress=1 后每 5s 采样 pendingNow/phase + 全程截图三张（0s/30s/60s），
 *       末尾把相机拉到 3×radius 外拍一张「远景参照」。
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'lod-refine');
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1100, height: 640 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&webgl&noui=1', { waitUntil: 'domcontentloaded' });

for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, playing: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.playing) break;
  await page.waitForTimeout(1000);
}
console.log('时间轴到 1.0，开始细化观察');
const shot = async (n) => { const buf = await page.screenshot({ type: 'png' }); writeFileSync(join(OUT, n), buf); };

for (let i = 0; i < 12; i++) {
  const st = await page.evaluate(() => { const f = window.__wbOctreeFx.state(); return { pending: f.pendingNow, count: f.count }; });
  console.log(`${i * 5}s pendingNow=${st.pending} count=${st.count}`);
  if (i === 0) await shot('refine-0s.png');
  if (i === 6) await shot('refine-30s.png');
  if (i === 11) await shot('refine-60s.png');
  await page.waitForTimeout(5000);
}
// 远景参照：3×radius 外俯瞰
const s = await page.evaluate(() => { const f = window.__wbOctreeFx.state(); return { c: f.center, r: f.radius }; });
const c = [s.c[0], s.c[1], s.c[2]], d = s.r * 3;
await page.evaluate(([p, t]) => window.postMessage({ type: 'restore-camera', content: { position: p, target: t } }, '*'),
  [[c[0] + d * 0.5, c[1] + d * 0.35, c[2] + d * 0.85], c]);
await page.waitForTimeout(4000);
await shot('far-overview.png');
console.log('远景已存');
await b.close();
