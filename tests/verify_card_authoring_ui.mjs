/**
 * 内容卡片「作者链路」UI 真点探针（2026-11-07，M2 验收）
 * ============================================================================
 * 判据（全部在真实界面里点，不做推断）：
 *   ① 左栏「内容卡片」下拉能建卡 → 列表出现 1 条；
 *   ② 建完**自动选中**，右栏切到「卡片属性」检查器；
 *   ③ 改标题 → 等自动保存 → **整页刷新**后标题仍在（持久化真通）；
 *   ④ 清单 `manifest.cards` 真的有这张卡（前台唯一可读面）；
 *   ⑤ 删除后列表清空、清单不再下发（空则不出键）。
 *
 * 不判：点云里的像素位置（那由 verify_overlay_ui / 视觉台架负责）。
 *
 * 用法：node tests/verify_card_authoring_ui.mjs
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/card-authoring';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + detail}`);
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
if (!token) { console.log(`[ABORT] 登录失败 ${login.status}`); process.exit(2); }

const created = await api('/scenes', { method: 'POST', body: { name: 'ZZ-探针-卡片作者' }, token });
const sceneId = created.json?.data?.id;
if (!sceneId) { console.log(`[ABORT] 建场景失败：${created.text.slice(0, 200)}`); process.exit(2); }

// 借底模（只读）：没有空间底模时画布不给挂载点，卡片虽建成功却看不到
const list = await api('/scenes', { token });
/** ★ 优先 SOG 轻底模：编排器要反复进入，8M 流式点云在无头环境经常拖垮导航/点击（实测多次） */
let room = null;
let fallbackRoom = null;
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  const m = one.json?.data?.room?.model;
  if (!m?.modelId) continue;
  if (!fallbackRoom) fallbackRoom = one.json.data.room;
  if (!m.streaming && m.format === 'sog') { room = one.json.data.room; break; }
  if (!fallbackRoom) fallbackRoom = one.json.data.room;
}
room = room ?? fallbackRoom;
if (room) {
  await api(`/scenes/${sceneId}`, {
    method: 'PUT',
    body: { name: 'ZZ-探针-卡片作者', room, version: created.json?.data?.version ?? 1 },
    token,
  });
}
console.log(`[setup] scene=${sceneId} room=${room?.model?.modelId ?? '（无）'}`);

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const URL = `${APP}/admin/scene-composer?scene=${sceneId}`;

const cardNames = () => page.locator('.sc-objitem__name').allInnerTexts().catch(() => []);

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
  await page.waitForTimeout(5000);

  // ① 建卡：点下拉 → 选「圆牌读数」
  const section = page.locator('.sc-panel__section', { hasText: '内容卡片' }).first();
  await section.locator('.ant-select').first().click({ timeout: 15000 });
  await page.waitForTimeout(600);
  await page.locator('.ant-select-item-option').filter({ hasText: '文字' }).first().click({ timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/1-added.png` }).catch(() => {});

  const afterAdd = await cardNames();
  check('① 左栏出现 1 条卡片', afterAdd.length === 1, JSON.stringify(afterAdd));

  // ② 自动选中 → 右栏「卡片属性」
  const inspectorVisible = await page.locator('.sc-panel__title', { hasText: '卡片属性' }).count();
  check('② 建完自动选中且右栏是卡片检查器', inspectorVisible > 0, `count=${inspectorVisible}`);

  // ③ 填正文（空卡发布时会被后端剔除，正文是"可发布"的最短路径）
  const bodyArea = page.locator('.sc-field', { hasText: '正文' }).locator('textarea').first();
  await bodyArea.click({ timeout: 10000 });
  await bodyArea.type('您已进入煤气区域作业');
  await page.waitForTimeout(600);

  // ③ 改标题 → 刷新仍在
  const titleInput = page.locator('.sc-field', { hasText: '标题' }).locator('input').first();
  await titleInput.click({ timeout: 10000 });
  await titleInput.press('Control+a');
  await titleInput.type('探针温度', { delay: 30 });
  await titleInput.press('Tab');
  await page.waitForTimeout(3500);          // 900ms 防抖 + PUT
  await page.screenshot({ path: `${OUT}/2-renamed.png` }).catch(() => {});

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('.sc-root', { timeout: 60000 });
  await page.waitForTimeout(6000);
  const afterReload = await cardNames();
  check('③ 刷新后卡片仍在且标题已持久化', afterReload.includes('探针温度'), JSON.stringify(afterReload));
  await page.screenshot({ path: `${OUT}/3-after-reload.png` }).catch(() => {});

  /**
   * ★ 改坐标（2026-11-07 补）：卡片建完必须能挪位置。
   *   没有这一步，卡片永远待在"相机前方 5m"，编排等于残废。
   */
  const xInput = page.locator('.sc-field-row').filter({ hasText: 'X' }).locator('input').first();
  await page.evaluate(() => {
    const ins = Array.from(document.querySelectorAll('.sc-field-row input'));
    const first = ins[0];   // 位置区第一格 = X
    if (!first) return;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    first.focus();
    setter?.call(first, '3.5');
    first.dispatchEvent(new Event('input', { bubbles: true }));
    first.dispatchEvent(new Event('change', { bubbles: true }));
    first.blur();
  });
  await page.waitForTimeout(3500);

  // ④ 清单里有
  const mf = await api(`/scenes/${sceneId}/manifest`, { token });
  const mfCards = mf.json?.data?.cards ?? [];
  check('④ manifest.cards 含该卡且标题正确',
    mfCards.length === 1 && mfCards[0].title === '探针温度',
    `n=${mfCards.length} title=${mfCards[0]?.title}`);
  check('④ 改坐标后清单 anchor.x = 3.5（卡片可被搬动）',
    Math.abs(Number(mfCards[0]?.anchor?.[0]) - 3.5) < 1e-6,
    `anchor=${JSON.stringify(mfCards[0]?.anchor)}`);

  // ⑤ 删除 → 列表清空 + 清单不再下发
  const row = page.locator('.sc-objitem').filter({ hasText: '探针温度' }).first();
  // 卡片的删除按钮是行内 icon 按钮（aria-label 以"删除"开头）
  await row.locator('button[aria-label^="删除"]').first().click({ timeout: 10000 });
  await page.waitForTimeout(800);
  // Popconfirm 的确认键在浮层里（.ant-popover），用主按钮定位最稳
  await page.locator('.ant-popover button.ant-btn-primary').first().click({ timeout: 10000 });
  await page.waitForTimeout(3500);
  const afterDelete = await cardNames();
  const mf2 = await api(`/scenes/${sceneId}/manifest`, { token });
  check('⑤ 删除后列表清空且清单不再下发 cards 键',
    afterDelete.length === 0 && !Array.isArray(mf2.json?.data?.cards),
    `list=${JSON.stringify(afterDelete)} cardsKey=${JSON.stringify(mf2.json?.data?.cards)}`);
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
  const del = await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  console.log(`[cleanup] DELETE scene -> ${del.status}`);
}

const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results, logs: logs.slice(-40) }, null, 2));
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL（明细 ${OUT}/report.json）` : 'RESULT: ALL PASS');
process.exit(failed ? 1 : 0);
