// 取证②：验证修法——fullload=1 vs content=output.ply 直连
import { chromium } from 'playwright';

const MODEL = 'c2b21388';
const BASE = 'http://localhost:8000';
const VIEWER = `${BASE}/app/supersplat-viewer26/index.html`;
const LOD = `${BASE}/static-models/supersplat/${MODEL}/lod-meta.json`;
const PLY = `${BASE}/static-models/supersplat/${MODEL}/output.ply`;

const variants = [
  { tag: 'C-fullload', qs: `content=${encodeURIComponent(LOD)}&ministats=true&fullload=1` },
  { tag: 'D-ply-direct', qs: `content=${encodeURIComponent(PLY)}&ministats=true` },
];

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

for (const v of variants) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${VIEWER}?${v.qs}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(25000);
  const diag = await page.evaluate(() => {
    const stats = document.body.innerText.match(/Splats\s*[\d.,万]+/i);
    return {
      statsText: stats ? stats[0] : null,
      phase: window.__wbPhase ? window.__wbPhase.phase : null,
    };
  });
  const shot = `D:/HBuilderProjects/web3D/outputs/preview-lod-${v.tag}.png`;
  await page.screenshot({ path: shot });
  console.log(`[${v.tag}]`, JSON.stringify(diag), `shot=${shot}`);
  await page.close();
}
await browser.close();
console.log('DONE');
