/**
 * probe-figure8-1017.mjs —— 类B「时好时坏萎缩」真机取证（修正版）
 * 修正：去掉 swiftshader（WebGPU 在 swiftshader 下起不来 → __wbGlobal 读不到）；
 *       加 ?camera= 解析 / m25-fit 是否启用 / wb 揭幕 的控制台捕获，确认引擎是否自 fit。
 * 目标：诚品生活艺术展（ratio=0.61，镜头合法）。Run1=带保存镜头 Run2=不带镜头(自fit对照)
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join('d:', 'HBuilderProjects', 'web3D', 'tests', 'out', 'figure8-1017');
mkdirSync(OUT, { recursive: true });
const CONTENT = '/static-models/converted/%E8%AF%9A%E5%93%81%E7%94%9F%E6%B4%BB%E8%89%BA%E6%9C%AF%E5%B1%95/meta.json';
const savedCam = {
  position: [1.659655133733958, 1.0736695509373375, 3.9650990470778176],
  angles: [-11.233242307448661, 10.001441868310039, 0],
  distance: 9.65398294632601, fov: 75, mode: 'orbit',
};
const b = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'],
});

async function runCameraTrace(label, cam) {
  const page = await b.newPage({ viewport: { width: 1100, height: 700 } });
  const logs = [];
  page.on('console', (m) => {
    const t = `[${m.type()}] ${m.text()}`;
    if (/camera|fit|wb:|engine|GSplat|Sog/i.test(t)) logs.push(t.slice(0, 200));
  });
  const q = new URLSearchParams({ content: CONTENT, webgl: '', noui: '1', noanim: '1', wb: '1' });
  if (cam) q.set('camera', JSON.stringify(cam));
  await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?${q.toString()}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__wbGlobal?.()?.app?.camera?.camera, null, { timeout: 45000 }).catch(() => logs.push('[warn] __wbGlobal 未就绪'));
  const readPos = () => page.evaluate(() => {
    try {
      const g = window.__wbGlobal?.();
      const cam = g?.app?.camera?.camera;
      if (cam?.entity) { const p = cam.entity.getPosition(); return [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)]; }
      if (g?.camera) { const p = g.camera.getPosition(); return [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)]; }
      return null;
    } catch { return null; }
  });
  const samples = [];
  const T0 = Date.now();
  for (let i = 0; i < 140; i++) {
    const p = await readPos();
    if (p) samples.push({ t: +((Date.now() - T0) / 1000).toFixed(2), pos: p });
    await page.waitForTimeout(250);
  }
  const final = await readPos();
  const target = cam ? cam.position : null;
  let maxDev = 0, devSample = null;
  if (target) for (const s of samples) {
    const d = Math.hypot(s.pos[0] - target[0], s.pos[1] - target[1], s.pos[2] - target[2]);
    if (d > maxDev) { maxDev = d; devSample = s; }
  }
  const dists = samples.map(s => Math.hypot(...s.pos));
  writeFileSync(join(OUT, `${label}.json`), JSON.stringify({ target, final, maxDevFromTarget: target ? +maxDev.toFixed(3) : null, devAt: devSample, distMin: dists.length ? Math.min(...dists).toFixed(2) : null, distMax: dists.length ? Math.max(...dists).toFixed(2) : null, nSamples: samples.length, samples }, null, 1));
  writeFileSync(join(OUT, `${label}.log`), logs.join('\n'));
  console.log(`[${label}] 采样=${samples.length} 目标=${target ? JSON.stringify(target.map(v => +v.toFixed(2))) : '无'} 落定=${final ? JSON.stringify(final.map(v => +v.toFixed(2))) : 'null'} 最大漂移=${target ? maxDev.toFixed(3) : 'n/a'} dist[min/max]=${dists.length ? Math.min(...dists).toFixed(2) + '/' + Math.max(...dists).toFixed(2) : 'n/a'}`);
  console.log('  关键日志:', logs.filter(l => /camera|fit|engine/i.test(l)).slice(0, 6).join(' | '));
  writeFileSync(join(OUT, `${label}.png`), await page.screenshot({ type: 'png', timeout: 15000 }).catch(() => Buffer.alloc(0)));
  await page.close();
}

console.log('=== Run1: 带保存镜头（复刻 showcase 行为） ===');
await runCameraTrace('A-with-saved-cam', savedCam);
console.log('=== Run2: 不带镜头（引擎自 fit 对照） ===');
await runCameraTrace('B-autofit', null);
await b.close();
console.log('DONE →', OUT);
