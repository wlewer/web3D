/**
 * 验证 v3：旋转工具（精细角度落库）+ 分类行内编辑/新增 + 未完成队列持久化
 * 流程：上传 robot-head → 第 2 步用 Z 轴输入 90°（落库）→ 关闭弹框 → 上传按钮变"待传" →
 *      刷新页面仍显示待传 → 重开向导草稿恢复 → 列表行内改分类 → ＋新增类型「玩偶」→ API 核对。
 */
import pw from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:/HBuilderProjects/web3D/models/可爱玩偶';
const OUT = 'tests/out/wizard-e2e';
const NAME = '草稿测试·机器人头';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const auth = { Authorization: `Bearer ${tok.access_token}` };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const check = [];

const browser = await pw.chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
}, tok);
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
page.on('response', (r) => { if (r.url().includes('/api/v1/models') && r.status() >= 400) errs.push('HTTP ' + r.status() + ' ' + r.request().method() + ' ' + r.url()); });

await page.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await page.evaluate(() => localStorage.removeItem('web3d:upload-wizard-drafts:v1'));
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);

/* 1. 上传 */
await page.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = page.locator('.ant-modal').filter({ hasText: '上传模型（分步向导）' });
await modal.waitFor({ state: 'visible' });
// 清出服务端草稿，保证用例独立
for (let i = 0; i < 20; i += 1) {
  const n = await modal.locator('button:has(.anticon-delete)').count();
  if (!n) break;
  await modal.locator('button:has(.anticon-delete)').first().click();
  await page.waitForTimeout(150);
}
await modal.locator('input[type=file]').setInputFiles(path.join(ROOT, 'robot-head.spz'));
await page.waitForTimeout(500);
await modal.locator('input.ant-input').first().fill(NAME);
await modal.locator('textarea').first().fill('验证：旋转工具+分类+草稿持久化。');
await modal.getByRole('button', { name: /上传 1 个并继续/ }).click();
await modal.getByText('旋转工具').waitFor({ timeout: 120000 });
await page.waitForTimeout(4000);
await page.screenshot({ path: `${OUT}/D1-rotate-tool.png` });

/* 2. 旋转工具：Z 轴输入 90°（InputNumber 第 3 个） */
const zInput = modal.locator('input.ant-input-number-input').nth(2);
await zInput.click();
await zInput.fill('90');
await zInput.press('Enter');
await page.waitForTimeout(2500);
const poseText = (await modal.locator('text=/当前：X/').first().textContent())?.trim();
check.push(['D 旋转工具可设 Z=90°', !!poseText && poseText.includes('Z 90')]);

/* 3. 关闭弹框 → 草稿计数 */
await page.locator('.ant-modal-close').click();
await page.waitForTimeout(1200);
const btnText1 = (await page.getByRole('button', { name: /上传模型|继续上传/ }).first().textContent())?.trim();
check.push(['D 关弹框后按钮显示待传', !!btnText1 && /待传\s*\d+/.test(btnText1)]);
await page.screenshot({ path: `${OUT}/D2-draft-badge.png` });

/* 4. 刷新 → 仍然待传 */
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);
const btnText2 = (await page.getByRole('button', { name: /上传模型|继续上传/ }).first().textContent())?.trim();
check.push(['D 刷新后仍显示待传（持久化）', !!btnText2 && /待传\s*\d+/.test(btnText2)]);

/* 5. 重开向导 → 草稿恢复 */
await page.getByRole('button', { name: /继续上传|上传模型/ }).first().click();
const modal2 = page.locator('.ant-modal').filter({ hasText: '上传模型（分步向导）' });
await modal2.waitFor({ state: 'visible' });
const restoredVals = await modal2.locator('input.ant-input').evaluateAll((els) => els.map((e) => e.value));
const restored = restoredVals.includes(NAME);
check.push(['D 重开后队列恢复草稿', restored]);
await page.screenshot({ path: `${OUT}/D3-draft-restored.png` });
await modal2.getByRole('button', { name: /跳过上传，去摆正/ }).click();
await modal2.getByText('旋转工具').waitFor({ timeout: 20000 });
await page.waitForTimeout(1500);
await page.locator('.ant-modal-close').click();
await page.waitForTimeout(800);

/* 6. API 核对旋转落库 */
const list = await (await fetch(`${API}/models?page=1&page_size=100`, { headers: auth })).json();
const row = (list.data || []).find((m) => m.name === NAME);
const detail = row ? await (await fetch(`${API}/models/${row.id}`, { headers: auth })).json() : null;
const rot = detail?.metadata_json?.renderConfig?.modelTransform?.rotation;
check.push(['D modelTransform 已落库 Z≈1.5708', !!rot && Math.abs(rot[2] - Math.PI / 2) < 0.01]);

/* 7. 行内改分类 + 新增自定义类型 */
const tr = page.locator('tr').filter({ hasText: NAME }).first();
const catSel = tr.locator('.ant-select').first();
await catSel.click();
await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').filter({ hasText: '食品' }).first().click();
await page.waitForTimeout(1500);
const afterFood = await (await fetch(`${API}/models/${row.id}`, { headers: auth })).json();
check.push(['D 列表行内改分类=食品', afterFood.category === 'food']);

await tr.locator('.model-category-add').first().click();
await page.waitForTimeout(500);
const addModal = page.locator('.ant-modal').filter({ hasText: '新增模型类型' });
await addModal.locator('input').fill('玩偶');
await addModal.getByRole('button', { name: /保存并应用/ }).click();
await page.waitForTimeout(2000);
const afterCustom = await (await fetch(`${API}/models/${row.id}`, { headers: auth })).json();
const customList = await page.evaluate(() => localStorage.getItem('web3d:model-custom-categories:v1'));
log('afterCustom=', afterCustom.category, 'customList=', customList);
check.push(['D 新增自定义类型并应用=玩偶', afterCustom.category === '玩偶']);
await page.screenshot({ path: `${OUT}/D4-category-inline.png` });

/* 清理：删模型 + 清草稿 */
await fetch(`${API}/models/${row.id}`, { method: 'DELETE', headers: auth });
await page.evaluate(() => localStorage.removeItem('web3d:upload-wizard-drafts:v1'));

console.log('\n===== D CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ pageErrors: errs.slice(0, 5), poseText, btnText1, btnText2, rot }));
await browser.close();
