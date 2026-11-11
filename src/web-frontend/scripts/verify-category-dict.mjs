/**
 * 验证类型字典：管理弹窗 / 新增 / 行内应用 / 上传向导下拉 / 删除保护
 * 依赖：backend/_ui_token_wizard.json（本机签发，勿提交）
 */
import pw from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'tests/out/wizard-e2e';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const auth = { Authorization: `Bearer ${tok.access_token}` };
const TYPE = `UI类型${Date.now().toString(36).slice(-4)}`;
const MODEL = `字典测试模型${Date.now().toString(36).slice(-4)}`;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const check = [];

const b = await pw.chromium.launch({ channel: 'chrome', headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
  localStorage.removeItem('web3d:upload-wizard-drafts:v1');
  localStorage.removeItem('web3d:model-custom-categories:v1');
}, tok);
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
p.on('response', (r) => { if (r.url().includes('/api/v1/models/') && r.request().method() === 'PUT' && r.status() >= 400) errs.push('PUT ' + r.status()); });
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3000);

/* 0. 造一个占位模型（直接 API，不上传文件），用于"行内应用类型" */
const created = await (await fetch(`${API}/models/`, {
  method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: MODEL, category: 'other', format: 'ply', model_url: '/static-models/_none.ply', file_size: 1 }),
})).json().catch(() => ({}));
log('scratch model', created?.id);
await p.reload({ waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2800);

/* 1. 打开类型管理 */
await p.getByRole('button', { name: '类型管理' }).click();
const tm = p.locator('.ant-modal').filter({ hasText: '类型字典管理' });
await tm.waitFor({ state: 'visible' });
await p.waitForTimeout(800);
const baseRows = await tm.locator('tbody tr').count();
check.push(['管理弹窗含内置类型(>=13)', baseRows >= 13]);
await p.screenshot({ path: `${OUT}/E1-type-manager.png` });

/* 2. 新增类型 */
await tm.locator('input[placeholder*="新增类型名称"]').fill(TYPE);
await tm.getByRole('button', { name: /新\s*增/ }).click();
await p.waitForTimeout(1500);
const hasNew = await tm.getByText(TYPE).first().isVisible().catch(() => false);
check.push(['新增类型出现在字典表', hasNew]);
await p.screenshot({ path: `${OUT}/E2-type-added.png` });
await tm.getByRole('button', { name: /关\s*闭/ }).click();
await p.waitForTimeout(700);

/* 3. 列表行内应用新类型 */
const tr = p.locator('tr').filter({ hasText: MODEL }).first();
await p.waitForTimeout(500);
const sel = tr.locator('.model-category-select').first();
await sel.click();
await p.waitForTimeout(400);
await sel.locator('input').fill(TYPE);
await p.waitForTimeout(500);
await p.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').filter({ hasText: TYPE }).first().click();
await p.waitForTimeout(1800);
const uiVal = (await sel.textContent())?.trim();
const detail = await (await fetch(`${API}/models/${created.id}`, { headers: auth })).json();
log('apply ui=', uiVal, 'api=', detail.category, 'errs=', errs.slice(-3));
await p.screenshot({ path: `${OUT}/E3a-applied.png` });
check.push(['模型行内应用新类型', detail.category === TYPE]);

/* 4. 上传向导下拉含新类型 */
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const wiz = p.locator('.ant-modal').filter({ hasText: '上传模型（分步向导）' });
await wiz.waitFor({ state: 'visible' });
await wiz.locator('input[type=file]').setInputFiles(path.join('D:/HBuilderProjects/web3D/models/可爱玩偶', 'robot-head.spz'));
await p.waitForTimeout(700);
await wiz.locator('.ant-select').first().click();
await p.waitForTimeout(300);
await wiz.locator('.ant-select').first().locator('input').fill(TYPE);
await p.waitForTimeout(500);
const optVisible = await p.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').filter({ hasText: TYPE }).first().isVisible().catch(() => false);
await p.keyboard.press('Escape');
check.push(['上传向导下拉含新类型', optVisible]);
await p.screenshot({ path: `${OUT}/E3-wizard-type.png` });
await p.keyboard.press('Escape');
await wiz.locator('.ant-modal-close').click();
await p.waitForTimeout(600);

/* 5. 删除保护 + 删除 */
await p.getByRole('button', { name: '类型管理' }).click();
const tm2 = p.locator('.ant-modal').filter({ hasText: '类型字典管理' });
await tm2.waitFor({ state: 'visible' });
await p.waitForTimeout(800);
const row = tm2.locator('tbody tr').filter({ hasText: TYPE }).first();
await row.getByRole('button', { name: /删\s*除/ }).click();
await p.locator('.ant-popconfirm').getByRole('button', { name: /确\s*定|OK/ }).click().catch(() => {});
await p.waitForTimeout(1200);
const stillThere = await tm2.getByText(TYPE).first().isVisible().catch(() => false);
check.push(['使用中删除被拒(仍存在)', stillThere]);

// 清掉模型 → 再删类型应成功（UI 已验证"使用中被拒"，这里用同一接口验证解除引用后可删）
if (created?.id) await fetch(`${API}/models/${created.id}`, { method: 'DELETE', headers: auth });
const allTypes = await (await fetch(`${API}/model-categories?include_disabled=true`, { headers: auth })).json();
const mine = (allTypes.data || []).find((x) => x.label === TYPE || x.code === TYPE);
const delRes = mine ? await fetch(`${API}/model-categories/${mine.id}`, { method: 'DELETE', headers: auth }) : null;
check.push(['无引用后删除成功', !!delRes && delRes.status === 200]);

console.log('\n===== E CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ pageErrors: errs.slice(0, 5), baseRows, type: TYPE, model: MODEL }));
await b.close();
