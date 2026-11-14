/**
 * UI 架构库 · 运行时取证（单脚本、单次运行）
 * --------------------------------------------------------------------------
 * 运行：node tests/verify_ui_architecture.mjs
 * 前置：前端 dev 5173 在线；后端 8000 在线（菜单由 DB 提供）。
 * 产物：tests/data/ui-architecture/*.png + 控制台断言。
 *
 * 覆盖：菜单同级入口 / 8 页签 / 终端视角过滤 / 组件样板真实渲染 /
 *       全局快捷键抽屉 / 现有模板库页面回归（不受影响）。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5173';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/ui-architecture';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, ok, info = '') {
  results.push({ name, ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${info ? `  (${info})` : ''}`);
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });

// 页签只认 tab 按钮本身：页面内「终端差异矩阵」表格也含有这些词，用整块 innerText 会误判
const tabLabels = (page) => page.locator('.uia-tabs .ant-tabs-tab').allInnerTexts();
const clickTab = (page, label) => page.locator('.uia-tabs .ant-tabs-tab')
  .filter({ hasText: label }).first().click();

async function loginIfNeeded(page) {
  // 登录表单由 SPA 异步渲染，先等它出现再操作（过早判断会误以为「无需登录」）
  await page.waitForTimeout(1500);
  if (!(await page.locator('#login_password').count())) return;
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  // 点按钮比 Enter 稳（React 事件绑定完成后才生效）
  await page.locator('button').filter({ hasText: /登\s*录/ }).first().click();
  await page.waitForFunction(
    () => !window.location.pathname.includes('/login'),
    { timeout: 25000 },
  ).catch(() => {});
  await page.waitForTimeout(1000);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

try {
  // ── A. 登录 + 打开 UI 架构库 ──
  await page.goto(`${BASE}/admin/ui-architecture`, { waitUntil: 'domcontentloaded', timeout: 40000 });
  await loginIfNeeded(page);
  await page.waitForTimeout(2500);
  await page.goto(`${BASE}/admin/ui-architecture`, { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForSelector('.uia-page', { timeout: 25000 });
  await page.waitForTimeout(1200);

  check('A1 页面正常渲染（.uia-page 存在）', await page.locator('.uia-page').count() === 1);
  check('A2 标题为「UI 架构库」', (await page.locator('.uia-page h4').first().textContent())?.includes('UI 架构库'));
  const tabsAll = await page.locator('.uia-tabs .ant-tabs-tab').count();
  check('A3 全部视角 8 个页签', tabsAll === 8, `实际 ${tabsAll}`);
  check('A4 决策卡网格已渲染', await page.locator('.uia-decision').count() >= 5,
    `${await page.locator('.uia-decision').count()} 张`);
  check('A5 终端差异矩阵已渲染', await page.locator('.uia-matrix-wrap .ant-table').count() === 1);
  // 菜单分组默认折叠，先展开「引擎管理」再核对同级关系
  const sider = page.locator('.ant-layout-sider');
  if (!(await sider.innerText()).includes('UI 架构库')) {
    await sider.locator('.ant-menu-submenu-title').filter({ hasText: '引擎管理' }).first().click().catch(() => {});
    await page.waitForTimeout(700);
  }
  const siderTxt = await sider.innerText();
  check('A6 侧边栏出现「UI 架构库」同级菜单', siderTxt.includes('UI 架构库'));
  check('A7 与「模板库」同级同组', siderTxt.includes('模板库') && siderTxt.includes('UI 架构库'));
  await shot(page, '01-overview-all');

  // ── B. 终端视角切换（后端）──
  await page.locator('.uia-toolbar').getByText('后端', { exact: true }).click();
  await page.waitForTimeout(700);
  const tabsBackend = await page.locator('.uia-tabs .ant-tabs-tab').count();
  check('B1 后端视角页签收敛为 5 个', tabsBackend === 5, `实际 ${tabsBackend}`);
  const tabText = (await tabLabels(page)).join('|');
  check('B2 后端视角含「接口契约」', tabText.includes('接口契约'));
  check('B3 后端视角不含「组件样板 / 手机端」', !tabText.includes('组件样板') && !tabText.includes('手机端'), tabText);
  await clickTab(page, '接口契约');
  await page.waitForTimeout(600);
  check('B4 接口契约表有数据', await page.locator('.ant-table-row').count() >= 5,
    `${await page.locator('.ant-table-row').count()} 行`);
  await shot(page, '02-backend-contract');

  // ── C. 手机端视角 ──
  await page.locator('.uia-toolbar').getByText('手机端 H5', { exact: true }).click();
  await page.waitForTimeout(600);
  await clickTab(page, '手机端 H5');
  await page.waitForTimeout(500);
  check('C1 移动端规范表有数据', await page.locator('.ant-table-row').count() >= 6,
    `${await page.locator('.ant-table-row').count()} 行`);
  await shot(page, '03-mobile-rules');

  // ── D. 组件样板（URL 深链直达）──
  await page.goto(`${BASE}/admin/ui-architecture?terminal=admin-web&tab=components&spec=table`,
    { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForSelector('.uia-preview', { timeout: 25000 });
  await page.waitForTimeout(900);
  check('D1 URL 深链定位到组件样板页', (await page.locator('.uia-tabs .ant-tabs-tab-active').innerText()).includes('组件样板'));
  check('D2 Table 真实渲染（本页即是样板）', await page.locator('.uia-preview .ant-table').count() === 1);
  check('D3 预览表有数据行', await page.locator('.uia-preview .ant-table-tbody tr.ant-table-row').count() >= 3);
  const code = (await page.locator('.uia-code').textContent()) || '';
  check('D4 可复制样板代码非空且含 rowKey', code.length > 80 && code.includes('rowKey'));
  check('D5 规则清单已渲染', await page.locator('.uia-rule-list li').count() >= 3);
  await shot(page, '04-component-table');

  // 切到 Tag 样板，验证联动
  await page.locator('.uia-segmented-wrap').getByText('标签 Tag / 状态色').click();
  await page.waitForTimeout(600);
  check('D6 切换样板后预览与代码同步更新',
    (await page.locator('.uia-code').textContent() || '').includes('STATUS_COLOR'));
  await shot(page, '05-component-tag');

  // ── E. 全局快捷键抽屉（在其它页面触发，验证全局可用）──
  await page.goto(`${BASE}/admin/dashboard-templates`, { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForTimeout(1800);
  check('E1 现有模板库页面仍正常（未受影响）', await page.locator('.tpl-lib-page').count() === 1);
  await page.keyboard.press('Control+Shift+U');
  await page.waitForTimeout(800);
  check('E2 Ctrl+Shift+U 唤起全局规范抽屉',
    (await page.locator('.ant-drawer-content').innerText()).includes('UI 规范快捷面板'));
  check('E3 抽屉内含可复制样板', (await page.locator('.ant-drawer-content').innerText()).includes('常用样板'));
  await shot(page, '06-global-quick-drawer');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);

  // ── F. 无 JS 运行时错误 ──
  check('F1 无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

} catch (e) {
  check('脚本执行异常', false, String(e).slice(0, 200));
  try { await shot(page, '99-error'); } catch { /* ignore */ }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log('');
console.log('='.repeat(60));
console.log(`结果：${results.length - failed.length} 通过 / ${failed.length} 失败`);
console.log(`截图目录：${OUT}`);
process.exit(failed.length ? 1 : 0);
