/**
 * probe-sharpness-ab.mjs — 锐度 A/B 组合测试（2026-10-15）
 * ① 70d702d0 lod-meta 默认 vs locklod=1（锁最细层）——分辨「层级选择」假设
 * ② 石头绿植园：单级 SOG(meta.json) vs LOD(lod-meta.json) 同机位——分辨「LOD 格式量化」假设
 * 全部用默认自动相机（auto-fit），同模型间可比。
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 740 } });
const load = async (content, shot, extra = '') => {
  await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=' + encodeURIComponent(content) + '&noui=1' + extra, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 90; i++) {
    const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, count: f.count } : null; }).catch(() => null);
    if (s && s.count > 0 && s.p >= 0.99) break;
    await page.waitForTimeout(1000);
  }
  await page.waitForTimeout(6000);
  writeFileSync('tests/out/real-gpu-patterns/' + shot, await page.screenshot());
  console.log(shot, 'saved');
};
// ① 70d702d0：默认 vs locklod
await load('http://127.0.0.1:5173/static-models/supersplat/70d702d0/lod-meta.json', 'sharp-70d-default.png');
await load('http://127.0.0.1:5173/static-models/supersplat/70d702d0/lod-meta.json', 'sharp-70d-locklod.png', '&locklod=1');
// ② 石头绿植园：单级 SOG vs LOD
await load('http://127.0.0.1:5173/static-models/supersplat/8c77631c/meta.json', 'sharp-garden-sog.png');
await load('http://127.0.0.1:5173/static-models/supersplat/8c77631c/lod-meta.json', 'sharp-garden-lod.png');
await b.close();
