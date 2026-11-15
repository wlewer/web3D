// 取证④：PLY 直连 + fullload=1 + budget=16 ⇒ 期待 Splats ≈ 2.85M
import { chromium } from 'playwright';
const BASE = 'http://localhost:8000';
const VIEWER = `${BASE}/app/supersplat-viewer26/index.html`;
const PLY = `${BASE}/static-models/supersplat/c2b21388/output.ply`;
const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`${VIEWER}?content=${encodeURIComponent(PLY)}&ministats=true&fullload=1&budget=16`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(25000);
const txt = await page.evaluate(() => {
  const el = document.querySelector('*');
  return document.body.innerText.split('\n').filter(l => /splat|frame|gpu|vram/i.test(l)).join(' | ');
});
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/outputs/preview-lod-F-ply-fullload.png' });
console.log('[F] stats:', txt);
await browser.close();
