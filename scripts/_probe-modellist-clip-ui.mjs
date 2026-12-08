import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2500);
const ins = p.locator('input:not([type=hidden])');
if (await ins.count() >= 2) {
  await ins.nth(0).fill('admin'); await ins.nth(1).fill('Admin123456');
  await p.keyboard.press('Enter'); await p.waitForTimeout(3200);
}
await p.goto('http://localhost:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3000);
const search = p.locator('input[placeholder*="搜索"]').first();
await search.fill('某厂车间');
await p.keyboard.press('Enter');
await p.waitForTimeout(2000);
await p.keyboard.press('Escape');
const row = p.locator('tr', { hasText: '某厂车间' }).first();
const ops = row.locator('td').last().locator('button');
console.log('ops buttons=', await ops.count());
await ops.nth(0).click({ timeout: 6000 }).catch(() => {});
await p.waitForTimeout(3000);
let body = await p.locator('body').innerText();
const tab = p.getByRole('tab', { name: /碰撞体/ }).first();
if (await tab.count()) { await tab.click({ timeout: 5000 }).catch(() => {}); await p.waitForTimeout(1500); body = await p.locator('body').innerText(); }
console.log('has水平范围=', body.includes('水平范围'), '| has自动主区域=', body.includes('自动主区域'), '| has轻量方案=', body.includes('轻量方案'), '| has主区域=', /主区域\s*\d/.test(body));
const nums = await p.locator('.ant-input-number-input').evaluateAll((els) => els.map((e) => e.value).slice(0, 8));
console.log('numbers=', JSON.stringify(nums), '| checkedSwitches=', await p.locator('.ant-switch-checked').count());

// 单独打开「生成碰撞体」确认弹窗：验证上次参数是否回填（0.3 / 轻量方案开）
await p.keyboard.press('Escape');
await p.waitForTimeout(1000);
await ops.nth(3).click({ timeout: 5000 }).catch(() => {});
await p.waitForTimeout(2000);
const b2 = await p.locator('body').innerText();
const nums2 = await p.locator('.ant-input-number-input').evaluateAll((els) => els.map((e) => e.value).slice(0, 8));
console.log('genModal=', b2.includes('生成碰撞体'), '| numbers2=', JSON.stringify(nums2),
  '| checked2=', await p.locator('.ant-modal-content .ant-switch-checked').count());
await p.screenshot({ path: 'scripts/_ui-modellist-collision.png' });
console.log('pageerrors=', errs.slice(0, 3));
await b.close();
