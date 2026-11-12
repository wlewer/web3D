/**
 * 布局验收（100% 缩放，1920×1080）：四步均需 footer 可见、无需浏览器缩放
 * 检查：模态框高度、footer 按钮在视口内、第2步旋转工具可见、第3步紧凑且可"上一步"
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const OUT = 'tests/out/wizard-e2e';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const check = [];
const API = 'http://127.0.0.1:8000/api/v1';
const auth = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
// 造一个 pending 草稿（无海报/介绍），保证可进入第 2 步
// 清理上次崩溃残留
try {
  const l = await (await fetch(`${API}/models?page=1&page_size=100`, { headers: auth })).json();
  for (const m of l.data || []) if (m.name === '布局验收草稿') await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: auth });
} catch { /* ignore */ }
const scratch = await (await fetch(`${API}/models/`, {
  method: 'POST', headers: auth,
  body: JSON.stringify({ name: '布局验收草稿', category: 'other', format: 'ply', model_url: '/static-models/_none.ply', file_size: 1 }),
})).json().catch(() => ({}));
const b = await pw.chromium.launch({ channel: 'chrome', headless: true });
const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
}, tok);
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);

const btn = p.getByRole('button', { name: /上传模型|继续上传/ }).first();
await btn.click();
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
await modal.waitFor({ state: 'visible' });
await p.waitForTimeout(800);

const box = async () => (await modal.locator('.ant-modal-content').boundingBox()) || { height: 0, y: 0 };
const inViewport = async (sel) => {
  const b2 = await modal.locator(sel).first().boundingBox().catch(() => null);
  return !!b2 && b2.y >= 0 && b2.y + b2.height <= 1080;
};

// step1
let bx = await box();
await p.screenshot({ path: `${OUT}/G1-step1-100.png` });
check.push(['G 第1步高度≤900且底部按钮可见', bx.height <= 900 && await inViewport('.ant-modal-footer button')]);
check.push(['G 步骤条在模态框最顶部（标题区）', await modal.locator('.ant-modal-header .ant-steps').isVisible().catch(() => false)]);
check.push(['G 已去掉左上角说明文案', (await modal.getByText('每一步只填必须由人决定的内容').count()) === 0]);

// step2 via 跳过上传
const skipBtn = modal.getByRole('button', { name: /跳过上传/ });
if (await skipBtn.count()) {
  await skipBtn.first().click();
} else {
  // 队列里只有已入库草稿时，主按钮即"继续下一步"
  await modal.locator('.ant-modal-footer button.ant-btn-primary').click();
}
const enteredStep2 = await modal.getByText('模型姿态', { exact: true }).waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
check.push(['G 第2步可进入', enteredStep2]);
await modal.getByText('模型姿态', { exact: true }).waitFor({ timeout: 10000 }).catch(() => {});
await p.waitForTimeout(4000);
bx = await box();
await p.screenshot({ path: `${OUT}/G2-step2-100.png` });
check.push(['G 第2步高度≤920', bx.height <= 920]);
const step2Frame = await modal.locator('iframe').first().boundingBox();
const segBox = await modal.locator('.ant-segmented').first().boundingBox();
const rotBtnBox = await modal.getByRole('button', { name: /放大画布|还原布局/ }).first().boundingBox();
check.push(['G 设备切换浮在画布内左上角', !!segBox && !!step2Frame && segBox.y <= step2Frame.y + 44 && segBox.x <= step2Frame.x + 40]);
check.push(['G 旋转/放大按钮浮在画布内右上角', !!rotBtnBox && !!step2Frame && rotBtnBox.y <= step2Frame.y + 44 && rotBtnBox.x + rotBtnBox.width >= step2Frame.x + step2Frame.width - 40]);
check.push(['G 第2步 footer 已隐藏（按钮移到海报下）', (await modal.locator('.ant-modal-footer').count()) === 0]);
const nextBtn2 = await modal.getByRole('button', { name: /保存并下一个/ }).first().boundingBox();
check.push(['G 保存/上一步 在海报区（画布右侧）下方', !!nextBtn2 && !!step2Frame && nextBtn2.x > step2Frame.x + step2Frame.width]);
check.push(['G 旋转工具/开场画面可见', await modal.getByText('模型姿态', { exact: true }).isVisible().catch(() => false) && await modal.getByText('开场画面').first().isVisible().catch(() => false)]);
check.push(['G 设备切换=三个图标（画布上方、无中文）', (await modal.getByText('手机竖屏').count()) === 0 && (await modal.locator('.ant-segmented').first().locator('.ant-segmented-item').count()) === 3]);
check.push(['G 队列在画布下方（横排）', await (async () => {
  const q = await modal.getByText('队列').first().boundingBox();
  const f = await modal.locator('iframe').first().boundingBox();
  return !!q && !!f && q.y > f.y + f.height - 4;
})()]);

// 走到 step3（逐条保存并下一个，直到出现碰撞）
for (let i = 0; i < 15; i += 1) {
  if (await modal.getByText('为这批模型生成碰撞体').isVisible().catch(() => false)) break;
  const next = modal.getByRole('button', { name: /保存并下一个/ });
  if (!(await next.count())) break;
  await next.click();
  await p.waitForTimeout(900);
}
const atStep3 = await modal.getByText('为这批模型生成碰撞体').isVisible().catch(() => false);
bx = await box();
await p.screenshot({ path: `${OUT}/G3-step3-100.png` });
check.push(['G 第3步紧凑（高度≤620）', atStep3 && bx.height <= 620]);
check.push(['G 第3步有"上一步"', atStep3 && await modal.getByRole('button', { name: /上\s*一\s*步/ }).isVisible().catch(() => false)]);

// 上一步回到 step2
if (atStep3) {
  await modal.getByRole('button', { name: /上\s*一\s*步/ }).click();
  await p.waitForTimeout(1200);
}
check.push(['G 第3步可返回第2步', await modal.getByText('模型姿态', { exact: true }).isVisible().catch(() => false)]);

// 走到第4步：再次保存并下一个到 step3，然后"跳过"
for (let i = 0; i < 15; i += 1) {
  if (await modal.getByText('为这批模型生成碰撞体').isVisible().catch(() => false)) break;
  const next = modal.getByRole('button', { name: /保存并下一个/ });
  if (!(await next.count())) break;
  await next.click();
  await p.waitForTimeout(700);
}
if (await modal.getByText('为这批模型生成碰撞体').isVisible().catch(() => false)) {
  await modal.getByRole('button', { name: /跳\s*过/ }).click();
  await p.waitForTimeout(1500);
}
const atStep4 = await modal.locator('.ant-table-row').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
bx = await box();
await p.screenshot({ path: `${OUT}/G4-step4-100.png` });
const publishBtnVisible = await modal.getByRole('button', { name: /发布\s*\d+\s*个并完成/ }).isVisible().catch(() => false);
check.push(['G 第4步表格+底部发布按钮可见', atStep4 && publishBtnVisible && bx.height <= 950]);

console.log('\n===== G CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ heightStep2: (await box()).height, errs: errs.slice(0, 3) }));
await b.close();
if (scratch?.id) await fetch(`${API}/models/${scratch.id}`, { method: 'DELETE', headers: auth });
