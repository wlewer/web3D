// 取证：父页四层颗粒 overlay 的 cameraHint 是否解析成功（决定它与引擎机位是否同源）
// 用法：SCENE=雅鹿展台 node scripts/_probe-overlay-hint.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
p.on('console', (m) => {
  const t = m.text();
  if (/overlay|镜头|hint|cameraHint|savedCam/i.test(t)) console.log('LOG', t.slice(0, 220));
});
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 16 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForTimeout(15000);
const info = await p.evaluate(() => {
  const hosts = Array.from(document.querySelectorAll('div')).filter((d) => d.style && d.style.zIndex === '35');
  return { z35: hosts.length, children: hosts.map((h) => h.childElementCount) };
});
console.log('Z35', JSON.stringify(info));
await b.close();
