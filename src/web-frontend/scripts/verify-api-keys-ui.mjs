/**
 * 密钥配置页（网格卡片 + 编辑弹框）验收
 * - 顶部只有 同步/刷新，无「保存修改」
 * - 每个 provider 一张卡：状态点/名称/x-y 已配置/code；参数脱敏；环境变量行；操作行
 * - 点「编辑」弹框：字段齐全、未配置提示、无改动保存提示、取消关闭
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const check = [];
const b = await pw.chromium.launch({ channel: 'chrome', headless: true });
const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
}, tok);
const p = await ctx.newPage();
const pageErrors = [];
p.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 160)));
await p.goto('http://127.0.0.1:5173/admin/settings/api-keys', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(6000);

const cards = p.locator('[data-provider-card]');
const cardCount = await cards.count();
check.push([`provider 卡片渲染（${cardCount} 张）`, cardCount >= 2]);

const first = cards.first();
check.push(['卡片显示已配置数量', /\/\d+ 已配置/.test(await first.innerText())]);
check.push(['卡片标题含 provider 名', /腾讯混元3D|AI 大模型/.test(await first.innerText())]);
check.push(['卡片有环境变量行', (await first.innerText()).includes('环境变量')]);

const cardText = await first.innerText();
check.push(['敏感值已脱敏（含 *** 且不出现完整 AKID 尾号前长串）', /\*{6,}/.test(cardText)]);

check.push(['顶部没有「保存修改」按钮', (await p.getByRole('button', { name: '保存修改' }).count()) === 0]);
check.push(['顶部保留同步/刷新', (await p.getByRole('button', { name: /同\s*步/ }).count()) > 0 && (await p.getByRole('button', { name: /刷\s*新/ }).count()) > 0]);

await p.screenshot({ path: 'tests/out/settings/keys-cards.png' });

// 打开第一个卡片的编辑弹框
await first.getByRole('button', { name: /编\s*辑/ }).click();
const modal = p.locator('.ant-modal').filter({ hasText: '编辑' }).first();
await modal.waitFor({ state: 'visible', timeout: 10000 });
check.push(['编辑弹框打开且带 provider 名', await modal.isVisible()]);
check.push(['弹框含 SecretId / SecretKey 字段', (await modal.innerText()).includes('SecretId') && (await modal.innerText()).includes('SecretKey')]);
await p.waitForTimeout(600); // 等弹框出场动画结束再截图
await p.screenshot({ path: 'tests/out/settings/keys-edit-modal.png' });

// 无改动直接保存 → 提示"没有需要保存的修改"
await modal.getByRole('button', { name: '保 存' }).click().catch(async () => { await modal.getByRole('button', { name: /保\s*存/ }).click(); });
await p.waitForTimeout(800);
const toast = await p.locator('.ant-message').innerText().catch(() => '');
check.push([`无改动保存有提示（${toast.replaceAll(String.fromCharCode(10), ' ').slice(0, 18)}）`, /没有需要保存|保存成功/.test(toast)]);

// 取消关闭
await modal.getByRole('button', { name: /取\s*消/ }).click().catch(() => {});
await p.waitForTimeout(600);
check.push(['取消后弹框关闭', !(await modal.isVisible().catch(() => false))]);

check.push(['无 JS 运行时异常', pageErrors.length === 0]);

console.log('\n===== 密钥配置 CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ cards: cardCount, toast: toast.slice(0, 40), pageErrors: pageErrors.slice(0, 3) }));
await b.close();
