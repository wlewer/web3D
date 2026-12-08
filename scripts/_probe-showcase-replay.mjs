import { chromium } from 'playwright';
/**
 * 验证 /showcase 弹窗里的「重播」入口能重新演 L1→L4（2026-11-23）。
 * 背景：带海报进入默认直接 L4（11-20 裁决），四层演出只留给手动 replay；
 *       noui 全屏原本没有入口 ⇒ 新加 postMessage {type:'wb:replay'} + 弹窗按钮。
 */
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card = p.locator('.showcase-card').first();
for (let i = 0; i < 20 && !(await card.count()); i++) { await p.mouse.wheel(0, 2500); await p.waitForTimeout(600); }
await card.click();
let f = null;
for (let i = 0; i < 150 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
console.log('iframe =', !!f);
// 等首个内容帧（replay 未出画面会自动排队，但等一等更接近真实）
await p.waitForTimeout(6000);
const btn = p.locator('.sg-modal-engine-btn').filter({ hasText: '重播' }).first();
const hasBtn = !!(await btn.count());
console.log('replay btn =', hasBtn);
if (!hasBtn) { console.log('FAIL 无重播入口'); await b.close(); process.exit(1); }
const before = await f.evaluate(() => document.body.className).catch(() => '');
await btn.click();
const seen = new Set();
let last = '';
for (let i = 0; i < 44; i++) {
  await p.waitForTimeout(500);
  const cls = await f.evaluate(() => document.body.className).catch(() => '');
  for (const m of (cls || '').match(/wb-l\d/g) || []) seen.add(m);
  last = cls;
  if (i % 8 === 0) console.log(((i + 1) * 0.5).toFixed(0) + 's', cls);
  if (seen.has('L1') && seen.has('L4')) break;
}
console.log('before =', JSON.stringify(before), '| seen =', [...seen].join(',') || '(none)', '| last =', JSON.stringify(last));
console.log('errors =', JSON.stringify(errs.slice(0, 3)));
const pass = seen.has('wb-l1') && seen.has('wb-l4');
console.log(pass ? 'PASS 重播能演 L1→L4' : 'FAIL 重播未触发四层');
await p.screenshot({ path: 'scripts/_sc-replay.png' });
await b.close();
process.exit(pass ? 0 : 1);
