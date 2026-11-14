/**
 * 上传向导第 2 步：保存坐标 / 抓拍海报 **不得重载预览 iframe**（否则黑屏几秒）
 *
 * 真因：previewSrc 曾把 modelTransform / camera 拼进 URL，二者一改（保存坐标、抓拍后记录镜头）
 *      URL 变化 ⇒ iframe 整页重载。修法：URL 只在"切换模型 / 点重新加载预览"时取一次，
 *      运行中的姿态变化走 postMessage。
 *
 * 判据：
 *  1. 进入第 2 步后 iframe 只导航 1 次；
 *  2. 点「用当前视角抓拍」并等待完成 → 导航次数不变（无重载），海报=已设；
 *  3. 点「复位」→「保存坐标」→ 导航次数仍不变，且落库 modelTransform 正确。
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const OUT = 'tests/out/wizard-e2e';
const NAME = '预览不重载验收';
const MODEL_URL = '/static-models/robot-head.spz';
const check = [];
const ok = (n, c, e = '') => check.push([n, !!c, e]);

const list = async () => (await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json()).data || [];
const cleanup = async () => { for (const m of await list()) if (m.name === NAME) await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H }); };
await cleanup();
const created = await (await fetch(`${API}/models/`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ name: NAME, category: 'other', format: 'spz', model_url: MODEL_URL, file_size: 1 }),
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
let navs = 0;
p.on('framenavigated', (f) => { if (f.url().includes('supersplat-viewer26')) navs += 1; });
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);

const openBtn = p.getByRole('button', { name: /上传模型|继续上传/ }).first();
await openBtn.waitFor({ state: 'visible', timeout: 30000 });
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
for (let i = 0; i < 4; i += 1) {
  await openBtn.click().catch(() => {});
  const shown = await modal.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false);
  if (shown) break;
  await p.waitForTimeout(1500);
}
await modal.waitFor({ state: 'visible', timeout: 5000 });
for (let i = 0; i < 30; i += 1) {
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
const resume = modal.getByRole('button', { name: /继续处理这些模型/ });
if (await resume.count()) await resume.first().click();
await modal.getByText('模型姿态', { exact: true }).waitFor({ timeout: 20000 });
for (let i = 0; i < 25; i += 1) {
  await p.waitForTimeout(700);
  if (p.frames().some((f) => f.url().includes('supersplat-viewer26'))) break;
}
await p.waitForTimeout(5000);
const navAfterLoad = navs;
ok(`进入第 2 步只导航 1 次（实际 ${navAfterLoad}）`, navAfterLoad === 1);

// ① 抓拍海报
await modal.getByRole('button', { name: /用当前视角抓拍/ }).click();
await p.waitForTimeout(9000);
const navAfterPoster = navs;
ok(`抓拍海报后 iframe 未重载（导航仍 ${navAfterPoster} 次）`, navAfterPoster === navAfterLoad);
ok('抓拍后海报=已设', await modal.locator('.ant-tag').filter({ hasText: '已设' }).first().isVisible().catch(() => false));

// ② 复位 + 保存坐标
await modal.getByRole('button', { name: /复\s*位/ }).click();
await p.waitForTimeout(600);
await modal.getByRole('button', { name: /保存坐标/ }).click();
await p.waitForTimeout(4000);
const navAfterSave = navs;
ok(`保存坐标后 iframe 未重载（导航仍 ${navAfterSave} 次）`, navAfterSave === navAfterLoad);
const db = await (await fetch(`${API}/models/${created.id}`, { headers: H })).json();
const mt = db?.metadata_json?.renderConfig?.modelTransform || db?.metadataJson?.renderConfig?.modelTransform;
ok('保存坐标已落库', !!mt && Array.isArray(mt.rotation), JSON.stringify(mt));
await p.screenshot({ path: `${OUT}/U1-no-reload.png` });

console.log('\n===== NO-RELOAD CHECKLIST =====');
for (const [n, pass, e] of check) console.log(pass ? 'PASS' : 'FAIL', '-', n, e ? `| ${e}` : '');
console.log(JSON.stringify({ pass: check.filter((c) => c[1]).length, total: check.length }));
await b.close();
await cleanup();
process.exit(check.every((c) => c[1]) ? 0 : 1);
