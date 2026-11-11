/** 缺项阻断 + 草稿按钮语义：上传后不设开场画面直接发布应被拦下 */
import pw from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = 'D:/HBuilderProjects/web3D/models/可爱玩偶';
const OUT = 'tests/out/wizard-e2e';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
const p = await b.newPage({ viewport: { width: 1440, height: 1000 } });
const errs = [];
p.on('pageerror', e => errs.push(String(e).slice(0,200)));
await p.addInitScript((t) => { localStorage.setItem('access_token', t.access_token); localStorage.setItem('refresh_token', t.refresh_token); localStorage.setItem('user_info', JSON.stringify(t.user_info)); }, tok);
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2200);
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = p.locator('.ant-modal').filter({ hasText: '上传模型（分步向导）' });
await modal.waitFor({ state: 'visible' });
// 清出服务端草稿，保证用例只针对本次上传
for (let i = 0; i < 20; i += 1) {
  const n = await modal.locator('button:has(.anticon-delete)').count();
  if (!n) break;
  await modal.locator('button:has(.anticon-delete)').first().click();
  await p.waitForTimeout(150);
}
await modal.locator('input[type=file]').setInputFiles(path.join(ROOT, 'robot-head.spz'));
await p.waitForTimeout(400);
await modal.locator('input.ant-input').first().fill('阻断测试·机器人头');
await modal.locator('textarea').first().fill('阻断测试：故意不设置开场画面。');
await modal.getByRole('button', { name: /上传 1 个并继续/ }).click();
await modal.getByText('旋转工具').waitFor({ timeout: 120000 });
await p.waitForTimeout(1500);
await modal.locator('button:has-text("保存并下一个")').click();
await modal.getByText('为这批模型生成碰撞体').waitFor({ timeout: 40000 });
await modal.getByRole('button', { name: /跳\s*过/ }).click();
await modal.getByText('详细介绍（发布前必填）').waitFor({ timeout: 40000 });

const approveSwitch = modal.locator('.ant-switch').first();
await approveSwitch.click();
await p.waitForTimeout(300);
const draftLabel = (await modal.locator('button.ant-btn-primary').last().textContent())?.trim();
await approveSwitch.click();
await p.waitForTimeout(300);
const publishLabel = (await modal.locator('button.ant-btn-primary').last().textContent())?.trim();

await modal.locator('button:has-text("发布 1 个并完成")').click();
let warn = '';
for (let i = 0; i < 15; i += 1) {
  const t = await p.evaluate(() => document.body.innerText);
  if (t.includes('发布被阻断')) { warn = (t.match(/发布被阻断[^\n]*/) || [''])[0]; break; }
  await p.waitForTimeout(200);
}
await p.waitForTimeout(600);
const stillOpen = await modal.isVisible();
await p.screenshot({ path: `${OUT}/C1-gate-blocked.png` });

const list = await (await fetch(`${API}/models?page=1&page_size=100`, { headers: { Authorization: `Bearer ${tok.access_token}` } })).json();
const row = (list.data || []).find((m) => m.name === '阻断测试·机器人头');
const status = row?.status;
if (row) await fetch(`${API}/models/${row.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok.access_token}` } });

console.log('\n===== GATE CHECKLIST =====');
console.log(publishLabel?.includes('发布') ? 'PASS' : 'FAIL', '- 审核开关打开时按钮=发布');
console.log(draftLabel?.includes('草稿') ? 'PASS' : 'FAIL', '- 审核开关关闭时按钮=存草稿', JSON.stringify(draftLabel));
console.log(warn.includes('发布被阻断') ? 'PASS' : 'FAIL', '- 缺开场画面时弹出阻断提示', JSON.stringify(warn));
console.log(stillOpen ? 'PASS' : 'FAIL', '- 被阻断后向导仍打开');
console.log(status === 'pending' ? 'PASS' : 'FAIL', '- 阻断后模型仍为 pending', JSON.stringify(status));
console.log(JSON.stringify({ pageErrors: errs }));
await b.close();
