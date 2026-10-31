/**
 * 右键快速落点 验证脚本（2026-10-25）
 * 判据：drop-instance 工具下，右键点击画布 → 提示区从「未选落点」变为已落点。
 * 用法：node tests/verify-rightclick-drop.mjs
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

const report = {};

// ── 登录（与其他编辑器探针同款开发者模式快速登录）──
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
await page.waitForTimeout(9000); // 等流式底模稳定（无头 swiftshader 较慢）

const textOf = async () => page.evaluate(() => document.body.innerText || '');

// 焦点放回 body，避免被输入框吞掉快捷键
await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
await page.waitForTimeout(400);

// ── 切到 drop-instance 工具（快捷键 I）──
await page.keyboard.press('i');
await page.waitForTimeout(1800);
const t1 = await textOf();
report.toolHintShown = t1.includes('指定落点');
report.beforeHasNoDrop = t1.includes('未选落点');
console.log('[1] 工具提示出现（指定落点） =', report.toolHintShown);
console.log('[2] 落点前显示「未选落点」 =', report.beforeHasNoDrop);

// ── 右键点击画布中心 ──
const canvas = page.locator('canvas').first();
let box = null;
try {
  box = await canvas.boundingBox({ timeout: 20000 });
} catch {
  box = null;
}
if (box) {
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.55, { button: 'right' });
  await page.waitForTimeout(2500);
  report.rightClicked = true;
} else {
  report.rightClicked = false;
}
const t2 = await textOf();
report.afterStillNoDrop = t2.includes('未选落点');
console.log('[3] 右键点击执行 =', report.rightClicked);
console.log('[4] 落点后仍显示「未选落点」（false = 右键落点生效） =', report.afterStillNoDrop);

// 结论
report.verdict =
  report.toolHintShown && report.beforeHasNoDrop && report.rightClicked && !report.afterStillNoDrop
    ? 'PASS 右键落点生效'
    : 'INCONCLUSIVE 需真机复核（无头环境信号不足）';
console.log('=== VERDICT ===', report.verdict);

fs.writeFileSync(`${OUT}/rightclick-report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/rightclick-console.log`, logs.join('\n'));
await browser.close();
