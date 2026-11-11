/**
 * I：旋转盘拖动（实时 wb:model-rotate → 松手落库）+ 预览窗口"小窗口"切换
 */
import pw from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'tests/out/wizard-e2e';
const ROOT = 'D:/HBuilderProjects/web3D/models/可爱玩偶';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const auth = { Authorization: `Bearer ${tok.access_token}` };
const check = [];
const b = await pw.chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 } });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
  localStorage.removeItem('web3d:upload-wizard-drafts:v1');
  localStorage.removeItem('web3d:wizard-preview-size');
}, tok);
const p = await ctx.newPage();
const errs = [];
const rotMsgs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
await p.exposeFunction('__onRot', (d) => rotMsgs.push(d));
await p.addInitScript(() => {
  window.addEventListener('message', (e) => { if (e.data && e.data.type === 'wb:model-rotate-done') window.__onRot(e.data.rotation); });
});

await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = p.locator('.ant-modal').filter({ hasText: '上传模型（分步向导）' });
await modal.waitFor({ state: 'visible' });
for (let i = 0; i < 20; i += 1) {
  if (!(await modal.locator('button:has(.anticon-delete)').count())) break;
  await modal.locator('button:has(.anticon-delete)').first().click();
  await p.waitForTimeout(120);
}
await modal.locator('input[type=file]').setInputFiles(path.join(ROOT, 'robot-head.spz'));
await p.waitForTimeout(500);
await modal.locator('input.ant-input').first().fill('旋转盘验证·机器人头');
await modal.locator('textarea').first().fill('旋转盘与窗口尺寸验收');
await modal.getByRole('button', { name: /上传 1 个并继续/ }).click();
await modal.getByText('旋转工具').waitFor({ timeout: 120000 });
await p.waitForTimeout(7000);

// 旋转盘拖动
const pad = modal.getByText('拖动旋转').first();
const padBox = await pad.boundingBox();
check.push(['I 旋转盘可见', !!padBox]);
if (padBox) {
  await p.mouse.move(padBox.x + padBox.width / 2, padBox.y + padBox.height / 2);
  await p.mouse.down();
  await p.mouse.move(padBox.x + padBox.width / 2 + 60, padBox.y + padBox.height / 2 + 30, { steps: 8 });
  await p.mouse.up();
}
await p.waitForTimeout(5000); // 松手后 PUT + iframe 重载
check.push(['I 拖动有实时引擎回执', rotMsgs.length >= 2]);
const poseText = (await modal.getByText('拖动旋转').first().locator('..').textContent().catch(() => '')) || '';
check.push(['I 松手后姿态已更新', /Z\s*\d+/.test(poseText) && !poseText.includes('Z 180')]);
await p.screenshot({ path: `${OUT}/I1-rotate-pad.png` });

// 小窗口
const frame = modal.locator('iframe').first();
const before = await frame.boundingBox();
await modal.getByText('小窗口').click();
await p.waitForTimeout(1000);
const after = await frame.boundingBox();
check.push(['I 切"小窗口"后画布确实变窄', !!before && !!after && after.width < before.width - 40]);
await p.screenshot({ path: `${OUT}/I2-compact-preview.png` });

// 落库核对
const list = await (await fetch(`${API}/models?page=1&page_size=50`, { headers: auth })).json();
const row = (list.data || []).find((m) => m.name === '旋转盘验证·机器人头');
let rot = null;
if (row) {
  const d = await (await fetch(`${API}/models/${row.id}`, { headers: auth })).json();
  rot = d?.metadata_json?.renderConfig?.modelTransform?.rotation || null;
}
check.push(['I modelTransform 已落库（X 或 Z 非默认）', !!rot && (Math.abs(rot[2] - Math.PI) > 0.05 || Math.abs(rot[0]) > 0.05)]);

console.log('\n===== I CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ rotMsgs: rotMsgs.slice(-4), poseText, rot, errs: errs.slice(0, 4) }));
await b.close();
if (row) await fetch(`${API}/models/${row.id}`, { method: 'DELETE', headers: auth });
