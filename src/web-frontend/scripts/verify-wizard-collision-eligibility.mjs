/**
 * 第 3 步：①探针判定"不适用/已有碰撞体"的模型自动取消勾选并禁用 ②逐模型「地面填充」覆盖右侧通用值
 *
 * 用户诉求：
 *   - 列表里已经分析了不合适碰撞的模型，提交步骤应当自动识别，避免用户无脑提交白烧资源；
 *   - 地面填充不应只有右侧一个通用值：左侧每行可单独选，未选则跟随通用。
 *
 * 判据：
 *  1. collision.reason=horizontal_too_small ⇒ 开关自动关闭且禁用、状态=不适用；
 *  2. has_collision=true ⇒ 开关关闭且禁用、状态=已有；
 *  3. 无探针数据 ⇒ 开关保持开、状态=未分析；
 *  4. 把唯一勾选行的「地面填充」改成"室内" ⇒ 提交请求 opts.fill_mode='room'。
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const OUT = 'tests/out/wizard-e2e';
const NAME_SMALL = '碰撞判定验收·太小';
const NAME_HAS = '碰撞判定验收·已有';
const NAME_OK = '碰撞判定验收·正常';
const MODEL_URL = '/static-models/robot-head.spz';
const check = [];
const ok = (n, c, e = '') => check.push([n, !!c, e]);

const list = async () => (await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json()).data || [];
const cleanup = async () => {
  for (const m of await list()) if ((m.name || '').startsWith('碰撞判定验收')) await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H });
};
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
await mk(NAME_SMALL, { has_collision: false, eligible: false, reason: 'horizontal_too_small', horizontal: [1.2, 0.9] });
await mk(NAME_HAS, { has_collision: true, eligible: true, reason: 'ready', horizontal: [12, 9] });
await mk(NAME_OK, null);

const b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
  localStorage.removeItem('web3d:upload-wizard-drafts:v1');
}, tok);
const p = await ctx.newPage();
const posts = [];
p.on('request', (r) => { if (r.method() === 'POST' && /collision/i.test(r.url())) posts.push({ url: r.url(), body: r.postData() }); });
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);

// 队列只保留这三个模型
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
await modal.waitFor({ state: 'visible' });
const keep = [NAME_SMALL, NAME_HAS, NAME_OK];
for (let i = 0; i < 30; i += 1) {
  const inputs = modal.locator('input.ant-input');
  const n = await inputs.count();
  let removed = false;
  for (let j = 0; j < n; j += 1) {
    const v = await inputs.nth(j).inputValue().catch(() => '');
    if (v && !keep.includes(v)) {
      const del = modal.locator('button:has(.anticon-delete)').nth(j);
      if (await del.count()) { await del.click({ force: true }); removed = true; break; }
    }
  }
  if (!removed) break;
  await p.waitForTimeout(200);
}
const resume = modal.getByRole('button', { name: /继续处理这些模型/ });
if (await resume.count()) await resume.first().click();
await modal.getByText('模型姿态', { exact: true }).waitFor({ timeout: 20000 });
await p.waitForTimeout(3000);

// 走完 3 个模型的预览 → 第 3 步
await p.screenshot({ path: `${OUT}/S0-before-step3.png` });
for (let i = 0; i < 8; i += 1) {
  if ((await modal.locator('button[role="switch"][data-want-collision]').count()) > 0) break;
  const next = modal.getByRole('button', { name: /保存并下一个/ });
  if (!(await next.count())) { await p.screenshot({ path: `${OUT}/S0-fail-nav.png` }); break; }
  await next.first().click({ force: true }).catch(() => {});
  await p.waitForTimeout(1800);
}
// 等探针回填（getById ×3）
let swCount = 0;
for (let i = 0; i < 20; i += 1) {
  await p.waitForTimeout(600);
  swCount = await modal.locator('button[role="switch"][data-want-collision]').count();
  const tag = await modal.getByText('不适用', { exact: true }).count();
  if (swCount >= 3 && tag > 0) break;
}
ok(`第 3 步渲染 3 行开关（实际 ${swCount}）`, swCount >= 3);

const rowOf = (name) => modal.locator('tr').filter({ hasText: name }).first();
const swOf = (name) => rowOf(name).locator('button[role="switch"]').first();
const rowState = async (name) => (await rowOf(name).innerText().catch(() => '')).replace(/\s/g, '');

const tagIn = async (name, text) => (await rowOf(name).getByText(text, { exact: true }).count()) > 0;
ok('太小模型：状态=不适用', await tagIn(NAME_SMALL, '不适用'));
ok('太小模型：开关自动关闭且禁用',
  (await swOf(NAME_SMALL).getAttribute('aria-checked')) === 'false' && (await swOf(NAME_SMALL).isDisabled()));

ok('已有碰撞体：状态=已有', await tagIn(NAME_HAS, '已有'));
ok('已有碰撞体：开关自动关闭且禁用',
  (await swOf(NAME_HAS).getAttribute('aria-checked')) === 'false' && (await swOf(NAME_HAS).isDisabled()));

ok('无探针模型：开关保持开启', (await swOf(NAME_OK).getAttribute('aria-checked')) === 'true');
ok('无探针模型：状态=未检测', await tagIn(NAME_OK, '未检测'));

// 逐模型地面填充：把唯一勾选行改成"室内"
await rowOf(NAME_OK).locator('.ant-select').first().click();
await p.waitForTimeout(400);
await p.locator('.ant-select-dropdown:visible .ant-select-item-option', { hasText: '室内' }).first().click();
await p.waitForTimeout(600);

posts.length = 0;
await modal.getByRole('button', { name: /提交碰撞/ }).click();
await p.waitForTimeout(4000);
const submits = posts.filter((x) => /build-collision/.test(x.url));
const payloads = submits.map((x) => { try { return JSON.parse(x.body); } catch { return null; } }).filter(Boolean);
const allIds = payloads.flatMap((x) => x.model_ids || []);
ok('提交只含"正常"模型（太小/已有都被自动排除）', allIds.length === 1, JSON.stringify(allIds));
ok("逐模型覆盖生效：opts.fill_mode='room'", payloads.some((x) => x.opts && x.opts.fill_mode === 'room'), JSON.stringify(payloads.map((x) => x.opts)));
await p.screenshot({ path: `${OUT}/S1-collision-eligibility.png` });

console.log('\n===== COLLISION ELIGIBILITY / FILL CHECKLIST =====');
for (const [n, pass, e] of check) console.log(pass ? 'PASS' : 'FAIL', '-', n, e ? `| ${e}` : '');
console.log(JSON.stringify({ pass: check.filter((c) => c[1]).length, total: check.length }));
await b.close();
await cleanup();
process.exit(check.every((c) => c[1]) ? 0 : 1);
