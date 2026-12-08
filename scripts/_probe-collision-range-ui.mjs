import { chromium } from 'playwright';

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

// 只拦截「保存基础信息」的 PUT：测试导航不落任何写操作
const writes = [];
await p.route('**/api/v1/models/**', async (route) => {
  if (route.request().method() === 'PUT') {
    writes.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'probe' }) });
  }
  return route.continue();
});

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2500);
const ins = p.locator('input:not([type=hidden])');
if (await ins.count() >= 2) {
  await ins.nth(0).fill('admin');
  await ins.nth(1).fill('Admin123456');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(3500);
}
await p.goto('http://localhost:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3000);

const openBtn = p.getByRole('button', { name: /上传模型|继续上传/ }).first();
await openBtn.click();
await p.waitForTimeout(1200);
const modal = p.locator('.ant-modal-content');
const footer = p.locator('.ant-modal-footer');
const step0 = await modal.innerText();
console.log('step0 has队列=', /队列|待完善|已入库/.test(step0));
await p.screenshot({ path: 'scripts/_ui-wizard-step1.png' });

// 进入下一步（无新文件时=继续下一步）
const go = footer.getByRole('button', { name: /继续下一步|跳过上传/ }).first();
if (await go.count()) { await go.click({ timeout: 5000 }).catch(() => {}); await p.waitForTimeout(1500); }

// 逐模型 保存并下一个，直到第 2 步（预览）
for (let i = 0; i < 20; i += 1) {
  if (await p.locator('.ant-steps-item-active:has-text("预览")').count()) break;
  const nx = footer.getByRole('button', { name: '保存并下一个' }).first();
  if (!(await nx.count())) break;
  await nx.click({ timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(900);
}
const step2Ready = await p.locator('.ant-steps-item-active:has-text("预览")').count();
console.log('reached step2=', !!step2Ready);

// ★ XYZ 手动输入：三个旋转轴必须是 input（不是只读 span）
const xIn = p.locator('input[data-axis="X"]').first();
const yIn = p.locator('input[data-axis="Y"]').first();
const zIn = p.locator('input[data-axis="Z"]').first();
const isInput = (await xIn.count()) === 1 && (await yIn.count()) === 1 && (await zIn.count()) === 1;
console.log('rotation inputs=', isInput);
if (isInput) {
  await xIn.fill('12.3');
  await xIn.press('Tab');
  await p.waitForTimeout(400);
  const v = await xIn.inputValue();
  const dirty = await modal.innerText();
  console.log('X typed=', v, '| 未保存=', dirty.includes('未保存'));
  // 位移也可编辑
  const px = p.locator('input[data-pos-axis="X"]').first();
  console.log('position input=', (await px.count()) === 1);
}
await p.screenshot({ path: 'scripts/_ui-wizard-step2.png' });

// 先撤销刚才的手输姿态（有未保存姿态时离开模型会被拦）
const undo = p.getByRole('button', { name: /撤\s*销/ }).first();
if (await undo.count()) { await undo.click({ timeout: 3000 }).catch(() => {}); await p.waitForTimeout(500); }
console.log('after undo 未保存=', (await modal.innerText()).includes('未保存'));

// 逐个模型「保存并下一个」，直到进入第 3 步（碰撞参数）
for (let i = 0; i < 10; i += 1) {
  if ((await modal.innerText()).includes('墙体方案')) break;
  const nb = footer.getByRole('button', { name: '保存并下一个' }).first();
  if (!(await nb.count())) { console.log('no footer save btn; all=', await p.getByRole('button', { name: '保存并下一个' }).count()); break; }
  await nb.click({ timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(2400);
  const ft = await footer.innerText().catch(() => '');
  console.log('loop', i, 'footer=', ft.replace(/\s+/g, ' ').slice(0, 80), '| stepTxt=', (await modal.innerText()).replace(/\s+/g, ' ').match(/第 \d+ \/ \d+ 个：[^ ]+/)?.[0] || '-');
}
const body3 = await modal.innerText();
if (!body3.includes('墙体方案')) console.log('step3 snippet=', body3.replace(/\s+/g, ' ').slice(0, 300));
console.log('step3 wallSeg=', body3.includes('墙体方案'), '| light=', body3.includes('轻量·房间'), '| autoRegion=', body3.includes('自动主区域'), '| walkH=', body3.includes('可走层高度'));
await p.screenshot({ path: 'scripts/_ui-wizard-step3.png' });

console.log('intercepted PUTs=', writes.length, '| pageerrors=', errs.slice(0, 3));
await b.close();
