/**
 * 上传向导：①第 3 步必须能看到「模型名称」 ②保存镜头后返回第 2 步按已存镜头还原 ③提交碰撞有可见进度
 *
 * 用户实证：
 *   - 碰撞表里没有名称列，根本不知道在给哪个模型勾"需要碰撞"；
 *   - 第 2 步存完镜头、去第 3 步再返回，画面变成 auto-fit 的"萎缩一团"，不是海报那台机位；
 *   - 点「提交碰撞」后没有任何动静（生成是分钟级，界面看起来像卡住）。
 *
 * 判据：
 *  1. 第 3 步表头有「模型名称」且单元格显示真实名称；
 *  2. 存镜头 → 去第 3 步 → 上一步回第 2 步：引擎相机 position/angles 与落库 camera_params 一致（±0.05）；
 *  3. 提交碰撞后 10s 内出现进度条与「碰撞生成中/已结束」文案。
 *
 * 依赖：backend/_ui_token_wizard.json
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const OUT = 'tests/out/wizard-e2e';
const NAME = '镜头回退验收';
const MODEL_URL = '/static-models/robot-head.spz';
const check = [];
const ok = (n, c, e = '') => check.push([n, !!c, e]);

const list = async () => (await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json()).data || [];
const cleanup = async () => { for (const m of await list()) if (m.name === NAME) await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H }); };
await cleanup();
const created = await (await fetch(`${API}/models/`, {
  method: 'POST', headers: H,
  body: JSON.stringify({
    name: NAME, category: 'other', format: 'spz', model_url: MODEL_URL, file_size: 1,
    // 故意给一个位移：auto-fit 在"抬高过的模型"上容易拍成"萎缩一团"，正是用户遇到的形态
    metadata_json: { renderConfig: { modelTransform: { rotation: [0, 0, Math.PI], position: [0, 2, 0], scale: 1 } } },
  }),
})).json();
if (!created?.id) throw new Error('创建测试模型失败');

const b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
  localStorage.removeItem('web3d:upload-wizard-drafts:v1');
}, tok);
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
await modal.waitFor({ state: 'visible' });
// 队列只保留本次模型，其它 pending 先移除（只移队列，不删模型）
for (let i = 0; i < 20; i += 1) {
  const inputs = modal.locator('input.ant-input');
  const n = await inputs.count();
  let removed = false;
  for (let j = 0; j < n; j += 1) {
    const v = await inputs.nth(j).inputValue().catch(() => '');
    if (v && v !== NAME) {
      const del = modal.locator('button:has(.anticon-delete)').nth(j);
      if (await del.count()) { await del.click({ force: true }); removed = true; break; }
    }
  }
  if (!removed) break;
  await p.waitForTimeout(200);
}
// 队列只留本次模型（其它历史 pending 先移除，避免要连点很多次才到第 3 步）
for (let i = 0; i < 40; i += 1) {
  const inputs = modal.locator('input.ant-input');
  const n = await inputs.count();
  let removed = false;
  for (let j = 0; j < n; j += 1) {
    const v = await inputs.nth(j).inputValue().catch(() => '');
    if (v && v !== NAME) {
      const del = modal.locator('button:has(.anticon-delete)').nth(j);
      if (await del.count()) { await del.click({ force: true }); removed = true; break; }
    }
  }
  if (!removed) break;
  await p.waitForTimeout(200);
}
const resumeBtn = modal.getByRole('button', { name: /继续处理这些模型/ });
if (await resumeBtn.count()) await resumeBtn.first().click();
await modal.getByText('模型姿态', { exact: true }).waitFor({ timeout: 20000 });
await p.waitForTimeout(6000);

const frameOf = () => p.frames().find((f) => f.url().includes('supersplat-viewer26'));
const camNow = async () => {
  const f = frameOf();
  if (!f) return null;
  return f.evaluate(() => {
    const g = window.__wbGlobal();
    const e = g.app.root.findByName('camera');
    const q = e.getPosition();
    const r = e.getEulerAngles();
    return { p: [q.x, q.y, q.z], a: [r.x, r.y, r.z], href: location.href };
  });
};

// 存镜头
await modal.getByRole('button', { name: /用当前视角抓拍/ }).click();
await p.waitForTimeout(9000);
const db = await (await fetch(`${API}/models/${created.id}`, { headers: H })).json();
let savedCam = null;
try { savedCam = JSON.parse(db?.camera_params || db?.cameraParams || 'null'); } catch { savedCam = null; }
ok('海报/镜头已落库', !!savedCam && Array.isArray(savedCam.position), JSON.stringify(savedCam).slice(0, 160));
await p.screenshot({ path: `${OUT}/R1-step2-after-poster.png` });

// 去第 3 步，再返回第 2 步
const next = modal.getByRole('button', { name: /保存并下一个/ });
if (await next.count()) await next.first().click();
await p.waitForTimeout(2500);
const atStep3 = (await modal.locator('button[role="switch"][data-want-collision]').count()) > 0;
ok('进入第 3 步', atStep3);
ok('第 3 步表头有「模型名称」', (await modal.locator('th').filter({ hasText: '模型名称' }).count()) > 0);
const nameCell = await modal.locator('span[data-model-name]').first().innerText().catch(() => '');
ok('第 3 步每行显示真实模型名', nameCell.trim() === NAME, nameCell);

await modal.getByRole('button', { name: /上一步/ }).first().click();
await p.waitForTimeout(1500);
ok('返回到第 2 步', await modal.getByText('模型姿态', { exact: true }).isVisible().catch(() => false));
// 等 iframe 重新加载完（带 camera 参数）
let backCam = null;
for (let i = 0; i < 20; i += 1) {
  await p.waitForTimeout(1000);
  const c = await camNow();
  if (c) { backCam = c; break; }
}
await p.waitForTimeout(2500);
backCam = (await camNow()) || backCam;
await p.screenshot({ path: `${OUT}/R2-step2-restored-camera.png` });
const same = !!savedCam && !!backCam
  && savedCam.position.every((v, i) => Math.abs(v - backCam.p[i]) <= 0.05)
  && savedCam.angles.every((v, i) => Math.abs(v - backCam.a[i]) <= 0.3);
ok('返回第 2 步的相机 == 已保存镜头（position ±0.05 / angles ±0.3°）',
  same, JSON.stringify({ saved: { p: savedCam?.position, a: savedCam?.angles }, now: backCam && { p: backCam.p, a: backCam.a } }));
ok('返回后预览 URL 带 camera 参数', !!backCam && /[?&]camera=/.test(backCam.href), (backCam?.href || '').slice(0, 120));

// 提交碰撞 → 可见进度
await modal.getByRole('button', { name: /保存并下一个/ }).first().click().catch(() => {});
await p.waitForTimeout(2000);
if (!(await modal.getByText('碰撞参数').isVisible().catch(() => false))) {
  await modal.getByRole('button', { name: /上一步/ }).first().click().catch(() => {});
  await p.waitForTimeout(1200);
  await modal.getByRole('button', { name: /保存并下一个/ }).first().click().catch(() => {});
  await p.waitForTimeout(2000);
}
await modal.getByRole('button', { name: /提交碰撞/ }).click().catch(() => {});
let stripText = '';
for (let i = 0; i < 12; i += 1) {
  await p.waitForTimeout(1000);
  stripText = await modal.locator('[data-batch-text]').first().innerText().catch(() => '');
  if (stripText) break;
}
ok('提交后出现可见进度（碰撞生成中/已结束）', /碰撞生成中|碰撞已结束/.test(stripText), stripText);
await p.screenshot({ path: `${OUT}/R3-collision-progress.png` });

console.log('\n===== CAMERA / COLLISION UI CHECKLIST =====');
for (const [n, pass, e] of check) console.log(pass ? 'PASS' : 'FAIL', '-', n, e ? `| ${e}` : '');
console.log(JSON.stringify({ pass: check.filter((c) => c[1]).length, total: check.length }));
await b.close();
await cleanup();
process.exit(check.every((c) => c[1]) ? 0 : 1);
