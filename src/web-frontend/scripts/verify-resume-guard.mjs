/**
 * 验证 F：中断续传（服务端草稿） + 未填完整禁止通过
 * 1) 全新浏览器（无 localStorage）打开列表 → 按钮应显示"继续上传（待传 N）"（来自 /models/drafts）
 * 2) 打开向导 → 队列从服务端恢复
 * 3) 未填完整的 pending 行 → "通过"按钮禁用
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const OUT = 'tests/out/wizard-e2e';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const check = [];
const API = 'http://127.0.0.1:8000/api/v1';
const auth = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
// 造一个"未填完整"的 pending 行，放到列表第一页顶部，验证通过按钮禁用
const scratch = await (await fetch(`${API}/models/`, {
  method: 'POST', headers: auth,
  body: JSON.stringify({ name: '闸门验证行', category: 'other', format: 'ply', model_url: '/static-models/_none.ply', file_size: 1 }),
})).json().catch(() => ({}));
const b = await pw.chromium.launch({ channel: 'chrome', headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
  // 关键：不写任何 drafts，模拟换设备/清缓存
}, tok);
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);

const btn = p.getByRole('button', { name: /上传模型|继续上传/ }).first();
const label = (await btn.textContent())?.trim();
check.push(['无本地缓存也显示待传（服务端草稿）', !!label && /待传\s*\d+/.test(label)]);
await p.screenshot({ path: `${OUT}/F1-server-drafts.png` });

await btn.click();
const modal = p.locator('.ant-modal').filter({ hasText: '上传模型（分步向导）' });
await modal.waitFor({ state: 'visible' });
await p.waitForTimeout(1000);
const names = await modal.locator('input.ant-input').evaluateAll((els) => els.map((e) => e.value));
check.push(['向导队列从服务端恢复', names.length > 0]);
await p.screenshot({ path: `${OUT}/F2-resumed-queue.png` });
await modal.locator('.ant-modal-close').click();
await p.waitForTimeout(800);

// 找第一个 pending 且缺海报的行，断言"通过"按钮禁用
const targetRow = p.locator('tbody tr').filter({ hasText: '闸门验证行' }).first();
const gateBtn = targetRow.locator('button:has(.anticon-check-circle)').first();
const hasRow = await targetRow.isVisible().catch(() => false);
const disabledChecked = hasRow ? await gateBtn.isDisabled().catch(() => false) : false;
check.push(['未填完整的行“通过”按钮禁用', hasRow && disabledChecked]);
const rowCount = hasRow ? 1 : 0;
await p.screenshot({ path: `${OUT}/F3-approve-gate.png` });

console.log('\n===== F CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ label, names, rowCount, errs: errs.slice(0, 3) }));
await b.close();
if (scratch?.id) await fetch(`${API}/models/${scratch.id}`, { method: 'DELETE', headers: auth });
