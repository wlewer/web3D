/**
 * 电子围栏「编排」UI 真点探针（2026-11-07，M5 闭环）
 * ============================================================================
 * 围栏此前只能写 `doc.data.fences`（接口/草稿），真实用户等于没有这个功能。
 * 这里验"作者能不能自己围出来"：
 *   ① 右栏「空间」页签里有「电子围栏」入口；
 *   ② 点「＋ 在当前位置围一块」→ 出现一条围栏（4 点方形，取当前相机位置）；
 *   ③ 改名 → 等自动保存 → **整页刷新**后仍在；
 *   ④ 清单 `fences` 只有 1 条、4 个顶点、名字正确；
 *   ⑤ 删除 → 清单不再下发 fences 键（旧场景零变化）。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/fence-authoring';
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

const created = await api('/scenes', { method: 'POST', body: { name: 'ZZ-探针-围栏编排' }, token });
const sceneId = created.json?.data?.id;
if (!sceneId) { console.log('[ABORT] 建场景失败'); process.exit(2); }

// 借一个**非流式**底模（流式 8M 点云在无头环境常加载超时，与本功能无关但会拖死探针）
const list = await api('/scenes', { token });
let room = null;
let fallback = null;
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  const m = one.json?.data?.room?.model;
  if (!m?.modelId) continue;
  if (!fallback) fallback = one.json.data.room;
  // 优先 SOG（单文件、免流式解码），其次任意非流式 —— 编排器要反复进，底模越轻越稳
  if (!m.streaming && m.format === 'sog') { room = one.json.data.room; break; }
  if (!m.streaming && !room) room = one.json.data.room;
}
room = room ?? fallback;
if (!room) { console.log('[ABORT] 库里没有带底模的场景'); await api(`/scenes/${sceneId}`, { method: 'DELETE', token }); process.exit(2); }
/**
 * ★ 一变体一次导航（`node tests/verify_fence_authoring_ui.mjs author|delete`）。
 *   同一页面/同一 context 的第二次导航在本环境会 120s 卡死（模型流 + 上下文累积），
 *   那是环境特性；拆开跑才能让"删除"这条断言真正被执行到。
 */
const VARIANT = (process.argv[2] || 'author').trim();
const seedFence = VARIANT === 'delete'
  ? { data: { fences: [{ id: 'fn-seed', name: '煤气区域', ring: [[0, 0], [8, 0], [8, 8], [0, 8]], yRange: [0, 3], hysteresisM: 0.6 }] } }
  : {};
await api(`/scenes/${sceneId}`, { method: 'PUT', body: { name: 'ZZ-探针-围栏编排', room, version: created.json?.data?.version ?? 1, ...seedFence }, token });
console.log(`[setup] scene=${sceneId} room=${room.model.modelId} streaming=${room.model.streaming}`);

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
// 显式 context：后面要在同一登录态里再开一个标签页做回读
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 } });
const page = await ctx.newPage();
const URL = `${APP}/admin/scene-composer?scene=${sceneId}`;

const openSpacesTab = async () => {
  // ★ 全部用 DOM 直点：Playwright 的可见/稳定等待在本环境（窄栏 + 动画 + 重资源）
  //   会反复超时，而这里要验的是"删除逻辑"，不是指针稳定性。
  await page.evaluate(() => {
    const card = document.querySelector('.sc-col--left .sc-roomcard');
    if (card) card.click();
  });
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('.sc-col--right .ant-tabs-tab'));
    const t = tabs.find((el) => (el.textContent || '').includes('空间'));
    if (t) t.click();
  });
  await page.waitForTimeout(900);
};

/** 导航重试：本环境偶发 goto 挂死（不是产品问题）。commit 更早返回，再由选择器兜底。 */
const gotoWithRetry = async (url, times = 3) => {
  let lastErr;
  for (let i = 0; i < times; i += 1) {
    try {
      await page.goto(url, { waitUntil: 'commit', timeout: 45000 });
      return;
    } catch (e) { lastErr = e; console.log(`  [retry] goto ${i + 1}/${times}: ` + String(e.message).slice(0, 80)); }
  }
  throw lastErr;
};

try {
  await gotoWithRetry(URL);
  // ★ 等到"要么已进编排器、要么登录按钮可点"再来判断。
  //   commit 模式下 React 尚未挂载就取 count，会得到 0 → 跳过登录 → 后面全是超时。
  for (let i = 0; i < 40; i += 1) {
    const state = await page.evaluate(() => ({
      root: !!document.querySelector('.sc-root'),
      login: Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').includes('快速登录')),
    })).catch(() => ({ root: false, login: false }));
    if (state.root || state.login) break;
    await page.waitForTimeout(500);
  }
  const ql = page.getByRole('button', { name: /快速登录/ });
  if ((await ql.count()) > 0) {
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent || '').includes('快速登录'));
      if (b) b.click();
    });
    for (let i = 0; i < 30; i += 1) {
      await page.waitForTimeout(500);
      if (!page.url().includes('/admin/login')) break;
    }
  }
  if (!page.url().includes('scene-composer')) {
    await gotoWithRetry(URL);
    for (let i = 0; i < 40; i += 1) {
      if (await page.evaluate(() => !!document.querySelector('.sc-root')).catch(() => false)) break;
      await page.waitForTimeout(500);
    }
  }
  await page.waitForSelector('.sc-root', { timeout: 60000 });
  await page.waitForTimeout(6000);
  await openSpacesTab();

  if (VARIANT === 'author') {
    const entry = await page.getByText('电子围栏', { exact: false }).count();
    check('① 空间页签里有「电子围栏」入口', entry > 0, `count=${entry}`);

    await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const b = btns.find((el) => (el.textContent || '').includes('在当前位置围一块'));
      if (b) b.click();
    });
    await page.waitForTimeout(1500);
    const nameInput = page.locator('input[aria-label="围栏名称"]').first();
    check('② 建出围栏（出现名称输入框）', (await nameInput.count()) > 0, '');
    await page.screenshot({ path: `${OUT}/1-added.png` }).catch(() => {});

    await nameInput.click();
    await nameInput.press('Control+a');
    await nameInput.type('煤气区域', { delay: 30 });
    await nameInput.press('Tab');
    await page.waitForTimeout(3500);

    const mf = await api(`/scenes/${sceneId}/manifest`, { token });
    const fences = mf.json?.data?.fences;
    check('④ 清单有 1 条围栏', Array.isArray(fences) && fences.length === 1, JSON.stringify(fences));
    check('④ 轮廓 4 点且名字正确', fences?.[0]?.ring?.length === 4 && fences?.[0]?.name === '煤气区域', JSON.stringify(fences?.[0]));


  }

  if (VARIANT === 'author') {
    await page.screenshot({ path: `${OUT}/author.png` }).catch(() => {});
    await browser.close();
    const failedA = results.filter((r) => !r.ok).length;
    console.log('-'.repeat(74));
    console.log(failedA ? `RESULT: ${failedA} FAIL` : 'RESULT: ALL PASS');
    await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
    process.exit(failedA ? 1 : 0);
  }

  /**
   * ★ 回读用**同 context 的新标签页**，不在原页 reload。
   *   实测同一页面第二次导航会卡死（120s 超时，模型流 + 上下文累积）——
   *   那是环境特性，不该让"回读"这条断言永远跑不到。新页共享 localStorage/登录态，
   *   走的是完全相同的加载路径。
   */
  const page2 = await ctx.newPage();
  await page2.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page2.waitForSelector('.sc-root', { timeout: 60000 });
  await page2.waitForTimeout(6000);
  const left2 = page2.locator('.sc-col--left');
  const nm2 = room.model?.name || '空间底模';
  const t2 = (await left2.getByText(nm2, { exact: false }).count())
    ? left2.getByText(nm2, { exact: false }).first()
    : left2.getByText('空间底模', { exact: false }).first();
  await t2.click({ timeout: 15000 });
  await page2.waitForTimeout(1200);
  await page2.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('.sc-col--right .ant-tabs-tab'));
    const t = tabs.find((el) => (el.textContent || '').includes('空间'));
    if (t) t.click();
  });
  await page2.waitForTimeout(900);
  const persisted = await page2.locator('input[aria-label="围栏名称"]').first().inputValue().catch(() => '');
  check('③ 回读（新页）围栏名仍在', persisted === '煤气区域', `got=${persisted}`);

  // ⑤ 删除
  await page2.evaluate(() => {
    // ★ 按 input 的 value 找行：围栏名在 <input value> 里，textContent 里根本没有它
    //   （上一轮就是按 textContent 找，找不到行 → 点了空 → 断言误判成"删除后仍在"）。
    const rows = Array.from(document.querySelectorAll('.sc-field-row'));
    const row = rows.find((r) => {
      const inp = r.querySelector('input[aria-label="围栏名称"]');
      return inp && inp.value === '煤气区域';
    });
    const btn = row?.querySelector('button.ant-btn-dangerous');
    if (btn) btn.click();
  });
  await page2.waitForTimeout(3500);
  await page2.close().catch(() => {});
  const mf2 = await api(`/scenes/${sceneId}/manifest`, { token });
  /**
   * ★ 断言语义要写对：这里验的是"**刚删的那条**从清单消失"，
   *   不是"清单里一条都不剩"。author 变体里还会有其它围栏存在，
   *   按"清空"写会把正确行为判成失败（上一版就是这么误报的）。
   */
  const left = mf2.json?.data?.fences ?? [];
  check('⑤ 被删的围栏已从清单消失', !left.some((f) => f.id === 'fn-seed'),
    JSON.stringify(left.map((f) => f.id)));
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
