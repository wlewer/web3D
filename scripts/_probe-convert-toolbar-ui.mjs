// 转换记录页顶部布局：单行卡片 + 设置列同排；不得再有「空表头条」
import { chromium } from 'playwright';

const fails = [];
const ok = (c, m, extra = '') => { console.log((c ? '  ✅ ' : '  ❌ ') + m + (extra ? ' · ' + extra : '')); if (!c) fails.push(m); };

const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1536, height: 900 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2200);
const inputs = p.locator('input:not([type=hidden])');
if ((await inputs.count()) >= 2) {
  await inputs.nth(0).fill('admin');
  await inputs.nth(1).fill('Admin123456');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(3000);
}
await p.goto('http://localhost:5173/admin/settings/model-convert', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);

const title = p.getByRole('button', { name: /选择文件/ }).first();
const settings = p.getByRole('button', { name: /设置列/ }).first();
const serial = p.getByRole('button', { name: /串行防溢出|并行模式/ }).first();
const head = p.locator('.ant-table-thead').first();
await title.waitFor({ timeout: 15000 });
ok(await settings.count() > 0, '存在「设置列」');
ok(await serial.count() > 0, '存在「串行防溢出」');

const tb = await title.boundingBox();
const sb = await settings.boundingBox();
const rb = await serial.boundingBox();
const hb = await head.boundingBox();
const cy = (x) => x.y + x.height / 2;
ok(tb && sb && Math.abs(cy(tb) - cy(sb)) <= 12, '「设置列」与操作区同一行', tb && sb ? `Δy=${Math.abs(cy(tb) - cy(sb)).toFixed(1)}px` : '');
ok(tb && rb && Math.abs(cy(tb) - cy(rb)) <= 12, '「串行防溢出」与操作区同一行（不再折到第二行）', tb && rb ? `Δy=${Math.abs(cy(tb) - cy(rb)).toFixed(1)}px` : '');

// 卡片下边界 → 表头：应只有 ~10px 间距（旧布局这里会多一条 ~40px 空表头条）
const cardBox = await title.evaluate((el) => {
  let n = el;
  while (n && getComputedStyle(n).borderTopWidth === '0px') n = n.parentElement;
  const r = n.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, height: r.height };
});
ok(cardBox && hb && (hb.y - cardBox.bottom) <= 24, '卡片与表头之间无空表头条',
  cardBox && hb ? `gap=${Math.round(hb.y - cardBox.bottom)}px cardH=${Math.round(cardBox.height)}px` : '');

const lodBtn = p.getByRole('button', { name: /LOD 转换参数/ }).first();
ok(await lodBtn.count() > 0, 'LOD 参数收为图标按钮');
const cardText = await title.evaluate((el) => {
  let n = el;
  while (n && getComputedStyle(n).borderTopWidth === '0px') n = n.parentElement;
  return n ? n.textContent || '' : '';
});
ok(!cardText.includes('转换记录'), '顶部已去掉「转换记录」标题文案', cardText.slice(0, 40));
await p.screenshot({ path: 'scripts/_convert-toolbar.png' });
console.log('pageerrors=', errs.slice(0, 3));
console.log(fails.length ? 'RESULT FAIL: ' + fails.join(' | ') : 'RESULT OK');
await b.close();
process.exit(fails.length ? 1 : 0);
