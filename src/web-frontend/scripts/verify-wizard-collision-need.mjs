/**
 * 第 3 步：①单体/雕塑自动判定"无需碰撞"并关闭开关 ②没有勾选时只有「下一步」③第 4 步碰撞列只显示 是/否
 *
 * 用户诉求：
 *   - 第 3 步不生成碰撞时，按钮不该叫「跳过」，应是「下一步」；
 *   - 单体小模型/雕塑本来就不需要碰撞，应自动判断并关闭；只有房间/户外场景需要；
 *   - 第 4 步列表的"碰撞"列在提交时根本还没生成，应只表达"是否需要"，即 是/否。
 *
 * 判据：
 *  1. scene_type=object 的模型：开关自动关闭 + 状态「无需碰撞」；
 *  2. scene_type=indoor 的模型：开关保持开启 + 状态「待生成」；
 *  3. 全部关掉后：footer 不再出现「提交碰撞」，只有「下一步」；
 *  4. 进入第 4 步：碰撞列 单体/房间=否、未勾选=是（是/否，不显示"未生成"）。
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const OUT = 'tests/out/wizard-e2e';
const N_OBJ = '碰撞判断·单体雕塑';
const N_ROOM = '碰撞判断·房间';
const N_NONE = '碰撞判断·无探针';
const MODEL_URL = '/static-models/robot-head.spz';
const check = [];
const ok = (n, c, e = '') => check.push([n, !!c, e]);

const list = async () => (await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json()).data || [];
const cleanup = async () => { for (const m of await list()) if ((m.name || '').startsWith('碰撞判断')) await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H }); };
const mk = async (name, collision) => {
  const r = await (await fetch(`${API}/models/`, {
    method: 'POST', headers: H,
    body: JSON.stringify({
      name, category: 'other', format: 'spz', model_url: MODEL_URL, file_size: 1,
      ...(collision ? { metadata_json: { collision } } : {}),
    }),
  })).json();
  if (!r?.id) throw new Error('创建失败: ' + name);
  return r;
};

await cleanup();
await mk(N_OBJ, { scene_type: 'object', size: [3, 2.2, 3], horizontal: [3, 3], eligible: true, reason: 'ready_to_generate' });
await mk(N_ROOM, { scene_type: 'indoor', size: [12, 3, 9], horizontal: [12, 9], eligible: true, reason: 'ready_to_generate' });
await mk(N_NONE, null);

const b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
  localStorage.removeItem('web3d:upload-wizard-drafts:v1');
}, tok);
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);

const openBtn = p.getByRole('button', { name: /上传模型|继续上传/ }).first();
await openBtn.waitFor({ state: 'visible', timeout: 30000 });
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
for (let i = 0; i < 4; i += 1) {
  await openBtn.click().catch(() => {});
  if (await modal.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false)) break;
  await p.waitForTimeout(1200);
}
// 队列只保留这三个
for (let i = 0; i < 40; i += 1) {
  const inputs = modal.locator('input.ant-input');
  const n = await inputs.count();
  let removed = false;
  for (let j = 0; j < n; j += 1) {
    const v = await inputs.nth(j).inputValue().catch(() => '');
    if (v && ![N_OBJ, N_ROOM, N_NONE].includes(v)) {
      const del = modal.locator('button:has(.anticon-delete)').nth(j);
      if (await del.count()) { await del.click({ force: true }); removed = true; break; }
    }
  }
  if (!removed) break;
  await p.waitForTimeout(200);
}
const resume = modal.getByRole('button', { name: /继续处理这些模型/ });
console.log('resumeBtn count=', await resume.count());
if (await resume.count()) await resume.first().click();
await p.waitForTimeout(1500);
await p.screenshot({ path: `${OUT}/W0-debug.png` });
const step2ok = await modal.getByText('模型姿态', { exact: true }).waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
if (!step2ok) {
  console.log('modal text:', (await modal.innerText().catch(() => '')).split(String.fromCharCode(10)).join(' ').slice(0, 300));
  throw new Error('未进入第 2 步');
}
await p.waitForTimeout(3000);
// 走到第 3 步
for (let i = 0; i < 10; i += 1) {
  if ((await modal.locator('button[role="switch"][data-want-collision]').count()) > 0) break;
  const next = modal.getByRole('button', { name: /保存并下一个/ });
  if (!(await next.count())) break;
  await next.first().click({ force: true });
  await p.waitForTimeout(1700);
}
let swCount = 0;
for (let i = 0; i < 20; i += 1) {
  await p.waitForTimeout(600);
  swCount = await modal.locator('button[role="switch"][data-want-collision]').count();
  if (swCount >= 3 && (await modal.getByText('无需碰撞', { exact: true }).count()) > 0) break;
}
ok(`第 3 步渲染 3 行（实际 ${swCount}）`, swCount >= 3);

const rowOf = (name) => modal.locator('tr').filter({ hasText: name }).first();
const swOf = (name) => rowOf(name).locator('button[role="switch"]').first();
const tagIn = async (name, text) => (await rowOf(name).getByText(text, { exact: true }).count()) > 0;

ok('单体雕塑：状态=无需碰撞', await tagIn(N_OBJ, '无需碰撞'));
ok('单体雕塑：开关自动关闭', (await swOf(N_OBJ).getAttribute('aria-checked')) === 'false');
ok('房间：开关保持开启', (await swOf(N_ROOM).getAttribute('aria-checked')) === 'true');
ok('房间：状态=待生成', await tagIn(N_ROOM, '待生成'));
const selected = await modal.getByText(/已选\s*\d+/).innerText().catch(() => '');
ok('已选=2（房间+未检测，单体被排除）', selected.replace(/\s/g, '') === '已选2', selected);
await p.screenshot({ path: `${OUT}/W1-step3-auto-need.png` });

// 房间、无探针都关掉 → 全不勾，只剩「下一步」
await swOf(N_ROOM).click({ force: true });
await p.waitForTimeout(400);
await swOf(N_NONE).click({ force: true });
await p.waitForTimeout(600);
ok('全不勾时「提交碰撞」消失', (await modal.getByRole('button', { name: /提交碰撞/ }).count()) === 0);
ok('全不勾时出现「下一步」', (await modal.getByRole('button', { name: /^下一步$/ }).count()) > 0);
// 再把"无探针"重新勾上（用于验证第 4 步显示"是"）
await swOf(N_NONE).click({ force: true });
await p.waitForTimeout(500);
await modal.getByRole('button', { name: /^下一步$/ }).first().click();
await p.waitForTimeout(2500);

// 第 4 步：碰撞列 是/否
const atStep4 = await modal.locator('.ant-table-row').count() > 0;
ok('进入第 4 步（表格可见）', atStep4);
const rowText = async (name) => (await rowOf(name).innerText().catch(() => '')).replace(/\s/g, '');
const tObj = await rowText(N_OBJ);
const tRoom = await rowText(N_ROOM);
const tNone = await rowText(N_NONE);
ok('第 4 步：单体=否', tObj.includes('否') && !tObj.includes('未生成'), tObj.slice(-30));
ok('第 4 步：房间（刚关掉）=否', tRoom.includes('否') && !tRoom.includes('未生成'), tRoom.slice(-30));
ok('第 4 步：未勾选（未检测）=是', tNone.includes('是') && !tNone.includes('未生成'), tNone.slice(-30));
await p.screenshot({ path: `${OUT}/W2-step4-need-col.png` });

console.log('\n===== COLLISION NEED CHECKLIST =====');
for (const [n, pass, e] of check) console.log(pass ? 'PASS' : 'FAIL', '-', n, e ? `| ${e}` : '');
console.log(JSON.stringify({ pass: check.filter((c) => c[1]).length, total: check.length }));
await b.close();
await cleanup();
process.exit(check.every((c) => c[1]) ? 0 : 1);
