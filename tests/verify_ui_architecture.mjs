/**
 * UI 架构库 · 运行时取证（单脚本、单次运行）
 * --------------------------------------------------------------------------
 * 运行：node tests/verify_ui_architecture.mjs
 * 前置：前端 dev 5173 在线；后端 8000 在线（菜单由 DB 提供）。
 * 产物：tests/data/ui-architecture/*.png + 控制台断言。
 *
 * 覆盖：菜单同级入口 / 9 页签（v1.1 增「本系统架构」）/ 终端视角过滤 /
 *       组件样板真实渲染 / 全局快捷键抽屉 / 现有模板库页面回归（不受影响）/
 *       S 组：新页签接线 + 真实技术架构数据 + 导出 JSON / AI 上下文同源 / 阴性对照；
 *       G11~G13：v1.2 单行导航布局（不得出现两排同构胶囊 / 导航区高度 / 阴性对照）。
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
// v1.2：终端视角是页头右侧的带边框下拉，不再是顶部独立一排 Segmented
const pickTerminal = async (page, label) => {
  await page.locator('.uia-terminal-select').click();
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')
    .filter({ hasText: label }).first().click();
  await page.waitForTimeout(300);
};

/**
 * 打开页面并等到「目标元素真实可见」。
 * Vite dev 冷编译 / full-reload 会与 goto 竞态：偶发 waitForSelector 超时，但失败截图里页面其实已渲染。
 * 这里确定性重进一次，仍要求元素可见才返回；产品真坏时两次都超时 ⇒ 异常照抋，不放宽任何判据。
 */
async function openReady(page, url, ready) {
  let lastErr;
  for (let i = 0; i < 2; i += 1) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
    try {
      await page.waitForSelector(ready, { timeout: 30000 });
      return;
    } catch (e) {
      lastErr = e;
      await page.waitForTimeout(600);
    }
  }
  throw lastErr;
}

async function loginIfNeeded(page) {
  // 登录表单由 SPA 异步渲染，且未登录时 /admin/xxx → /admin/login 还要重定向一次。
  // 固定 sleep 1500ms 在 Vite 冷编译时会赌输：表单还没出现就 return，后面整页被踢回登录 ⇒ 全脚本假红。
  // 改为主动等到「登录框」或「目标页」任一出现（只放宽渲染等待，不放宽任何判据）。
  await page.waitForFunction(
    () => Boolean(document.querySelector('#login_password') || document.querySelector('.uia-page')),
    null, { timeout: 30000 },
  ).catch(() => {});
  if (!(await page.locator('#login_password').count())) return;
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  // 点按钮比 Enter 稳（React 事件绑定完成后才生效）
  await page.locator('button').filter({ hasText: /登\s*录/ }).first().click();
  await page.waitForFunction(
    () => !window.location.pathname.includes('/login'),
    null, { timeout: 25000 },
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
  await openReady(page, `${BASE}/admin/ui-architecture`, '.uia-page');
  await page.waitForTimeout(1200);

  check('A1 页面正常渲染（.uia-page 存在）', await page.locator('.uia-page').count() === 1);
  check('A2 标题为「UI 架构库」', (await page.locator('.uia-page h4').first().textContent())?.includes('UI 架构库'));
  const tabsAll = await page.locator('.uia-tabs .ant-tabs-tab').count();
  check('A3 全部视角 9 个页签（v1.1 增「本系统架构」）', tabsAll === 9, `实际 ${tabsAll}`);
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

  // ── G. 布局优化专项：横幅 → 图标提示（阴性对照 + 信息不丢 + 网格上移）──
  check('G1 不再有全宽 Alert 横幅（改回旧写法必须变红）',
    await page.locator('.uia-page .ant-alert').count() === 0);
  const hintCount = await page.locator('.uia-page .uia-hint').count();
  check('G2 图标化轻提示已渲染', hintCount >= 2, `${hintCount} 条`);
  const hintH = await page.locator('.uia-hint').first()
    .evaluate((el) => el.getBoundingClientRect().height);
  check('G3 轻提示单行高度 ≤34px（旧横幅约 60~76px）', hintH <= 34, `实测 ${Math.round(hintH)}px`);
  check('G4 页签条右侧视角图标存在', await page.locator('.uia-tab-extra').count() === 1);
  await page.locator('.uia-hint-more').first().hover();
  await page.waitForTimeout(700);
  const tipTxt = await page.locator('.ant-tooltip:not(.ant-tooltip-hidden)').last()
    .innerText().catch(() => '');
  check('G5 折叠后完整说明仍可取用（Tooltip 含结论全文）',
    tipTxt.includes('Ant Design 5 单栈'), tipTxt.slice(0, 36));
  // 首屏内容窗口按 1366×768 笔记本估算 700px；用「临时塞回旧横幅」做阴性对照，
  // 证明该判据确实能锁住「横幅把列表挤出首屏」，而不是随便设一个能过的数。
  const probe = await page.evaluate(() => {
    const lowest = () => Math.max(...[...document.querySelectorAll('.uia-decision')]
      .map((el) => el.getBoundingClientRect().bottom));
    const before = lowest();
    const anchor = document.querySelector('.uia-hint');
    const ghosts = [];
    for (let i = 0; i < 2; i += 1) {
      const d = document.createElement('div');
      d.style.cssText = 'height:68px;margin:16px 0;background:#e6f0ff;'; // 模拟旧全宽 Alert
      anchor.parentNode.insertBefore(d, anchor);
      ghosts.push(d);
    }
    const after = lowest();
    ghosts.forEach((d) => d.remove());
    return { before, after };
  });
  check('G6 全部 5 张决策卡落在首屏内容窗口 700px 内', probe.before <= 700,
    `最低卡底 ${Math.round(probe.before)}px`);
  check('G7 阴性对照：塞回两条旧横幅后网格必须被挤出首屏', probe.after > 700,
    `回到 ${Math.round(probe.after)}px`);

  // 页头栏压缩：不再独占一栏，副标题（与页签重复）收进图标 Tooltip
  const headerH = await page.locator('.uia-header').evaluate((el) => el.getBoundingClientRect().height);
  check('G8 页头压成单行 ≤34px（旧标题+副标题+Tag 约 60px）', headerH <= 34,
    `实测 ${Math.round(headerH)}px`);
  const headerTxt = await page.locator('.uia-header').innerText();
  check('G9 页头不再重复展示页签级副标题', !headerTxt.includes('Table / 标签'));
  await page.locator('.uia-header-info').hover();
  await page.waitForTimeout(700);
  const headTips = await page.locator('.ant-tooltip:not(.ant-tooltip-hidden)').allInnerTexts();
  check('G10 折叠后的说明仍可从图标 Tooltip 取用', headTips.join('|').includes('设计 Token'));

  // ── G11~G13：v1.2 单行导航（阴性对照：塞回旧筛选行必红）──
  // 旧布局：顶部一排 Segmented（5 个高亮胶囊）+ 下方一排 Tabs 胶囊 ⇒ 两排看着像两级页签。
  // 新布局：筛选改带边框下拉、与动作按钮同放页头；页签条独占一整行 ⇒ 全局只有一排主导航。
  const segCount = await page.locator('.uia-page .ant-segmented').count();
  const selectCount = await page.locator('.uia-terminal-select').count();
  const tabsCount = await page.locator('.uia-tabs').count();
  check('G11 唯一一排主导航（改回顶部 Segmented 必红）',
    segCount === 0 && selectCount === 1 && tabsCount === 1,
    `segmented=${segCount} select=${selectCount} tabs=${tabsCount}`);
  // 页头顶到页签条底：旧三行约 132px，新两行应 ≤96px；用真实插入做阴性对照，不放宽阈值。
  const navProbe = await page.evaluate(() => {
    const header = document.querySelector('.uia-header');
    const span = () => Math.round(
      document.querySelector('.uia-tabs .ant-tabs-nav-list').getBoundingClientRect().bottom
      - header.getBoundingClientRect().top,
    );
    const before = span();
    const ghost = document.createElement('div');
    ghost.style.cssText = 'height:58px;margin:8px 0;background:#e6f0ff;'; // 模拟旧筛选工具条
    header.parentNode.insertBefore(ghost, header.nextSibling);
    const after = span();
    ghost.remove();
    return { before, after };
  });
  check('G12 页头+导航压成两行 ≤96px（旧三行约 132px）', navProbe.before <= 96,
    `实测 ${navProbe.before}px`);
  check('G13 阴性对照：塞回旧筛选行后导航区必超 96px', navProbe.after > 96,
    `回到 ${navProbe.after}px`);
  // 取证完把鼠标移开：Tooltip 浮层正好浮在工具条上方，不关会挡住后续点击
  await page.mouse.move(4, 4);
  await page.waitForTimeout(600);

  // 页签必须同一行：完整复现 v1.2 初版写法（筛选器塞回 Tabs nav + 旧页签内边距 16px）
  // 做行为级阴性对照。只塞筛选器不够——收紧内边距后仍挤得下，必须两个条件一起回退才算「改回旧写法」。
  const rowProbe = await page.evaluate(() => {
    const rows = () => [...new Set([...document.querySelectorAll('.uia-tabs .ant-tabs-tab')]
      .map((el) => Math.round(el.getBoundingClientRect().top)))].length;
    const before = rows();
    const filter = document.querySelector('.uia-terminal-filter');
    // 用克隆节点占位：不能移动 React 管理的真实 DOM，否则组件树错乱、后续页面渲染不出来
    const ghostFilter = filter.cloneNode(true);
    const nav = document.querySelector('.uia-tabs .ant-tabs-nav');
    const ghostCss = document.createElement('style');
    ghostCss.textContent = '.uia-tabs .ant-tabs-tab{padding:8px 16px !important}'; // 旧内边距
    document.head.appendChild(ghostCss);
    nav.insertBefore(ghostFilter, nav.querySelector('.ant-tabs-nav-wrap'));
    const after = rows();
    ghostCss.remove();
    ghostFilter.remove();
    return { before, after };
  });
  check('G14 9 个页签保持同一行（不再出现上下两排）', rowProbe.before === 1,
    `实际 ${rowProbe.before} 行`);
  check('G15 阴性对照：完整改回旧写法（筛选器进导航条 + 旧内边距）必换行', rowProbe.after >= 2,
    `回到 ${rowProbe.after} 行`);

  // ── S. 「本系统架构」独立页签（v1.1）：接线 / 真源数据 / 调用层同源 / 阴性对照 ──
  await openReady(page, `${BASE}/admin/ui-architecture?terminal=all&tab=system`, '.uia-system-pane');
  await page.waitForTimeout(800);
  check('S1 深链 ?tab=system 直达本系统架构页',
    (await page.locator('.uia-tabs .ant-tabs-tab-active').innerText()).includes('本系统架构'));
  check('S2 组件接线：.uia-system-pane 已渲染（tabItems 未接 SystemArchPane 必红）',
    await page.locator('.uia-system-pane').count() === 1);
  const epCards = await page.locator('.uia-sys-endpoint').count();
  check('S3 运行终端全景 8 类', epCards === 8, `实际 ${epCards}`);
  const sysTxt = await page.locator('.uia-system-pane').innerText();
  check('S4 覆盖真实移动端三壳（不再把 H5 当唯一端）',
    sysTxt.includes('微信小程序') && sysTxt.includes('Capacitor') && sysTxt.includes('鸿蒙'));
  check('S5 前后端 / 3D 引擎均在列',
    sysTxt.includes('FastAPI') && sysTxt.includes('SQLite') && sysTxt.includes('viewer26'));
  const probeTags = await page.locator('.uia-sys-endpoint .ant-tag')
    .filter({ hasText: '实验/探针' }).count();
  check('S6 实验/探针端如实标注（≥3：小程序 / Capacitor / 鸿蒙）', probeTags >= 3, `实际 ${probeTags}`);
  const techCards = await page.locator('.uia-sys-tech').count();
  const emptySrc = await page.locator('.uia-sys-tech .uia-sys-source')
    .evaluateAll((els) => els.filter((e) => !(e.textContent || '').trim()).length);
  check('S7 技术分层清单 ≥40 项', techCards >= 40, `实际 ${techCards}`);
  check('S8 每条技术都有证据文件（删掉任一 source 必红）', emptySrc === 0, `空 source ${emptySrc}`);
  check('S9 关键调用链 5 条', await page.locator('.uia-sys-flow').count() === 5);
  check('S10 新页签同样不用全宽 Alert（不挤占网格）',
    await page.locator('.uia-system-pane .ant-alert').count() === 0);
  await shot(page, '07-system-arch');

  // 调用层同源：导出 JSON 必须带 systemArchitecture
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.uia-toolbar').getByRole('button', { name: /导出 JSON/ }).click(),
  ]);
  const specJson = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  check('S11 导出 JSON 含 systemArchitecture（endpoints / tech / flows）',
    specJson.systemArchitecture?.endpoints?.length === 8
    && specJson.systemArchitecture?.tech?.length >= 40
    && specJson.systemArchitecture?.flows?.length === 5);

  // 调用层同源：复制给 AI 的 Markdown 必须含真实架构全景
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  let aiCtx = '';
  try {
    await page.locator('.uia-toolbar').getByRole('button', { name: /复制给 AI/ }).click();
    await page.waitForTimeout(500);
    aiCtx = await page.evaluate(() => navigator.clipboard.readText());
  } catch (e) {
    aiCtx = `CLIPBOARD_ERROR: ${String(e).slice(0, 100)}`;
  }
  check('S12 「复制给 AI」含本系统真实技术架构段落',
    aiCtx.includes('本系统真实技术架构') && aiCtx.includes('微信小程序') && aiCtx.includes('FastAPI'),
    aiCtx.slice(0, 60));

  // 行为级阴性对照：数字键 2 必须切到「本系统架构」。
  // 若只在 tabItems 加了页签、却没把 'system' 加进 TERMINALS[].tabs，按 2 会落到「技术栈」⇒ 必红。
  await openReady(page, `${BASE}/admin/ui-architecture?terminal=all&tab=overview`, '.uia-page');
  await page.waitForTimeout(700);
  await page.keyboard.press('2');
  await page.waitForTimeout(500);
  check('S13 阴性对照：数字键 2 切到「本系统架构」（视角 tabs 漏接必红）',
    (await page.locator('.uia-tabs .ant-tabs-tab-active').innerText()).includes('本系统架构'));

  // 终端差异矩阵必须把新页签算进去（TAB_KEYS / TAB_LABEL 单一真源）
  await openReady(page, `${BASE}/admin/ui-architecture?terminal=all&tab=overview`, '.uia-matrix-wrap .ant-table');
  check('S14 终端差异矩阵含「本系统架构」行',
    (await page.locator('.uia-matrix-wrap .ant-table').innerText()).includes('本系统架构'));

  // ── B. 终端视角切换（后端）──
  // 筛选选项直接标出页数：切之前就知道页签会变少，不再「点完导航条自己缩短」。
  await page.locator('.uia-terminal-select').click();
  await page.waitForTimeout(300);
  const optTxt = await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').innerText();
  check('B0 筛选选项标注各视角页数（数量变化可预期）',
    optTxt.includes('全部 · 9 页') && optTxt.includes('后端 · 6 页'),
    optTxt.replace(/\n/g, '|').slice(0, 70));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await pickTerminal(page, '后端');
  await page.waitForTimeout(400);
  const tabsBackend = await page.locator('.uia-tabs .ant-tabs-tab').count();
  check('B1 后端视角页签收敛为 6 个（含本系统架构）', tabsBackend === 6, `实际 ${tabsBackend}`);
  const tabText = (await tabLabels(page)).join('|');
  check('B2 后端视角含「接口契约」', tabText.includes('接口契约'));
  check('B3 后端视角不含「组件样板 / 手机端」', !tabText.includes('组件样板') && !tabText.includes('手机端'), tabText);
  await clickTab(page, '接口契约');
  await page.waitForTimeout(600);
  check('B4 接口契约表有数据', await page.locator('.ant-table-row').count() >= 5,
    `${await page.locator('.ant-table-row').count()} 行`);
  await shot(page, '02-backend-contract');

  // ── C. 手机端视角 ──
  await pickTerminal(page, '手机端 H5');
  await page.waitForTimeout(600);
  await clickTab(page, '手机端 H5');
  await page.waitForTimeout(500);
  check('C1 移动端规范表有数据', await page.locator('.ant-table-row').count() >= 6,
    `${await page.locator('.ant-table-row').count()} 行`);
  await shot(page, '03-mobile-rules');

  // ── D. 组件样板（URL 深链直达）──
  await openReady(page, `${BASE}/admin/ui-architecture?terminal=admin-web&tab=components&spec=table`, '.uia-preview');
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
  // 模板库回归：同样用确定性重进；若仍加载不出来交给 E1 判据报红，不中断后续 F1
  try {
    await openReady(page, `${BASE}/admin/dashboard-templates`, '.tpl-lib-page');
  } catch { /* E1 判据负责报红 */ }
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
