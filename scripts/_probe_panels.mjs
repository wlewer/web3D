// 右栏面板页签规范验收（2026-10-25）
// 断言：① 底模/商品两面板页签齐全；② 无「…」溢出（.ant-tabs-nav-more 不存在 = 页签全部展示）
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const SCENE = process.argv[2] || '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;
const OUT = 'D:/HBuilderProjects/web3D/tests/data';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then((x) => !!x).catch(() => false)) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.press('#login_password', 'Enter').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(6000);

const readTabs = () => page.evaluate(() => {
  // 真溢出判定：nav-list 实际宽度 > 容器可視宽度（antd 的「…」节点常驻 DOM，仅用 class 判会误报）
  const list = document.querySelector('.sc-panel__tabs .ant-tabs-nav-list');
  const wrap = document.querySelector('.sc-panel__tabs .ant-tabs-nav-wrap');
  const ops = document.querySelector('.sc-panel__tabs .ant-tabs-nav-operations');
  const opsHidden = !ops || ops.classList.contains('ant-tabs-nav-operations-hidden');
  return {
    labels: Array.from(document.querySelectorAll('.sc-panel__tabs .ant-tabs-tab-btn')).map((e) => e.textContent?.trim()),
    overflow: list && wrap ? list.offsetWidth > wrap.clientWidth + 1 : false,
    moreBtnVisible: !opsHidden,
  };
});

// ① 底模面板（左栏点底模卡片）——evaluate 直点，绕开 headless 的 stable 卡死
await page.evaluate(() => { (document.querySelector('.sc-roomcard')).click(); });
await page.waitForTimeout(600);
const room = await readTabs();
console.log('ROOM_TABS =', JSON.stringify(room), room.overflow ? '❌ 溢出' : '✅ 无溢出', 'moreBtn:', room.moreBtnVisible);

// ② 商品面板（左栏点第一个商品）
const hasInst = await page.$('.sc-institem');
if (hasInst) {
  await page.evaluate(() => { (document.querySelector('.sc-institem')).click(); });
  await page.waitForTimeout(600);
  const inst = await readTabs();
  console.log('INST_TABS =', JSON.stringify(inst), inst.overflow ? '❌ 溢出' : '✅ 无溢出', 'moreBtn:', inst.moreBtnVisible);
} else {
  console.log('INST_TABS = 该场景无商品实例，跳过');
}

console.log('ERRORS', errs.length, errs.slice(0, 3));
await browser.close();
