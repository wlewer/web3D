// 中心先亮验证 v2：有色像素（排除灰白雾）+ 比值法（35% 占 100% 的比例，中心盘内）
import { createRequire } from 'node:module';
import { readFile, writeFile, readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const png = require('pngjs').PNG;
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
const colored = (file) => {
  const p = png.sync.read(readFileSync(file));
  const W = p.width, H = p.height, cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.18;
  let c35 = 0, cTot = 0;
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
    const i = (y * W + x) * 4;
    const sat = Math.max(p.data[i], p.data[i + 1], p.data[i + 2]) - Math.min(p.data[i], p.data[i + 1], p.data[i + 2]);
    const lum = p.data[i] + p.data[i + 1] + p.data[i + 2];
    const isColored = sat > 25 && lum > 45;
    const dx = x - cx, dy = y - cy;
    if (dx * dx + dy * dy < R * R) { cTot++; if (isColored) c35++; }
  }
  return c35 / Math.max(1, cTot);
};
const ratio = {};
for (const strat of ['radial', 'block']) {
  await page.evaluate((s) => { window.__wbStrategiesSetStrategy(s); window.__wbOrderTexRebuild(); }, strat);
  const shot = async (lv) => {
    await page.evaluate((v) => { window.__wbReveal.setProgress(v); try { window.__wbSkeleton.fastForward(); } catch (e) {} }, lv);
    await sleep(1400);
    const f = `D:/HBuilderProjects/web3D/src/web-frontend/test-artifacts/center2-${strat}-${lv}.png`;
    await page.screenshot({ path: f, timeout: 60000 });
    return f;
  };
  const f35 = await shot(0.35), f100 = await shot(1);
  ratio[strat] = +(colored(f35) / Math.max(1e-6, colored(f100))).toFixed(3);
  console.log(`[${strat}] 中心盘有色像素 35%/100% 比值 = ${ratio[strat]}`);
}
const ok = ratio.radial > 0.7 && ratio.radial > ratio.block * 1.5;
console.log(ok ? `✅ 中心先亮成立：radial=${ratio.radial} >> block=${ratio.block}` : `❌ 未达标 radial=${ratio.radial} block=${ratio.block}`);
await browser.close();
process.exit(ok ? 0 : 1);
