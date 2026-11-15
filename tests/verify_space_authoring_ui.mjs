/**
 * 作业空间「编排」UI 真点探针（2026-11-07，M4 收口）
 * ============================================================================
 * 前面验了"空间能渲染、切换真的换机位"；这里验**作者能不能自己造出来**。
 * 没有这一步，`doc.data.twin` 只能靠接口写，真实用户等于没这个功能。
 *
 * 判据：
 *   ① 右栏有「空间」页签，内容含「作业空间」入口；
 *   ② 点「添加空间」→ 出现一条空间卡片（带"记录当前视角"按钮）；
 *   ③ 改名 → 等自动保存 → **整页刷新**后名字仍在；
 *   ④ 清单 `twin.spaces` 有这条，且 `defaultSpaceId` 指向它。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/space-authoring';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (n, ok, d = '') => {
  results.push({ name: n, ok: !!ok, detail: d });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  -> ' + d}`);
};

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 原文 */ }
  return { status: res.status, json, text };
}

const login = await api('/auth/login', { method: 'POST', body: { username: 'admin', password: 'Admin123456' } });
const token = login.json?.access_token || login.json?.data?.access_token || login.json?.token;
if (!token) { console.log('[ABORT] 登录失败'); process.exit(2); }

const created = await api('/scenes', { method: 'POST', body: { name: 'ZZ-探针-空间编排' }, token });
const sceneId = created.json?.data?.id;
if (!sceneId) { console.log('[ABORT] 建场景失败'); process.exit(2); }

// 借底模：RoomPanel 只在选中底模时出现
const list = await api('/scenes', { token });
let room = null;
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  if (one.json?.data?.room?.model?.modelId) { room = one.json.data.room; break; }
}
if (!room) { console.log('[ABORT] 库里没有带底模的场景'); await api(`/scenes/${sceneId}`, { method: 'DELETE', token }); process.exit(2); }
await api(`/scenes/${sceneId}`, { method: 'PUT', body: { name: 'ZZ-探针-空间编排', room, version: created.json?.data?.version ?? 1 }, token });
console.log(`[setup] scene=${sceneId} room=${room.model.modelId}`);

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
const URL = `${APP}/admin/scene-composer?scene=${sceneId}`;
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const openSpacesTab = async () => {
  // 选中底模（模型名）→ 右栏 RoomPanel
  const left = page.locator('.sc-col--left');
  const name = room.model?.name || '空间底模';
  const target = (await left.getByText(name, { exact: false }).count())
    ? left.getByText(name, { exact: false }).first()
    : left.getByText('空间底模', { exact: false }).first();
  await target.click({ timeout: 15000 });
  await page.waitForTimeout(1200);
  await page.locator('.sc-col--right .ant-tabs-tab', { hasText: '空间' }).first().click({ timeout: 15000 });
  await page.waitForTimeout(900);
};

try {
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(2500);
  const ql = page.getByRole('button', { name: /快速登录/ });
  if ((await ql.count()) > 0) {
    await ql.first().click({ timeout: 15000 });
    for (let i = 0; i < 24; i += 1) { await page.waitForTimeout(500); if (!page.url().includes('/admin/login')) break; }
    if (!page.url().includes('scene-composer')) { await page.goto(URL, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(3000); }
  }
  await page.waitForSelector('.sc-root', { timeout: 60000 });
  await page.waitForTimeout(6000);

  await openSpacesTab();
  const entry = await page.getByText('作业空间', { exact: false }).count();
  check('① 右栏有「空间」页签且含「作业空间」', entry > 0, `count=${entry}`);
  await page.screenshot({ path: `${OUT}/1-tab.png` }).catch(() => {});

  // ② 添加空间
  await page.getByRole('button', { name: /＋ 添加空间/ }).first().click({ timeout: 10000 });
  await page.waitForTimeout(1200);
  const nameInput = page.locator('input[aria-label="空间名称"]').first();
  await nameInput.waitFor({ state: 'visible', timeout: 10000 });
  check('② 添加后出现空间卡片', (await nameInput.count()) > 0, '');

  // ③ 改名
  await nameInput.click();
  await nameInput.press('Control+a');
  await nameInput.type('点检作业', { delay: 30 });
  await nameInput.press('Tab');
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/2-added.png` }).catch(() => {});

  // ④ 清单里有
  const mf = await api(`/scenes/${sceneId}/manifest`, { token });
  const twin = mf.json?.data?.twin;
  check('④ 清单 twin.spaces 有这条且名字正确',
    Array.isArray(twin?.spaces) && twin.spaces.length === 1 && twin.spaces[0].name === '点检作业',
    JSON.stringify(twin));
  check('④ defaultSpaceId 指向它',
    !!twin?.defaultSpaceId && twin.defaultSpaceId === twin?.spaces?.[0]?.id,
    `default=${twin?.defaultSpaceId} id=${twin?.spaces?.[0]?.id}`);

  // 刷新后仍在
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('.sc-root', { timeout: 60000 });
  await page.waitForTimeout(6000);
  await openSpacesTab();
  const persisted = await page.locator('input[aria-label="空间名称"]').first().inputValue().catch(() => '');
  check('③ 刷新后空间名仍在', persisted === '点检作业', `got=${persisted}`);
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
  const del = await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  console.log(`[cleanup] DELETE -> ${del.status}`);
}

const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results, logs: logs.slice(-20) }, null, 2));
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL（${OUT}/report.json）` : 'RESULT: ALL PASS');
if (logs.length) console.log('页面错误：', logs.slice(0, 3).join(' | '));
process.exit(failed ? 1 : 0);
