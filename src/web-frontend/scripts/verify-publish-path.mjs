import pw from 'playwright-core';
import fs from 'node:fs';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const clean = async () => {
  const l = await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json();
  for (const m of l.data || []) if (m.name === '提交路径验证') await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H });
};
await clean();
const s = await (await fetch(`${API}/models/`, { method: 'POST', headers: H, body: JSON.stringify({ name: '提交路径验证', description: '', category: 'other', format: 'spz', model_url: '/static-models/robot-head.spz', file_size: 1 }) })).json();

const b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((t) => { localStorage.setItem('access_token', t.access_token); localStorage.setItem('refresh_token', t.refresh_token); localStorage.setItem('user_info', JSON.stringify(t.user_info)); localStorage.removeItem('web3d:upload-wizard-drafts:v1'); }, tok);
const p = await ctx.newPage();
const errs = []; const slow = [];
p.on('pageerror', e => errs.push(String(e).slice(0,160)));
p.on('response', r => { if (r.url().includes('/api/v1/') && r.status() >= 400) errs.push(`${r.status()} ${r.request().method()} ${r.url()}`); });
p.on('requestfinished', async r => { const t = r.timing(); if (r.url().includes('/api/v1/') && t.responseEnd > 3000) slow.push(`${Math.round(t.responseEnd)}ms ${r.method()} ${r.url().replace(/^.*\/api\/v1/, '')}`); });
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
await modal.waitFor({ state: 'visible' });
// 队列里可能有其他待发布模型：移除（不删库），只留本次验证模型
for (let i = 0; i < 20; i += 1) {
  const rows = modal.locator('div').filter({ has: modal.locator('input.ant-input') });
  const inputs = modal.locator('input.ant-input');
  const n = await inputs.count();
  let removed = false;
  for (let j = 0; j < n; j += 1) {
    const v = await inputs.nth(j).inputValue().catch(() => '');
    if (v && v !== '提交路径验证') {
      const del = modal.locator('button:has(.anticon-delete)').nth(j);
      if (await del.count()) { await del.click(); removed = true; break; }
    }
  }
  if (!removed) break;
  await p.waitForTimeout(150);
}
await modal.locator('.ant-modal-footer button.ant-btn-primary').click();
await modal.getByText('模型姿态', { exact: true }).waitFor({ timeout: 20000 });
await p.waitForTimeout(6000);
await modal.getByRole('button', { name: /用当前视角抓拍/ }).click();
await modal.locator('.ant-tag').filter({ hasText: '已设' }).first().waitFor({ timeout: 30000 }).catch(() => {});
await p.waitForTimeout(1000);
for (let i = 0; i < 10; i++) { if (await modal.getByText('为这批模型生成碰撞体').isVisible().catch(()=>false)) break; const n = modal.getByRole('button', { name: /保存并下一个/ }); if (!(await n.count())) break; await n.click(); await p.waitForTimeout(700); }
if (await modal.getByText('为这批模型生成碰撞体').isVisible().catch(()=>false)) { await modal.getByRole('button', { name: /跳\s*过/ }).click(); await p.waitForTimeout(1200); }
const at4 = await modal.locator('.ant-table-row').first().waitFor({ timeout: 10000 }).then(()=>true).catch(()=>false);
if (at4) {
  await modal.getByRole('button', { name: /发布\s*\d+\s*个并完成/ }).click();
  await p.waitForTimeout(6000);
}
const toast = await p.locator('.ant-message').innerText().catch(()=> '');
const closed = !(await modal.isVisible().catch(()=>false));
await p.screenshot({ path: 'tests/out/wizard-e2e/K1-publish.png' });
console.log(JSON.stringify({ at4, closed, toast, errs: errs.slice(0,6), slow: slow.slice(0,6) }));
await b.close();
await clean();
