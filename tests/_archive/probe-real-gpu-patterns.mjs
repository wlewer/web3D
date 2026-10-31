/**
 * probe-real-gpu-patterns.mjs — 真 GPU 逐图案验收（2026-10-15）
 * 系统 Chrome（真 WebGPU 适配器）+ LOD 内容。每图案：apply(key) → setProgress(0.55)
 * → 截图。radial 应呈中心向外梯度 / ring 同心环 / grid 棋盘 / wave 水平扫 / block 块状。
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'real-gpu-patterns');
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await browser.newPage({ viewport: { width: 900, height: 560 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 90; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, pl: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.pl) break;
  await page.waitForTimeout(1000);
}
const keys = ['radial', 'ring', 'grid', 'wave', 'block', 'sequential'];
for (const key of keys) {
  const r = await page.evaluate((k) => {
    const fx = window.__wbOctreeFx;
    const applied = fx.apply ? fx.apply(k) : false;
    fx.setProgress(0.55);
    const st = fx.state();
    return { applied, mode: st.mode, p: +st.progress.toFixed(2) };
  }, key);
  await page.waitForTimeout(1400);
  writeFileSync(join(OUT, `pat-${key}.png`), await page.screenshot({ type: 'png' }));
  console.log(key, JSON.stringify(r));
}
console.log('done → tests/out/real-gpu-patterns/');
await browser.close();
