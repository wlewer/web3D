/**
 * H：第2步预览缩放按钮（wb:zoom）+ 海报放大查看 + iframe 填满预览区
 */
import pw from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'tests/out/wizard-e2e';
const ROOT = 'D:/HBuilderProjects/web3D/models/可爱玩偶';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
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
}, tok);
const p = await ctx.newPage();
const errs = [];
const zoomMsgs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
p.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('[antd: message]')) errs.push(m.text().slice(0, 160)); });
await p.exposeFunction('__onZoom', (d) => zoomMsgs.push(d));
await ctx.addInitScript(() => {
  window.addEventListener('message', (e) => { if (e.data && e.data.type === 'wb:zoom-done') window.__onZoom(e.data.dir); });
});
// 关键：宿主页面收引擎回执
await p.addInitScript(() => {
  window.addEventListener('message', (e) => { if (e.data && e.data.type === 'wb:zoom-done') window.__onZoom(e.data.dir); });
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
await modal.locator('input.ant-input').first().fill('缩放验证·机器人头');
await modal.locator('textarea').first().fill('缩放与海报验收');
await modal.getByRole('button', { name: /上传 1 个并继续/ }).click();
await modal.getByText('旋转工具').waitFor({ timeout: 120000 });
await p.waitForTimeout(8000);

const iframeBox = await modal.locator('iframe').first().boundingBox();
check.push(['H 预览 iframe 填满高度(>380)', !!iframeBox && iframeBox.height > 380]);

// 缩放按钮
await modal.getByRole('button', { name: /放大/ }).click().catch(async () => { await modal.locator('.anticon-zoom-in').first().click(); });
await p.waitForTimeout(400);
await modal.locator('.anticon-zoom-in').first().click();
await modal.locator('.anticon-zoom-out').first().click();
await modal.getByRole('button', { name: /适应/ }).click();
await p.waitForTimeout(1500);
check.push(['H 缩放/适应均有引擎回执', zoomMsgs.length >= 4]);
await p.screenshot({ path: `${OUT}/H1-zoom.png` });

// 抓拍海报 → 点击放大
await modal.getByRole('button', { name: /用当前视角抓拍/ }).click();
const posterOk = await modal.locator('text=已设').first().waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
check.push(['H 抓拍海报成功', posterOk]);
await p.waitForTimeout(800);
const thumb = modal.locator('img[alt="poster"]').first();
const thumbBox = await thumb.boundingBox();
check.push(['H 海报缩略图放大到≥100px', !!thumbBox && thumbBox.width >= 100]);
await thumb.click();
const pm = p.locator('.ant-modal').filter({ hasText: '海报预览' });
const posterModal = await pm.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
check.push(['H 点击海报可放大查看', posterModal]);
await p.screenshot({ path: `${OUT}/H2-poster-large.png` });

console.log('\n===== H CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ zoomMsgs, iframeH: iframeBox?.height, thumbW: thumbBox?.width, errs: errs.slice(0, 4) }));
await b.close();
// 清理测试模型
try {
  const API = 'http://127.0.0.1:8000/api/v1';
  const list = await (await fetch(`${API}/models?page=1&page_size=50`, { headers: { Authorization: `Bearer ${tok.access_token}` } })).json();
  const row = (list.data || []).find((m) => m.name === '缩放验证·机器人头');
  if (row) await fetch(`${API}/models/${row.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok.access_token}` } });
} catch { /* ignore */ }
