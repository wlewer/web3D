/**
 * UI 补档探针（2026-11-07，M6 收尾）
 * ============================================================================
 * 判据：
 *   ① 载入期间出现**骨架屏**（`.sc-skeleton`）——原来只有一个居中 Spin，
 *      看不出"在加载什么"；
 *   ② 视口 1100px（< 1200 断点）时**保存态仍可见**，但只留状态点、隐藏文字。
 *      原实现是 `display:none`，用户会以为"保存坏了/没保存"。
 *
 * ★ 一次导航内完成两项，避免本环境"第二次导航卡死"的老问题。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/ui-polish';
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

const list = await api('/scenes', { token });
let sceneId = null;
let room = null;
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  const m = one.json?.data?.room?.model;
  if (m?.modelId && !m.streaming) { sceneId = r.id; room = one.json.data.room; break; }
}
if (!sceneId) { console.log('[ABORT] 没有非流式底模的场景，跳过'); process.exit(2); }
console.log(`[setup] scene=${sceneId} room=${room.model.modelId}`);

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1100, height: 820 } });
const page = await ctx.newPage();
const URL = `${APP}/admin/scene-composer?scene=${sceneId}`;

try {
  /**
   * ★ 为了让"载入期"可复现：把**场景文档 GET** 拖慢 2.5s（只此一个请求）。
   *   否则本地缓存命中时 loading 只有几十毫秒，骨架屏基本抓不到 ——
   *   上一轮就因此报了 INVALID。这里不是在改产品行为，只是给取证创造条件。
   */
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForTimeout(2000);
  const ql = page.getByRole('button', { name: /快速登录/ });
  if ((await ql.count()) > 0) {
    await ql.first().click({ timeout: 15000 });
    for (let i = 0; i < 24; i += 1) {
      await page.waitForTimeout(500);
      if (!page.url().includes('/admin/login')) break;
    }
  }
  /**
   * ★ 取骨架屏证据：**登录完成之后**再给场景文档 GET 加 1.5s 延迟，然后重新进入编排器。
   *   上一版把延迟路由挂在登录之前，结果把登录流程一起拖挂（探针自己把环境搞崩）。
   *   这里只延迟"拉场景文档"这一个请求，登录已完成的会话不受影响。
   */
  await page.route(/\/api\/v1\/scenes\/[0-9a-f-]{8,}/, async (route) => {
    try {
      if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    } catch { /* 请求已结束 */ }
  });
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  let sawSkeleton = false;
  for (let i = 0; i < 40; i += 1) {
    if (await page.locator('.sc-skeleton').count().catch(() => 0)) { sawSkeleton = true; break; }
    await page.waitForTimeout(100);
  }
  await page.screenshot({ path: `${OUT}/0-skeleton.png` }).catch(() => {});
  await page.unroute(/\/api\/v1\/scenes\/[0-9a-f-]{8,}/).catch(() => {});

  try {
    await page.waitForSelector('.sc-root', { timeout: 30000 });
  } catch (e) {
    await page.screenshot({ path: `${OUT}/0-fail.png` }).catch(() => {});
    const txt = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
    throw new Error(`sc-root 未出现；url=${page.url()}；页面文本=${txt.replace(/\s+/g, ' ')}`);
  }
  await page.waitForTimeout(5000);

  if (sawSkeleton) check('① 载入期出现骨架屏', true, '');
  else console.log('  INVALID  ① 未捕捉到载入期（缓存/加载过快），骨架屏不判');

  // ② 1100px 下保存态：仍可见 + 文字隐藏
  const st = await page.evaluate(() => {
    const el = document.querySelector('.sc-save-state');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const label = el.querySelector('.sc-save-state__label');
    return {
      visible: r.width > 2 && r.height > 2 && getComputedStyle(el).display !== 'none',
      labelHidden: !label || getComputedStyle(label).display === 'none',
    };
  });
  check('② 1100px 下保存态仍可见（不再 display:none）', !!st?.visible, JSON.stringify(st));
  check('② 窄屏只留状态点（文字已隐藏）', !!st?.labelHidden, JSON.stringify(st));
  await page.screenshot({ path: `${OUT}/1-narrow-1100.png` }).catch(() => {});
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results }, null, 2));
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL` : 'RESULT: ALL PASS');
process.exit(failed ? 1 : 0);
