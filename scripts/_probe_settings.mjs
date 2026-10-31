// 设置抽屉「页签化」视觉验收（2026-10-25）
// 打开编辑器 → 点 ⚙️ 设置 → 逐页签截图 + 断言页签存在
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
// 工具栏早于 3D 模型渲染，无需等 canvas 满画质
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });

// 打开设置抽屉
await page.getByRole('button', { name: '设置' }).click();
await page.waitForSelector('.ant-drawer-open', { timeout: 10000 });
await page.waitForTimeout(600);

// 页签清单
const tabs = await page.$$eval('.ant-drawer .ant-tabs-tab', (els) => els.map((e) => e.textContent?.trim()));
console.log('TABS =', JSON.stringify(tabs));

// 行数与首屏是否出现长文本（不应出现：说明必须收进 ⓘ）
const rows = await page.$$eval('.ant-drawer .sc-set__row', (els) => els.length);
console.log('SCENE_TAB_ROWS =', rows);
const inlineLongText = await page.$$eval('.ant-drawer .sc-set__lb small', (els) => els.length);
console.log('INLINE_SMALL_TEXT (should be 0) =', inlineLongText);

await page.locator('.ant-drawer-body').screenshot({ path: `${OUT}/settings-tab-scene.png` });

await page.waitForTimeout(900); // 等抽屉/ink 动画落定
// 其余页签用 DOM 断言（headless 下元素截图会被持续渲染的 3D 画布卡在"stable"）
for (const [label, expects] of [
  ['显示', ['辅助参考', '内容显示', '地面网格', '坐标轴', '显示编号热点', '显示说明标注', '巡航轨道', '空间遮挡壳']],
  ['偏好', ['编辑态相机灵敏度']],
  ['帮助', ['发布体检', '快捷键']],
]) {
  await page.evaluate((lb) => {
    const btns = Array.from(document.querySelectorAll('.ant-drawer .ant-tabs-tab-btn'));
    const b = btns.find((e) => e.textContent?.trim() === lb);
    if (b) b.click();
  }, label);
  await page.waitForTimeout(450);
  const txt = await page.evaluate(() => document.querySelector('.ant-drawer .ant-tabs-tabpane-active')?.textContent || '');
  const missing = expects.filter((e) => !txt.includes(e));
  console.log(`TAB ${label}:`, missing.length === 0 ? 'OK 全部存在' : `MISSING ${JSON.stringify(missing)}`);
}

console.log('ERRORS', errs.length, errs.slice(0, 3));
await browser.close();
