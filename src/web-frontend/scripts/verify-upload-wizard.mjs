/**
 * 真实端到端：后台「上传模型（分步向导）」
 *  A. 单个全流程：上传 penguin.spz → 摆正/开场画面 → 跳过碰撞 → 发布（审核通过）
 *  B. 批量第 1 步：robot-head.spz + furry-logo-pedestal.spz 一起上传（各自名称/介绍），
 *     截图后关闭；随后用 API 校验它们仍是 pending（草稿不可见）并清理。
 * 证据：每步截图 + 控制台断言 + 最终 API 核对。
 */
import pw from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:/HBuilderProjects/web3D/models/可爱玩偶';
const OUT = 'tests/out/wizard-e2e';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const auth = { Authorization: `Bearer ${tok.access_token}` };

const browser = await pw.chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const pageErrors = [];
page.on('response', (r) => { if (r.url().includes('/api/v1/models') && r.status() >= 400) pageErrors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`); });
page.on('requestfailed', (r) => { if (r.url().includes('/api/v1/')) pageErrors.push(`REQFAIL ${r.method()} ${r.url()} ${r.failure()?.errorText}`); });
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('[antd: message]')) pageErrors.push(`console:${m.text().slice(0, 200)}`); });

await page.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
}, tok);

const shot = async (name) => { await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false }); log('shot', name); };
const check = [];

await page.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
// 清掉上次遗留草稿，保证用例从干净队列开始
await page.evaluate(() => localStorage.removeItem('web3d:upload-wizard-drafts:v1'));
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
await page.getByText('共', { exact: false }).first().waitFor({ timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1200);
await page.getByRole('button', { name: /上传模型|继续上传/ }).first().click();

const modal = page.locator('.ant-modal').filter({ hasText: '上传模型（分步向导）' });
await modal.waitFor({ state: 'visible', timeout: 20000 });

/* ---------------- A. 单个全流程 ---------------- */
// 队列里可能有服务端草稿：先清出队列（只移除队列项，不删模型），保证用例独立
for (let i = 0; i < 20; i += 1) {
  const n = await modal.locator('button:has(.anticon-delete)').count();
  if (!n) break;
  await modal.locator('button:has(.anticon-delete)').first().click();
  await page.waitForTimeout(150);
}
log('A: pick single file');
await modal.locator('input[type=file]').setInputFiles(path.join(ROOT, 'penguin.spz'));
await page.waitForTimeout(600);
const nameInputs = modal.locator('input.ant-input');
check.push(['A 文件名预填', (await nameInputs.first().inputValue()) === 'penguin']);
await nameInputs.first().fill('可爱玩偶·企鹅');
await modal.locator('textarea').first().fill('低多边形风格企鹅摆件，白肚黑背，橙色喙与脚；适合桌面展示。');
await modal.locator('.ant-select').first().click();
await page.locator('.ant-select-item-option').filter({ hasText: '动物' }).first().click();
await shot('A1-step1-filled');

log('A: upload (autoLod=true) …');
await modal.getByRole('button', { name: /上传 1 个并继续/ }).click();
const t0 = Date.now();
const okStep2 = await Promise.race([
  modal.getByText('旋转工具').waitFor({ timeout: 240000 }).then(() => true),
  modal.locator('.ant-message-error, .ant-message-warning').first().waitFor({ timeout: 240000 }).then(async (el) => { log('toast:', await el.textContent()); return false; }),
]).catch((e) => { log('upload wait error:', String(e).slice(0, 160)); return false; });
check.push(['A 上传并进入第 2 步', okStep2]);
if (!okStep2) { await shot('A2-upload-failed'); console.log(JSON.stringify({ pageErrors })); await browser.close(); process.exit(1); }
log('A: step2 reached in', ((Date.now() - t0) / 1000).toFixed(1), 's');
await page.waitForTimeout(6000); // iframe engine boot
await shot('A2-step2-preview');

// 队列里可能还有服务端草稿：先切到本次上传的企鹅
await modal.getByText('可爱玩偶·企鹅').first().click();
await page.waitForTimeout(1500);
log('A: rotate Z 0 then Z 180 (flip then restore) and capture poster');
await modal.getByRole('button', { name: 'Z 0°' }).click();
await page.waitForTimeout(6000);
await modal.getByRole('button', { name: 'Z 180°' }).click();
await page.waitForTimeout(6000);
const zText = (await modal.locator('text=/当前：X/').first().textContent())?.trim();
log('A: pose after rotations:', zText);
check.push(['A 旋转后回到 Z180', !!zText && zText.includes('Z 180')]);
await modal.getByRole('button', { name: /用当前视角设为开场画面/ }).click();
const posterOk = await modal.locator('text=海报✓').first().waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
check.push(['A 开场画面/海报已保存', posterOk]);
await shot('A3-step2-poster');

await page.screenshot({ path: `${OUT}/A3b-before-next.png` });
await modal.locator('button:has-text("保存并下一个")').click();
await page.waitForTimeout(3000);
await page.screenshot({ path: `${OUT}/A3c-after-next.png` });
log('A: step texts=', JSON.stringify(await modal.locator('.ant-steps-item-title').evaluateAll((els) => els.map((e) => e.textContent))));
await modal.getByText('为这批模型生成碰撞体').waitFor({ timeout: 40000 });
await modal.getByRole('button', { name: /跳\s*过/ }).click();
await modal.getByText('详细介绍（发布前必填）').waitFor({ timeout: 40000 });
await shot('A4-step3-collision');

log('A: publish');
await modal.locator('button:has-text("发布 1 个并完成")').click();
const closed = await modal.waitFor({ state: 'hidden', timeout: 30000 }).then(() => true).catch(() => false);
check.push(['A 发布后向导关闭', closed]);
await page.waitForTimeout(1200);
await shot('A5-after-publish');

/* ---------------- B. 批量第 1 步 ---------------- */
log('B: batch pick 2 files');
await page.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal2 = page.locator('.ant-modal').filter({ hasText: '上传模型（分步向导）' });
await modal2.waitFor({ state: 'visible', timeout: 20000 });
await modal2.locator('input[type=file]').setInputFiles([
  path.join(ROOT, 'robot-head.spz'), path.join(ROOT, 'furry-logo-pedestal.spz'),
]);
await page.waitForTimeout(800);
const rows = modal2.locator('input.ant-input');
const namesBefore = await rows.evaluateAll((els) => els.map((e) => e.value));
log('B rows=', JSON.stringify(namesBefore));
check.push(['B 批量两行(两个新文件都在)', namesBefore.includes('robot-head') && namesBefore.includes('furry-logo-pedestal')]);
const rowOf = (stem) => modal2.locator('div').filter({ has: modal2.locator(`input.ant-input[value="${stem}"]`) }).last();
// 直接按"行内 input 的当前值"定位，避免草稿占位导致索引错位
const rowByName = async (stem) => {
  const idx = (await rows.evaluateAll((els) => els.map((e) => e.value))).indexOf(stem);
  return idx;
};
const i1 = await rowByName('robot-head');
const i2 = await rowByName('furry-logo-pedestal');
if (i1 >= 0) await rows.nth(i1).fill('可爱玩偶·机器人头');
if (i2 >= 0) await rows.nth(i2).fill('可爱玩偶·毛绒 Logo 台座');
const tas = modal2.locator('textarea');
if (i1 >= 0) await tas.nth(i1).fill('圆柱机器人头部，金属橙白配色，圆形镜头眼；批量测试行 A。');
if (i2 >= 0) await tas.nth(i2).fill('毛绒质感的品牌 Logo 台座，可用于展台底座；批量测试行 B。');
await shot('B1-batch-filled');

log('B: upload batch …');
await modal2.getByRole('button', { name: /上传 2 个并继续/ }).click();
const okBatch = await modal2.getByText('旋转工具').waitFor({ timeout: 300000 }).then(() => true).catch(() => false);
check.push(['B 批量上传后进入第 2 步', okBatch]);
await shot('B2-batch-step2');
await modal2.getByRole('button', { name: /取\s*消/ }).click().catch(() => {});
await page.waitForTimeout(800);

/* ---------------- 结果核对 ---------------- */
const list = await (await fetch(`${API}/models?page=1&page_size=100&search=${encodeURIComponent('可爱玩偶·')}`, { headers: auth })).json().catch(() => ({}));
const arr = list.data || list.items || [];
const pub = arr.find((m) => m.name === '可爱玩偶·企鹅');
check.push(['API 单个已发布=approved', !!pub && pub.status === 'approved']);
check.push(['API 单个有介绍', !!pub && !!pub.description]);
const drafts = arr.filter((m) => m.name === '可爱玩偶·机器人头' || m.name === '可爱玩偶·毛绒 Logo 台座');
check.push(['API 批量两条仍是 pending', drafts.length === 2 && drafts.every((m) => m.status === 'pending')]);

log('cleanup batch drafts');
await page.evaluate(() => localStorage.removeItem('web3d:upload-wizard-drafts:v1'));
for (const d of drafts) await fetch(`${API}/models/${d.id}`, { method: 'DELETE', headers: auth }).catch(() => {});

log('pageErrors=', pageErrors.length);
console.log('\n===== CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ publishedId: pub?.id || null, pageErrors }));
await browser.close();
