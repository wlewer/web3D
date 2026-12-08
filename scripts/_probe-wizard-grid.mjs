// 上传向导第 2 步世界网格：真实打开向导 → 预览大场景 → 旋转工具 → 校验网格覆盖
import { chromium } from 'playwright';

const NAME = process.argv[2] || '车八岭自然保护区';
const fails = [];
const ok = (c, m, extra = '') => { console.log((c ? '  ✅ ' : '  ❌ ') + m + (extra ? ' · ' + extra : '')); if (!c) fails.push(m); };

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 } });
// 注入一条草稿（仅当队列为空时）；只在本次临时浏览器生效
await ctx.addInitScript((d) => {
  try {
    const K = 'web3d:upload-wizard-drafts:v1';
    if (!localStorage.getItem(K)) localStorage.setItem(K, JSON.stringify([d]));
  } catch (e) { /* ignore */ }
}, {
  id: '5da11e9a-ce5e-4482-a990-d5441fde4c8e', name: NAME, description: '', category: 'other',
  transform: null, posterSaved: false,
  modelUrl: '/static-models/ztx/11/19-25/22/%E8%BD%A6%E5%85%AB%E5%B2%AD%E8%87%AA%E7%84%B6%E4%BF%9D%E6%8A%A4%E5%8C%BA.sog',
  savedAt: Date.now(),
});
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2200);
const inputs = p.locator('input:not([type=hidden])');
if ((await inputs.count()) >= 2) {
  await inputs.nth(0).fill('admin');
  await inputs.nth(1).fill('Admin123456');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(3200);
}
await p.goto('http://localhost:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);

const openBtn = p.getByRole('button', { name: /上传模型|继续上传/ }).first();
if (!(await openBtn.count())) { console.log('FAIL NO_OPEN_BTN'); await b.close(); process.exit(2); }
await openBtn.click();
await p.waitForTimeout(2500);
const dlg = p.locator('.ant-modal-content').first();

// 有“继续处理这些模型”入口 ⇒ 直接进预览步
const go = dlg.getByRole('button', { name: /继续处理这些模型/ }).first();
if (await go.count()) { await go.click(); await p.waitForTimeout(2500); }
let body = await dlg.innerText().catch(() => '');
console.log('modal_head=', body.slice(0, 180).replace(/\n/g, ' | '));

const next = dlg.getByRole('button', { name: /继续下一步|上传 .*个并继续/ }).first();
if (await next.count()) { await next.click(); await p.waitForTimeout(2000); }

// 第 2 步：队列里能看到目标就点它（草稿项通常已是当前项）
const q = dlg.locator('div').filter({ hasText: NAME }).last();
if (await q.count()) { await q.click().catch(() => { }); await p.waitForTimeout(800); }
body = await dlg.innerText().catch(() => '');
console.log('preview_has_name=', body.includes(NAME), 'head=', body.slice(0, 120).replace(/\n/g, ' | '));
const loadingSeen = /模型下载中|模型解码中/.test(body);
console.log('loading_overlay_seen=', loadingSeen);

// 点旋转工具（父页会 postMessage wb:grid）
const rot = dlg.locator('button[data-tool="rotate"]').first();
ok(await rot.count() > 0, '已进入第 2 步（存在旋转工具）');
if (await rot.count()) { await rot.click(); await p.waitForTimeout(1000); }

let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
ok(!!f, '预览 iframe 已加载');
if (f) {
  let gi = null, defaultSeen = null;
  for (let i = 0; i < 300 && !gi; i++) {
    await p.waitForTimeout(250);
    const cur = await f.evaluate(() => window.__wbGridInfo || null).catch(() => null);
    if (cur && cur.footprint > 0) gi = cur;
    else if (cur) defaultSeen = cur;
  }
  ok(!!gi, '包围盒就绪后网格已按真实足印重建' + (defaultSeen ? '（先见默认网格 footprint=0）' : ''), gi ? JSON.stringify(gi) : 'timeout');
  ok(gi && gi.extent >= gi.footprint, '网格外圈完整覆盖模型足印', gi ? `extent=${gi.extent} footprint=${gi.footprint} unit=${gi.unit}` : '');
}
const endBody = await dlg.innerText().catch(() => '');
ok(loadingSeen, '首帧前显示真实下载/解码进度（非纯黑干等）');
ok(!/模型下载中|模型解码中/.test(endBody), '首帧到达后加载遮罩已撤（不长期盖住模型）');
await p.screenshot({ path: 'scripts/_wizard-grid-big.png' });
console.log('pageerrors=', errs.slice(0, 3));
console.log(fails.length ? 'RESULT FAIL: ' + fails.join(' | ') : 'RESULT OK');
await b.close();
process.exit(fails.length ? 1 : 0);
