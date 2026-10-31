import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const png = require('pngjs').PNG;
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

async function run(tag, extra) {
  const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
  const url = `http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30${extra}`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i += 1) {
    const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
    if (s && s.done) break;
    await sleep(2000);
  }
  await page.evaluate(() => { window.__wbReveal.setProgress(1); try { window.__wbSkeleton.fastForward(); } catch (e) {} });
  await sleep(2500);
  const fit = await page.evaluate(() => window.__wbFit);
  const file = `D:/HBuilderProjects/web3D/src/web-frontend/test-artifacts/fit-${tag}.png`;
  await page.screenshot({ path: file, timeout: 60000 });
  const buf = await readFile(file);
  const p = png.sync.read(buf);
  let lit = 0;
  for (let i = 0; i < p.data.length; i += 4) if (p.data[i] + p.data[i+1] + p.data[i+2] > 40) lit++;
  console.log(`[${tag}] lit=${(lit / (p.width * p.height) * 100).toFixed(1)}% fit=${JSON.stringify(fit)}`);
  await page.close();
  return lit / (p.width * p.height);
}
const before = await run('before', '&wbfit=0');
const after = await run('after', '');
console.log(`取景前占屏 ${ (before*100).toFixed(1)}% → 取景后 ${(after*100).toFixed(1)}%（提升 ${ (after/Math.max(before,1e-6)).toFixed(1)}×）`);
// showcase 同参（noui）必须不启用
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&noui=true&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1`, { waitUntil: 'domcontentloaded' });
await sleep(3000);
const fitNoui = await page.evaluate(() => window.__wbFit);
console.log('showcase 同参(noui):', JSON.stringify(fitNoui), '（应 installed=false/noui-host）');
await browser.close();
