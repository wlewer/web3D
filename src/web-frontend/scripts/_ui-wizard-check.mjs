// 真实后台 UI 检查：注入 admin token → 打开模型列表 → 打开上传向导 → 断言第 1 步字段 → 截图
import pw from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token.json', 'utf8'));
const browser = await pw.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
}, tok);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
const btn = page.getByRole('button', { name: /上传模型/ }).first();
await btn.waitFor({ timeout: 20000 });
await btn.click();
await page.waitForTimeout(800);
const modal = page.locator('.ant-modal').filter({ hasText: '上传模型（分步向导）' });
const visible = await modal.isVisible().catch(() => false);
const facts = visible ? await modal.evaluate((el) => ({
  steps: [...el.querySelectorAll('.ant-steps-item-title')].map((x) => x.textContent?.trim()),
  inputs: el.querySelectorAll('input.ant-input').length,
  selects: el.querySelectorAll('.ant-select').length,
  textareas: el.querySelectorAll('textarea').length,
  taPlaceholder: el.querySelector('textarea')?.getAttribute('placeholder') || '',
  dropText: el.querySelector('.ant-upload-drag')?.textContent?.replace(/\s+/g, ' ').slice(0, 80) || '',
})) : null;
await modal.screenshot({ path: 'tests/out/wizard-real-step1.png' }).catch(() => {});
console.log(JSON.stringify({ visible, facts, errors }, null, 1));
await browser.close();
