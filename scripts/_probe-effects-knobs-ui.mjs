// 后台「视觉特效」档案编辑器 UI 冒烟：分层 tone/colorMix/skelScale 旋钮必须真实可见
import { chromium } from 'playwright';

const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
const fails = [];
const ok = (c, m) => { console.log((c ? '  ✅ ' : '  ❌ ') + m); if (!c) fails.push(m); };

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2200);
const inputs = p.locator('input:not([type=hidden])');
if ((await inputs.count()) >= 2) {
  await inputs.nth(0).fill('admin');
  await inputs.nth(1).fill('Admin123456');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(3000);
}
await p.goto('http://localhost:5173/admin/templates', { waitUntil: 'domcontentloaded' });
const tab = p.locator('.ant-tabs-tab').filter({ hasText: '视觉特效' }).first();
for (let i = 0; i < 30 && !(await tab.count()); i++) await p.waitForTimeout(300);
ok(await tab.count() > 0, '存在「视觉特效」页签');
if (await tab.count()) { await tab.click(); await p.waitForTimeout(2500); }

const row = p.locator('tbody tr').filter({ hasText: '内置默认' }).first();
ok(await row.count() > 0, '档案列表含 default');
const edit = row.getByRole('button', { name: '编辑' }).first();
if (await edit.count()) { await edit.click(); } else { await p.getByRole('button', { name: '编辑' }).first().click(); }
await p.waitForTimeout(1800);
const drawer = p.locator('.ant-drawer-content').first();
const text = await drawer.innerText().catch(() => '');
for (const label of ['骨架亮度', '微尘暖调', '起始亮度', '起始掺色', '上色终点', '终态点径', '终态亮度', '终态掺色']) {
  ok(text.includes(label), `编辑器可见「${label}」`);
}
ok(!text.includes('预留（当前由引擎'), '不再显示“预留”占位说明');
await p.screenshot({ path: 'scripts/_effects-knobs-ui.png' });
console.log(fails.length ? 'RESULT FAIL' : 'RESULT OK');
await b.close();
process.exit(fails.length ? 1 : 0);
