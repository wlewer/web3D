// 取证③：PLY 直连 + budget 放开，验证全量渲染
import { chromium } from 'playwright';
const BASE = 'http://localhost:8000';
const VIEWER = `${BASE}/app/supersplat-viewer26/index.html`;
const PLY = `${BASE}/static-models/supersplat/c2b21388/output.ply`;
const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`${VIEWER}?content=${encodeURIComponent(PLY)}&ministats=true&budget=16`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(25000);
const txt = await page.evaluate(() => document.body.innerText.slice(-400));
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/outputs/preview-lod-E-ply-budget.png' });
console.log('[E-ply-budget16] stats:', txt.replace(/\n+/g, ' | '));
await browser.close();
