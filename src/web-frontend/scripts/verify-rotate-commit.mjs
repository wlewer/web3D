import pw from 'playwright-core';
import fs from 'node:fs';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const auth = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const s = await (await fetch(`${API}/models/`, { method: 'POST', headers: auth, body: JSON.stringify({ name: '旋转提交验证', category: 'other', format: 'spz', model_url: '/static-models/robot-head.spz', file_size: 1 }) })).json();
const b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((t) => { localStorage.setItem('access_token', t.access_token); localStorage.setItem('refresh_token', t.refresh_token); localStorage.setItem('user_info', JSON.stringify(t.user_info)); localStorage.removeItem('web3d:upload-wizard-drafts:v1'); }, tok);
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
await modal.waitFor({ state: 'visible' });
await modal.locator('.ant-modal-footer button.ant-btn-primary').click();
await modal.getByText('旋转工具', { exact: true }).waitFor({ timeout: 20000 });
await p.waitForTimeout(5000);
// 用快捷按钮提交（等价于旋转盘 commit 路径），不拖拽不重载
await modal.getByRole('button', { name: 'Z 0°' }).click();
let rot = null;
for (let i = 0; i < 20; i += 1) {
  const d = await (await fetch(`${API}/models/${s.id}`, { headers: auth })).json();
  rot = d?.metadata_json?.renderConfig?.modelTransform?.rotation || null;
  if (rot) break;
  await p.waitForTimeout(1000);
}
const label = (await modal.locator('text=/引擎默认|X \d/').first().textContent().catch(() => '')) || '';
console.log(JSON.stringify({ rot, label }));
await b.close();
await fetch(`${API}/models/${s.id}`, { method: 'DELETE', headers: auth });
