/**
 * 上传向导：①待提交任务可恢复 ②碰撞逐模型可选 ③碰撞地面按模型取自第 2 步
 *
 * 用户诉求：
 *   - 第 2 步存了海报 / 没存海报 / 掉线退出 → 再进来能不能接着做？
 *   - 碰撞有时需要有时不需要 → 能不能逐个模型勾？
 *   - 第 2 步已把姿态与高低调好 → 碰撞能不能据此拿到准确地面？
 *
 * 判据（真实接口请求 + 真实 UI 状态）：
 *  1. /models/drafts 必须包含"有海报"的 pending 模型（旧实现只返回无海报的）；
 *  2. 打开向导即可看到恢复的队列，并有一键「继续处理这些模型」；
 *  3. 没存海报关掉再开 / 存了海报关掉再开 / 整台浏览器重开（模拟掉线）→ 队列与海报状态都在；
 *  4. 第 3 步逐模型关掉"需要碰撞"→ 提交请求只含勾选的 id；
 *  5. 逐模型「用实测」→ 该模型分组带 ground_y（= 其第 2 步实测值），其余分组不带（自动）；
 *  6. 队列里"暂时移除"留痕，关掉再开不会被服务端草稿灌回。
 *
 * 依赖：backend/_ui_token_wizard.json
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const OUT = 'tests/out/wizard-e2e';
const NAME_A = '断点续传验收A';
const NAME_B = '断点续传验收B';
const MODEL_URL = '/static-models/robot-head.spz';
const check = [];
const ok = (n, c, e = '') => check.push([n, !!c, e]);

const list = async () => (await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json()).data || [];
const cleanup = async () => {
  for (const m of await list()) if (m.name === NAME_A || m.name === NAME_B) await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H });
};
const mk = async (name) => {
  const r = await (await fetch(`${API}/models/`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name, category: 'other', format: 'spz', model_url: MODEL_URL, file_size: 1 }),
  })).json();
  if (!r?.id) throw new Error('创建测试模型失败: ' + name);
  return r;
};

await cleanup();
const A = await mk(NAME_A);
const B = await mk(NAME_B);

// ① 服务端草稿源要包含新上传的 pending（不论有没有海报）
const drafts0 = await (await fetch(`${API}/models/drafts`, { headers: H })).json();
const ids0 = (drafts0.data || []).map((d) => d.id);
ok('服务端草稿含新上传的 pending 模型（A/B）', ids0.includes(A.id) && ids0.includes(B.id), `drafts=${ids0.length}`);
const otherPending = ids0.filter((id) => id !== A.id && id !== B.id);

const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'];
const posts = [];
let b = null;
let p = null;

/** 每阶段独立浏览器：swiftshader 连开多个场景会 OOM；登录态由 addInitScript 注入 */
const launch = async ({ clearDrafts = false } = {}) => {
  if (b) await b.close().catch(() => {});
  b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ARGS });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((t) => {
    localStorage.setItem('access_token', t.access_token);
    localStorage.setItem('refresh_token', t.refresh_token);
    localStorage.setItem('user_info', JSON.stringify(t.user_info));
  }, tok);
  // 每次启动都注入"其它历史 pending 先暂不处理"，让队列只剩 A/B（新 profile 的 localStorage 是空的）
  await ctx.addInitScript((ids) => {
    localStorage.setItem('web3d:upload-wizard-ignored:v1', JSON.stringify(ids));
  }, otherPending);
  if (clearDrafts) {
    await ctx.addInitScript(() => {
      localStorage.removeItem('web3d:upload-wizard-drafts:v1');
    });
  }
  p = await ctx.newPage();
  p.on('request', (r) => { if (r.method() === 'POST' && /collision/i.test(r.url())) posts.push({ url: r.url(), body: r.postData() }); });
  for (let i = 0; i < 3; i += 1) {
    const nav = await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded', timeout: 30000 })
      .then(() => true).catch(() => false);
    if (nav) break;
    await p.waitForTimeout(1500);
  }
  await p.waitForTimeout(4500);
};

const openWizard = async () => {
  const btn = p.getByRole('button', { name: /上传模型|继续上传/ }).first();
  let seen = await btn.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false);
  if (!seen) {
    await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await p.waitForTimeout(4000);
    seen = await btn.waitFor({ state: 'visible', timeout: 30000 }).then(() => true).catch(() => false);
  }
  if (!seen) throw new Error('列表页未就绪');
  const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
  for (let i = 0; i < 4; i += 1) {
    await btn.click().catch(() => {});
    const shown = await modal.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
    if (shown) return modal;
    await p.waitForTimeout(1200);
  }
  throw new Error('向导未打开');
};
const namesInQueue = async (modal) => {
  const txt = await modal.innerText().catch(() => '');
  const vals = [];
  const ins = modal.locator('input.ant-input');
  const n = await ins.count();
  for (let i = 0; i < n; i += 1) vals.push(await ins.nth(i).inputValue().catch(() => ''));
  return [NAME_A, NAME_B].filter((nm) => txt.includes(nm) || vals.includes(nm));
};
const atStep2 = async (modal) => modal.getByText('模型姿态', { exact: true }).isVisible().catch(() => false);
const resumeToStep2 = async (modal) => {
  const btn = modal.getByRole('button', { name: /继续处理这些模型/ });
  if (await btn.count()) await btn.first().click();
  await p.waitForTimeout(1200);
};
const waitIframe = async () => {
  for (let i = 0; i < 30; i += 1) {
    await p.waitForTimeout(700);
    if (p.frames().some((f) => f.url().includes('supersplat-viewer26'))) return true;
  }
  return false;
};

// ---------- 阶段 1：恢复 ----------
await launch({ clearDrafts: true });
let modal = await openWizard();
ok('有待提交任务时，打开即可看到恢复的队列（A/B）', (await namesInQueue(modal)).length === 2, JSON.stringify(await namesInQueue(modal)));
ok('第 1 步给出「继续处理」直达按钮', (await modal.getByRole('button', { name: /继续处理这些模型/ }).count()) > 0);
await resumeToStep2(modal);
ok('点「继续处理」直达第 2 步', await atStep2(modal));

await modal.locator('.ant-modal-close').click();
await p.waitForTimeout(1500);
modal = await openWizard();
ok('没存海报关掉再开：队列仍在', (await namesInQueue(modal)).length === 2);
await resumeToStep2(modal);
ok('没存海报关掉再开：可继续到第 2 步', await atStep2(modal));

// 存 A 的海报
await waitIframe();
await p.waitForTimeout(3500);
await modal.getByText(NAME_A, { exact: false }).first().click({ force: true }).catch(() => {});
await p.waitForTimeout(1000);
await modal.getByRole('button', { name: /用当前视角抓拍/ }).click();
await p.waitForTimeout(8000);
ok('A 海报已保存', await modal.locator('.ant-tag').filter({ hasText: '已设' }).first().isVisible().catch(() => false));

await modal.locator('.ant-modal-close').click();
await p.waitForTimeout(1500);
modal = await openWizard();
ok('存了海报关掉再开：队列仍在（修复重点）', (await namesInQueue(modal)).length === 2);
await resumeToStep2(modal);
ok('存了海报关掉再开：海报状态=已设', await modal.locator('.ant-tag').filter({ hasText: '已设' }).first().isVisible().catch(() => false));

// 整台浏览器重开 = 掉线
await launch();
modal = await openWizard();
ok('掉线（浏览器重开）后再开：队列仍在', (await namesInQueue(modal)).length === 2);

// ---------- 阶段 2：碰撞（逐模型 + 地面） ----------
await resumeToStep2(modal);
await waitIframe();
await p.waitForTimeout(4000);
for (let i = 0; i < 4; i += 1) {
  if ((await modal.locator('button[role="switch"][data-want-collision]').count()) > 0) break;
  await modal.getByRole('button', { name: /保存并下一个/ }).click({ force: true }).catch(() => {});
  await p.waitForTimeout(1600);
}
const atStep3 = (await modal.locator('button[role="switch"][data-want-collision]').count()) > 0;
ok('走到第 3 步（碰撞参数面板可见）', atStep3);
if (!atStep3) await p.screenshot({ path: `${OUT}/fail-step3.png` }).catch(() => {});

const switches = modal.locator('button[role="switch"][data-want-collision]');
let swTotal = 0;
for (let i = 0; i < 20; i += 1) { swTotal = await switches.count(); if (swTotal > 0) break; await p.waitForTimeout(500); }
const rowB = modal.locator('tr').filter({ hasText: NAME_B }).first();
if (await rowB.locator('button[role="switch"]').count()) await rowB.locator('button[role="switch"]').first().click({ force: true });
await p.waitForTimeout(600);
const selectedTag = await modal.getByText(/已选\s*\d+/).innerText().catch(() => '');
ok(`逐模型开关生效（关掉 B 后已选 ${swTotal - 1}/${swTotal}）`, selectedTag.replace(/\s/g, '') === `已选${swTotal - 1}`, selectedTag);

const rowA = modal.locator('tr').filter({ hasText: NAME_A }).first();
const useMeasured = rowA.getByRole('button', { name: /用实测/ }).first();
const hasMeasured = (await useMeasured.count()) > 0;
if (hasMeasured) await useMeasured.click({ force: true });
await p.waitForTimeout(700);
const groundA = await rowA.locator('input').first().inputValue().catch(() => '');
ok('A 行可一键填入第 2 步实测地面', hasMeasured && Number.isFinite(parseFloat(groundA)), `ground=${groundA}`);

posts.length = 0;
await modal.getByRole('button', { name: /提交碰撞/ }).click();
await p.waitForTimeout(5000);
const submits = posts.filter((x) => /build-collision/.test(x.url));
const payloads = submits.map((x) => { try { return JSON.parse(x.body); } catch { return null; } }).filter(Boolean);
const allIds = payloads.flatMap((x) => x.model_ids || []);
ok('提交碰撞请求已发出', submits.length > 0, `${submits.length} 个请求`);
ok(`只提交勾选的模型（${allIds.length}/${swTotal}，不含 B）`, allIds.length === swTotal - 1 && !allIds.includes(B.id), JSON.stringify(allIds));
const withA = payloads.find((x) => (x.model_ids || []).includes(A.id));
ok('A 分组带 ground_y（= 其行内实测值）',
  !!withA && withA.opts && Math.abs(Number(withA.opts.ground_y) - parseFloat(groundA)) <= 0.02, JSON.stringify(withA && withA.opts));
const autoGroup = payloads.find((x) => !(x.model_ids || []).includes(A.id));
ok('其余自动分组（若有）不带 ground_y（交给服务端自动判断）',
  !autoGroup || (autoGroup.opts && autoGroup.opts.ground_y === undefined), JSON.stringify(autoGroup && autoGroup.opts));
ok('opts 带体素/填充参数', payloads.length > 0 && payloads.every((x) => typeof x.opts?.voxel_size === 'number' && typeof x.opts?.fill_mode === 'string'), '');

// ---------- 阶段 3：队列"暂时移除"要留痕 ----------
await modal.locator('.ant-modal-close').click();
await p.waitForTimeout(1500);
modal = await openWizard();
await modal.getByRole('button', { name: /上一步|上一个模型/ }).first().click().catch(() => {});
await p.waitForTimeout(900);
const qInputs = modal.locator('input.ant-input');
const qn = await qInputs.count();
let idxB = -1;
for (let j = 0; j < qn; j += 1) {
  const v = await qInputs.nth(j).inputValue().catch(() => '');
  if (v === NAME_B) { idxB = j; break; }
}
if (idxB >= 0) await modal.locator('button:has(.anticon-delete)').nth(idxB).click({ force: true });
await p.waitForTimeout(700);
const afterRemove = await namesInQueue(modal);
ok('点删除后队列里立刻没有 B', afterRemove.includes(NAME_A) && !afterRemove.includes(NAME_B), JSON.stringify(afterRemove));
await modal.locator('.ant-modal-close').click();
await p.waitForTimeout(1500);
modal = await openWizard();
const afterPrune = await namesInQueue(modal);
ok('移除的模型不会被服务端草稿灌回（A 仍在、B 已移除）', afterPrune.includes(NAME_A) && !afterPrune.includes(NAME_B), JSON.stringify(afterPrune));

console.log('\n===== RESUME / COLLISION CHECKLIST =====');
for (const [n, pass, e] of check) console.log(pass ? 'PASS' : 'FAIL', '-', n, e ? `| ${e}` : '');
console.log(JSON.stringify({ pass: check.filter((c) => c[1]).length, total: check.length }));
await b.close();
await cleanup();
console.log('cleanup leftovers:', (await list()).filter((m) => m.name === NAME_A || m.name === NAME_B).length);
process.exit(check.every((c) => c[1]) ? 0 : 1);
