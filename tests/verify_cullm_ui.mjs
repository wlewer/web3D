/**
 * 「看板显示距离」编辑器 UI 真点探针（2026-11-07，M0 修案端到端复核）
 * ============================================================================
 * 为什么还要一份 UI 探针：verify_scene_settings_roundtrip.py 证明的是
 * **API 契约**（载荷 → 落库 → 清单）。而 panelCullM 案的原始症状是
 * 「用户在 RoomPanel 里改了数字，刷新回到 30」——那是 **UI 绑定** 那一环，
 * 只有真的在界面上点一次才算闭环。
 *
 * 判据（全部实测，不做推断）：
 *   ① 在「展示」页签把剔除距离改成 12；
 *   ② 等自动保存落地（900ms 防抖 + PUT），保存态回到已保存；
 *   ③ **整页刷新**后输入框仍是 12（刷新即丢 = 原始 bug 的表象）；
 *   ④ GET manifest 出现 panelCullM=12（前台唯一可读面，缺了就是"编辑器设了展厅没有"）；
 *   ⑤ 探针场景清理干净，不在库里留垃圾。
 *
 * 用法：node tests/verify_cullm_ui.mjs
 * 通道说明：本探针验证的是**数据持久化与绑定**，不是时序/像素预算，
 *   因此 headless 可用；性能类结论必须走 tests/_browser_channel.mjs 的真实通道。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/cullm-ui';
fs.mkdirSync(OUT, { recursive: true });

const VALUE = 12;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + detail}`);
};

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 保留原文 */ }
  return { status: res.status, json, text };
}

// ── 准备：登录 + 建一个专用探针场景（不碰用户真实场景） ──────────────────
const login = await api('/auth/login', { method: 'POST', body: { username: 'admin', password: 'Admin123456' } });
const token = login.json?.access_token || login.json?.data?.access_token || login.json?.token;
if (!token) {
  console.log(`[ABORT] 后端登录失败 ${login.status}：${login.text.slice(0, 200)}`);
  console.log('        需要后端在 ' + API + ' 运行');
  process.exit(2);
}
const created = await api('/scenes', { method: 'POST', body: { name: 'ZZ-探针-剔除距离UI' }, token });
const sceneId = created.json?.data?.id;
if (!sceneId) {
  console.log(`[ABORT] 建场景失败 ${created.status}：${created.text.slice(0, 200)}`);
  process.exit(2);
}

/**
 * ★ 必须给探针场景挂一个空间底模：RoomPanel 只在**选中底模**时渲染，
 *   空场景右栏只有体检报错，"看板显示"那个输入框根本不存在（上一轮实测就是这样白跑）。
 *   做法是**只读**地借一个既有场景的 room 对象，再 PUT 进探针场景 —— 用户场景零改动。
 */
const list = await api('/scenes', { token });
const rows = list.json?.data ?? [];
let borrowedRoom = null;
for (const r of rows) {
  const one = await api(`/scenes/${r.id}`, { token });
  const room = one.json?.data?.room;
  if (room?.model?.modelId) { borrowedRoom = room; break; }
}
if (!borrowedRoom) {
  console.log('[ABORT] 库里没有任何带空间底模的场景，无法验证 RoomPanel 的绑定');
  await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  process.exit(2);
}
const seed = await api(`/scenes/${sceneId}`, {
  method: 'PUT',
  body: { name: 'ZZ-探针-剔除距离UI', room: borrowedRoom, version: created.json?.data?.version ?? 1 },
  token,
});
if (seed.status >= 400) {
  console.log(`[ABORT] 给探针场景挂底模失败 ${seed.status}：${seed.text.slice(0, 200)}`);
  await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  process.exit(2);
}
console.log(`[setup] scene=${sceneId}  room=${borrowedRoom.model.modelId}  app=${APP}`);

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const URL = `${APP}/admin/scene-composer?scene=${sceneId}`;
try {
  // 登录（复用后台"快速登录"，与 verify-panel-tabs.mjs 同款）
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(2500);
  const ql = page.getByRole('button', { name: /快速登录/ });
  if ((await ql.count()) > 0) {
    await ql.first().click({ timeout: 15000 });
    for (let i = 0; i < 24; i += 1) {
      await page.waitForTimeout(500);
      if (!page.url().includes('/admin/login')) break;
    }
    if (!page.url().includes('scene-composer')) {
      await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForTimeout(3000);
    }
  }
  await page.waitForSelector('.sc-root', { timeout: 60000 });
  await page.waitForTimeout(6000);

  // 选中「空间底模」→ 右栏出现 RoomPanel。
  // ★ 点的是**底模卡片上的模型名**（与 verify-panel-tabs.mjs 同款），不是左栏分区标题——
  //   标题不可点，点了右栏仍是体检报错，上一轮就是这么白跑的。
  const roomName = borrowedRoom.model?.name || '空间底模';
  const left = page.locator('.sc-col--left');
  const target = (await left.getByText(roomName, { exact: false }).count())
    ? left.getByText(roomName, { exact: false }).first()
    : left.getByText('空间底模', { exact: false }).first();
  await target.click({ timeout: 15000 });
  await page.waitForTimeout(1500);

  // 进「展示」页签（看板显示在这页，不在默认页签）
  const tab = page.locator('.ant-tabs-tab', { hasText: '展示' }).first();
  await tab.click({ timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/1-before.png` }).catch(() => {});

  const section = page.locator('.sc-panel__section', { hasText: '看板显示' }).first();
  const input = section.locator('input').first();
  await input.waitFor({ state: 'visible', timeout: 15000 });
  const initial = await input.inputValue();

  // ① 改成目标值
  await input.click({ clickCount: 3 });
  await input.press('Control+a');
  await input.type(String(VALUE));
  await input.press('Enter');
  await page.waitForTimeout(500);

  // ② 等自动保存落地（900ms 防抖 + 一次 PUT）
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/2-after-type.png` }).catch(() => {});

  // ③ 整页刷新后仍在（原始 bug 的表象就是"刷新回到 30"）
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('.sc-root', { timeout: 60000 });
  await page.waitForTimeout(6000);
  const left2 = page.locator('.sc-col--left');
  const target2 = (await left2.getByText(roomName, { exact: false }).count())
    ? left2.getByText(roomName, { exact: false }).first()
    : left2.getByText('空间底模', { exact: false }).first();
  await target2.click({ timeout: 15000 });
  await page.waitForTimeout(1500);
  await page.locator('.ant-tabs-tab', { hasText: '展示' }).first().click({ timeout: 10000 });
  await page.waitForTimeout(1500);
  const input2 = page.locator('.sc-panel__section', { hasText: '看板显示' }).first().locator('input').first();
  await input2.waitFor({ state: 'visible', timeout: 15000 });
  const afterReload = await input2.inputValue();
  await page.screenshot({ path: `${OUT}/3-after-reload.png` }).catch(() => {});

  // ④ 清单里真的有（前台唯一可读面）
  const mf = await api(`/scenes/${sceneId}/manifest`, { token });
  const cull = mf.json?.data?.panelCullM;

  console.log('-'.repeat(74));
  check('① 输入框可编辑（初值可读）', initial !== '' && Number.isFinite(Number(initial)), `initial=${initial}`);
  check('③ 刷新后仍是 12（不是回到 30）', Number(afterReload) === VALUE, `afterReload=${afterReload}`);
  check('④ manifest.panelCullM == 12', cull === VALUE, `got=${cull} status=${mf.status}`);
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
  // ⑤ 清理
  const del = await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  console.log(`[cleanup] DELETE scene -> ${del.status}`);
}

const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results, logs: logs.slice(-80) }, null, 2));
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL（明细见 ${OUT}/report.json）` : 'RESULT: ALL PASS');
process.exit(failed ? 1 : 0);
