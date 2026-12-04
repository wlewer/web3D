// 雷达卡片左右翻页冒烟：登录后台 → 仪表盘 → 校验页码/条目真的切换、边界禁用、切页签回第 1 页
import { chromium } from 'playwright';

const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
const fail = (m) => { console.log('FAIL', m); };

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2200);
const inputs = p.locator('input:not([type=hidden])');
if ((await inputs.count()) >= 2) {
  await inputs.nth(0).fill('admin');
  await inputs.nth(1).fill('Admin123456');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(3000);
}
await p.goto('http://localhost:5173/admin/', { waitUntil: 'domcontentloaded' });

const card = p.locator('[data-block="radar"]').first();
await card.waitFor({ timeout: 20000 });
const pager = card.locator('[data-block="radar-pager"]');
// 等列表与分页都渲染（最多 20s，后台冷启动时首次请求会重试）
let ready = false;
for (let i = 0; i < 100 && !ready; i++) {
  await p.waitForTimeout(200);
  const t = await pager.innerText().catch(() => '');
  ready = /^\s*\d+\s*\/\s*\d+/.test(t) || /\d+\s*\/\s*\d+/.test(t);
}
if (!ready) { await p.screenshot({ path: 'scripts/_radar-pager-fail.png' }); fail('PAGER_NOT_READY'); await b.close(); process.exit(1); }

const names = async () => card.locator('a[href*="github.com"]').evaluateAll((els) =>
  els.map((e) => (e.getAttribute('href') || '').replace(/^https?:\/\/github\.com\//, '')).filter(Boolean));
const readState = async () => {
  const idx = (await pager.innerText()).match(/(\d+)\s*\/\s*(\d+)/) || [];
  const prev = pager.locator('[data-pager="prev"]');
  const next = pager.locator('[data-pager="next"]');
  return {
    page: +idx[1], pages: +idx[2],
    prevDisabled: await prev.isDisabled(), nextDisabled: await next.isDisabled(),
    count: (await names()).length,
  };
};

const s1 = await readState();
const p1 = await names();
console.log('P1', JSON.stringify(s1), p1[0]);
if (s1.count !== 6) fail(`PAGE_SIZE expected 6 got ${s1.count}`);
if (s1.page !== 1) fail(`expected page 1 got ${s1.page}`);
if (!s1.prevDisabled) fail('prev should be disabled at page 1');

await pager.locator('[data-pager="next"]').click();
await p.waitForTimeout(400);
const s2 = await readState();
const p2 = await names();
console.log('P2', JSON.stringify(s2), p2[0]);
if (s2.page !== 2) fail(`next click expected page 2 got ${s2.page}`);
if (s2.prevDisabled) fail('prev should be enabled at page 2');
if (JSON.stringify(p1) === JSON.stringify(p2)) fail('items did not change on page 2');
if (p1.some((n) => p2.includes(n))) fail('page 2 contains page 1 items');

await pager.locator('[data-pager="prev"]').click();
await p.waitForTimeout(400);
const s3 = await readState();
const p3 = await names();
console.log('P3', JSON.stringify(s3), p3[0]);
if (s3.page !== 1) fail('prev click expected page 1');
if (JSON.stringify(p1) !== JSON.stringify(p3)) fail('prev did not restore page 1 items');

// 跳到末页验证 next 边界
for (let i = 1; i < s1.pages; i++) { await pager.locator('[data-pager="next"]').click(); await p.waitForTimeout(120); }
const s4 = await readState();
const p4 = await names();
console.log('PLAST', JSON.stringify(s4), p4[0]);
if (!s4.nextDisabled) fail('next should be disabled on last page');
if (s4.count < 1 || s4.count > 6) fail(`last page count odd: ${s4.count}`);

// 切页签应回到第 1 页
const tab = card.getByRole('tab', { name: /图片转 3D/ }).first();
if (await tab.count()) {
  await tab.click();
  await p.waitForTimeout(1500);
  let s5 = null;
  for (let i = 0; i < 50 && !s5; i++) {
    await p.waitForTimeout(200);
    const t = await pager.innerText().catch(() => '');
    if (/\d+\s*\/\s*\d+/.test(t) && !(await card.innerText()).includes('加载中')) s5 = await readState();
  }
  console.log('PTAB', JSON.stringify(s5));
  if (!s5 || s5.page !== 1) fail('tab switch did not reset to page 1');
}

// 回到「全部」页签截图（左右按钮可用态）
const allTab = card.getByRole('tab', { name: /^全部/ }).first();
if (await allTab.count()) { await allTab.click(); await p.waitForTimeout(1500); }
await card.screenshot({ path: 'scripts/_radar-pager.png' });
console.log('pageerrors=', errs.slice(0, 3));
console.log('RESULT', errs.length === 0 ? 'OK' : 'CHECK_ERRORS');
await b.close();
