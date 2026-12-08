// 用户界面无提示验收：机位不一致胶囊 / dev 内存横幅都不得出现（检测可留 console）
import { chromium } from 'playwright';

const SCENE = process.argv[2] || '山西恒山悬空寺';
const fails = [];
const ok = (c, m, extra = '') => { console.log((c ? '  ✅ ' : '  ❌ ') + m + (extra ? ' · ' + extra : '')); if (!c) fails.push(m); };

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 16 && !card; i++) {
  const hit = p.locator('.showcase-card').filter({ hasText: SCENE }).first();
  if (await hit.count().catch(() => 0)) card = hit;
  else { await p.mouse.wheel(0, 3000); await p.waitForTimeout(800); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }

// 等模型稳定 + m36 完成检测（最多 45s）
let st = null;
for (let i = 0; i < 90; i++) {
  await p.waitForTimeout(500);
  st = await f.evaluate(() => (window.__wbViewHint && window.__wbViewHint.state) ? window.__wbViewHint.state() : null).catch(() => null);
  if (st && (st.reason === 'mismatch' || st.reason === 'same-source' || st.hinted)) break;
}
console.log('VIEWHINT_STATE', JSON.stringify(st));

const dom = await f.evaluate(() => {
  const byText = (t) => [...document.querySelectorAll('div,span,button')].some((e) => (e.textContent || '').includes(t));
  return {
    hintEl: !!document.getElementById('wb-view-hint'),
    memBanner: !!document.getElementById('mem-guard-banner'),
    devMemText: byText('立即重载释放内存') || (byText('JS 堆约') && byText('继续涨会被浏览器回收')),
    mismatchText: byText('机位与海报不一致'),
  };
}).catch((e) => ({ err: String(e) }));
console.log('DOM_PROMPTS', JSON.stringify(dom));
ok(dom && dom.hintEl === false && dom.mismatchText === false, '无「机位与海报不一致」提示胶囊');
ok(dom && dom.memBanner === false && dom.devMemText === false, '无 dev 内存横幅/重载按钮');
ok(!!(st && (st.reason === 'mismatch' || st.reason === 'same-source')), '检测链路仍在跑（仅 console 留痕）', st ? `reason=${st.reason} ncc=${st.ncc}` : 'no-state');

await p.screenshot({ path: 'scripts/_no-user-prompts.png' });
console.log('pageerrors=', errs.slice(0, 3));
console.log(fails.length ? 'RESULT FAIL: ' + fails.join(' | ') : 'RESULT OK');
await b.close();
process.exit(fails.length ? 1 : 0);
