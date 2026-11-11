/**
 * 「看板渲染方式」设置项 UI 真点探针（2026-11-07，M3 入口验收）
 * ============================================================================
 * 为什么必须验 UI 而不只验 API：这个开关是整个浮层能力的**唯一入口**。
 * 值放错地方（比如塞进 EditorPrefs）时的症状是"本机是浮层、换台机器又变回贴片"，
 * 而且永远进不了发布清单 —— 只有真点一次 + 读清单才抓得住。
 *
 * 判据：
 *   ① 设置 → 显示 里有「看板渲染方式」，切到「浮层」；
 *   ② 等自动保存，`GET /scenes/{id}/manifest` 的 `overlay.panelMode === 'overlay'`；
 *   ③ **整页刷新**后设置项仍是「浮层」（说明它存在场景文档里，不是内存态/偏好）；
 *   ④ 切回「贴片」后清单回到 surface（可逆，不是单向写死）。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/panelmode';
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

const created = await api('/scenes', { method: 'POST', body: { name: 'ZZ-探针-渲染方式' }, token });
const sceneId = created.json?.data?.id;
if (!sceneId) { console.log('[ABORT] 建场景失败'); process.exit(2); }

const list = await api('/scenes', { token });
let room = null;
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  if (one.json?.data?.room?.model?.modelId) { room = one.json.data.room; break; }
}
// 预置一块**表格看板**（overlay 模式可切入浮层的那一类）
const seed = await api(`/scenes/${sceneId}`, {
  method: 'PUT',
  body: {
    name: 'ZZ-探针-渲染方式',
    version: created.json?.data?.version ?? 1,
    ...(room ? { room } : {}),
    panels: [{
      id: 'pnl-probe', title: '探针看板', instanceId: null, anchor: [0, 1.6, -3],
      size: { w: 2.2, h: 1.2 }, component: 'table',
      binding: { datasourceId: '', fields: [], refreshMs: 5000, resource: '/app/probe.png' },
    }],
    panelCullM: 0,
  },
  token,
});
if (seed.status >= 400) { console.log(`[ABORT] 预置失败 ${seed.status}`); process.exit(2); }
console.log(`[setup] scene=${sceneId} room=${room?.model?.modelId ?? '（无）'}`);

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
const URL = `${APP}/admin/scene-composer?scene=${sceneId}`;

const openSettingsDisplay = async () => {
  await page.locator('button:has(.anticon-setting)').first().click({ timeout: 15000 });
  await page.waitForSelector('.ant-drawer-content', { timeout: 15000 });
  await page.locator('.ant-tabs-tab', { hasText: '显示' }).first().click({ timeout: 10000 });
  await page.waitForTimeout(800);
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

  await openSettingsDisplay();
  const hasRow = await page.getByText('看板渲染方式', { exact: true }).count();
  check('① 设置→显示 中有「看板渲染方式」', hasRow > 0, `count=${hasRow}`);
  await page.screenshot({ path: `${OUT}/1-settings.png` }).catch(() => {});

  await page.getByText('浮层', { exact: true }).first().click({ timeout: 10000 });
  await page.waitForTimeout(3500);
  const mf1 = await api(`/scenes/${sceneId}/manifest`, { token });
  check('② 清单 overlay.panelMode = overlay', mf1.json?.data?.overlay?.panelMode === 'overlay', JSON.stringify(mf1.json?.data?.overlay));

  // ③ 刷新后仍在（说明落在场景文档里）
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('.sc-root', { timeout: 60000 });
  await page.waitForTimeout(6000);
  await openSettingsDisplay();
  const selected = await page.locator('.ant-segmented-item-selected').allInnerTexts();
  check('③ 刷新后仍是「浮层」', selected.some((t) => t.includes('浮层')), JSON.stringify(selected));
  await page.screenshot({ path: `${OUT}/2-after-reload.png` }).catch(() => {});

  // ④ 切回贴片 → 清单回到 surface
  await page.getByText('贴片', { exact: true }).first().click({ timeout: 10000 });
  await page.waitForTimeout(3500);
  const mf2 = await api(`/scenes/${sceneId}/manifest`, { token });
  check('④ 切回贴片后清单 panelMode = surface 或不再下发', mf2.json?.data?.overlay?.panelMode === 'surface' || mf2.json?.data?.overlay?.panelMode === undefined,
    JSON.stringify(mf2.json?.data?.overlay));
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
  const del = await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  console.log(`[cleanup] DELETE -> ${del.status}`);
}

const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results }, null, 2));
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL` : 'RESULT: ALL PASS');
process.exit(failed ? 1 : 0);
