#!/usr/bin/env node
/** 后台组件页技术档案 UI 冒烟：标签列 / 展开行 / 编辑表单 */
import { chromium } from 'playwright';

const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2500);
const inputs = p.locator('input:not([type=hidden])');
const nIn = await inputs.count();
if (nIn >= 2) {
  await inputs.nth(0).fill('admin');
  await inputs.nth(1).fill('Admin123456');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(3500);
}
await p.goto('http://localhost:5173/admin/templates', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
console.log('url=', p.url());
const body = await p.locator('body').innerText();
console.log('has组件tab=', body.includes('组件'), 'has登录=', body.includes('登录'));

// 点「组件」页签
const tab = p.getByRole('tab', { name: '组件' });
if (await tab.count()) {
  await tab.first().click();
  await p.waitForTimeout(2500);
}
const body2 = await p.locator('body').innerText();
console.log('has标签列=', body2.includes('标签'), 'has技术档案=', body2.includes('技术档案'));

// 展开指定组件行（按行文本精确定位，避免索引错位）
const targetRow = p.locator('tbody tr').filter({ hasText: 'viewer26-l1-l4-stage-spec' }).first();
if (await targetRow.count()) {
  const icon = targetRow.locator('.ant-table-row-expand-icon').first();
  if (await icon.count()) { await icon.click(); await p.waitForTimeout(1200); }
}
const body3 = await p.locator('body').innerText();
console.log('展开后有踩坑记录=', body3.includes('踩坑记录'), '有关键文件=', body3.includes('关键文件'),
  '有升级恢复=', body3.includes('官方升级后如何恢复'), '有优化候选=', body3.includes('优化候选'), '定稿标识=', body3.includes('定稿'));
await p.screenshot({ path: 'scripts/_tech-docs-ui.png', fullPage: false });
console.log('pageerrors=', errs.slice(0, 3));
await b.close();
