/**
 * 右侧「空间底模」面板标签页分组 验证（2026-10-25）
 * 判据：
 *   ① 标签页为 4 个：机位 / 介绍 / 展示 / 自动巡航
 *   ② 「发布」状态在标签栏**之前**（常驻，切换页签不消失）
 *   ③ 「展示」页签内可见「语音导览」（无需滚动）
 *   ④ 「介绍」页签内可见「空间介绍」与「场景封面」
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL =
  process.argv[2] ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/composer-ui';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const shot = async (n) => {
  try {
    await page.screenshot({ path: `${OUT}/${n}.png`, timeout: 15000 });
  } catch (e) {
    console.log('shot FAIL', n, String(e.message).split('\n')[0]);
  }
};

// 登录
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(2500);
const ql = page.getByRole('button', { name: /快速登录/ });
if ((await ql.count()) > 0) {
  await ql.first().click({ timeout: 15000 });
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  if (!page.url().includes('scene-composer')) {
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(3000);
  }
}
await page.waitForSelector('.sc-root', { timeout: 60000 });
await page.waitForTimeout(8000);

const report = {};

// 选中底模（左栏「空间底模」项）→ 右栏显示 RoomPanel
try {
  await page.locator('.sc-col--left').getByText('史前遗迹巨石阵', { exact: false }).first().click({ timeout: 15000 });
  await page.waitForTimeout(2500);
  report.roomSelected = true;
} catch (e) {
  report.roomSelected = false;
  report.selErr = String(e.message).split('\n')[0];
}
console.log('[1] 选中底模 =', report.roomSelected, report.selErr || '');

// ① 标签页列表
report.tabs = await page.evaluate(() => {
  const panel = document.querySelector('.sc-col--right');
  if (!panel) return null;
  const tabs = panel.querySelectorAll('.ant-tabs-tab');
  return Array.from(tabs).map((t) => (t.textContent || '').trim());
});
console.log('[2] 标签页 =', JSON.stringify(report.tabs));

// ② 「发布」状态是否在标签栏之前（DOM 顺序 + 可见）
report.publishBeforeTabs = await page.evaluate(() => {
  const panel = document.querySelector('.sc-col--right');
  if (!panel) return null;
  const publishEl = Array.from(panel.querySelectorAll('*')).find(
    (el) => el.children.length === 0 && (el.textContent || '').trim() === '发布',
  );
  const tabBar = panel.querySelector('.ant-tabs-nav');
  if (!publishEl || !tabBar) return null;
  const p = publishEl.getBoundingClientRect();
  const t = tabBar.getBoundingClientRect();
  return { publishTop: Math.round(p.top), tabsTop: Math.round(t.top), above: p.top < t.top };
});
console.log('[3] 发布状态在标签栏上方 =', JSON.stringify(report.publishBeforeTabs));

// ③ 切到「展示」页签 → 语音导览应可见（无需滚动）
async function visibleText(tabLabel, target) {
  const tab = page.locator('.sc-col--right .ant-tabs-tab', { hasText: tabLabel }).first();
  await tab.click({ timeout: 10000 });
  await page.waitForTimeout(1200);
  return page.evaluate((t) => {
    const panel = document.querySelector('.sc-col--right');
    if (!panel) return { found: false };
    const el = Array.from(panel.querySelectorAll('*')).find(
      (x) => x.children.length === 0 && (x.textContent || '').trim() === t,
    );
    if (!el) return { found: false };
    const r = el.getBoundingClientRect();
    const panelR = panel.getBoundingClientRect();
    return {
      found: true,
      inViewport: r.top >= 0 && r.bottom <= panelR.bottom + 1,
      top: Math.round(r.top),
      panelBottom: Math.round(panelR.bottom),
    };
  }, target);
}
report.displayTab = await visibleText('展示', '语音导览');
console.log('[4] 展示页签·语音导览 =', JSON.stringify(report.displayTab));
await shot('tabs-display');

// ④ 介绍页签
report.introTab = await visibleText('介绍', '空间介绍');
console.log('[5] 介绍页签·空间介绍 =', JSON.stringify(report.introTab));
report.coverTab = await visibleText('介绍', '场景封面');
console.log('[6] 介绍页签·场景封面 =', JSON.stringify(report.coverTab));
await shot('tabs-intro');

// 回到机位页签
await visibleText('机位', '位置');
await shot('tabs-camera');

const ok =
  Array.isArray(report.tabs) &&
  report.tabs.length === 4 &&
  report.publishBeforeTabs?.above === true &&
  report.displayTab.found &&
  report.displayTab.inViewport &&
  report.introTab.found &&
  report.coverTab.found;
report.verdict = ok ? 'PASS 标签页分组生效，内容全部可见' : 'FAIL 见各判据';
console.log('=== VERDICT ===', report.verdict);

fs.writeFileSync(`${OUT}/tabs-report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/tabs-console.log`, logs.join('\n'));
await browser.close();
