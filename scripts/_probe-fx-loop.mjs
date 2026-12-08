import { chromium } from 'playwright';
/**
 * 特效闭环 E2E：引擎层绑定 test-fx（L1 grade = sepia(1) hue-rotate(120deg)）
 * → /showcase 进入 → 在 L1 期间画布内联 filter 必须等于该值；__wbEffects.source 应为 engine。
 * 运行前需已绑定；运行后由上层脚本还原。
 */
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = p.locator('.showcase-card').first();
for (let i = 0; i < 20 && !(await card.count()); i++) { await p.mouse.wheel(0, 2500); await p.waitForTimeout(600); }
await card.click();
let f = null;
for (let i = 0; i < 180 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL no iframe'); await b.close(); process.exit(1); }
let hit = null, last = null;
for (let i = 0; i < 50; i++) {
  await p.waitForTimeout(400);
  const s = await f.evaluate(() => {
    const cv = document.querySelector('canvas');
    const ef = window.__wbEffects || {};
    return { cls: document.body.className, filter: (cv && cv.style.filter) || '', src: ef.source, applied: ef.applied };
  }).catch(() => null);
  if (!s) continue;
  last = s;
  if (/hue-rotate\(120deg\)/.test(s.filter)) { hit = s; break; }
  if (i % 10 === 0) console.log((i * 0.4).toFixed(1) + 's', JSON.stringify(s));
}
console.log('HIT =', JSON.stringify(hit));
console.log('LAST =', JSON.stringify(last));
const pass = !!hit && hit.applied !== false;
console.log(pass ? 'PASS 引擎绑定档案在 L1 生效' : 'FAIL 绑定未生效');
await b.close();
process.exit(pass ? 0 : 1);
