// 用 viewer26 渲染指定模型并截图（Playwright），用于训练历史对照。
// 用法：cd src/web-frontend && node ../../scripts/shot_model.mjs <uid> [outDir]
import { chromium } from 'playwright';

const uid = process.argv[2];
const outDir = process.argv[3] || 'D:/APP-WEB/web3D/shots';
if (!uid) {
  console.error('usage: node shot_model.mjs <uid> [outDir]');
  process.exit(1);
}
const b = await chromium.launch({ args: ['--use-gl=angle', '--enable-gpu'] });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const content = encodeURIComponent(`http://127.0.0.1:8000/static-models/opensplat/${uid}.ply`);
await p.goto(`http://localhost:5173/app/supersplat-viewer26/index.html?content=${content}&brand=Viewer26`, {
  waitUntil: 'networkidle',
  timeout: 120000,
});
await p.waitForTimeout(18000);
await p.screenshot({ path: `${outDir}/view_${uid}.png` });
console.log(`shot ${outDir}/view_${uid}.png`);
await b.close();
