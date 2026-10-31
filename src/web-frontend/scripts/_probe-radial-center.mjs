import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const png = require('pngjs').PNG;
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
const analyze = (file) => {
  const p = png.sync.read(readFileSync(file));
  const W = p.width, H = p.height, cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.15;
  let centerLit = 0, centerTot = 0, allLit = 0;
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
    const i = (y * W + x) * 4;
    const lit = p.data[i] + p.data[i + 1] + p.data[i + 2] > 40;
    if (lit) allLit++;
    const dx = x - cx, dy = y - cy;
    if (dx * dx + dy * dy < R * R) { centerTot++; if (lit) centerLit++; }
  }
  return { centerPct: +(centerLit / Math.max(1, centerTot) * 100).toFixed(1), allPct: +(allLit / ((W / 2) * (H / 2)) * 100).toFixed(1) };
};
import { readFileSync, writeFileSync } from 'node:fs';
const res = {};
for (const strat of ['radial', 'block']) {
  await page.evaluate((s) => { window.__wbStrategiesSetStrategy(s); window.__wbOrderTexRebuild(); window.__wbReveal.setProgress(0.35); try { window.__wbSkeleton.fastForward(); } catch (e) {} }, strat);
  await sleep(1500);
  const f = `D:/HBuilderProjects/web3D/src/web-frontend/test-artifacts/center35-${strat}.png`;
  await page.screenshot({ path: f, timeout: 60000 });
  res[strat] = analyze(f);
  console.log(`[${strat}] 35% 水位：中心区点亮 ${res[strat].centerPct}%（全画面 ${res[strat].allPct}%）`);
}
const ok = res.radial.centerPct > Math.max(20, res.block.centerPct * 2);
console.log(ok ? '✅ radial 中心先亮成立（中心区点亮显著高于 block）' : '❌ 未达标');
await browser.close();
process.exit(ok ? 0 : 1);
