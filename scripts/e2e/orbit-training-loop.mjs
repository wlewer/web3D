/**
 * 录制棚 → 生成页 → 真实训练 的闭环 E2E
 * 1) 多演员页签载入专用场景  2) 点「导入训练」(24 机位 1080p 上传)
 * 3) 新标签页自动装载帧  4) 点「开始生成」并捕获任务 uid
 * 5) 轮询到终态，记录各阶段耗时/参数/日志摘要
 *
 * Env: ADMIN_PASS(required), BASE, SCENE_ID, POLL_TIMEOUT_MS, KEEP_FRAMES
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const API = 'http://127.0.0.1:8000/api/v1';
const SCENE = process.env.SCENE_ID || '16906c1e-19c8-41cd-b8e5-e4fa499bcfe9';
const PASS = process.env.ADMIN_PASS;
const POLL_TIMEOUT_MS = Number(process.env.POLL_TIMEOUT_MS || 6 * 3600 * 1000);
if (!PASS) { console.error('ADMIN_PASS env required'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = '.workbuddy/orbit-training-loop.json';

function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }

const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PASS }) });
const auth = (await login.json()).data;
const tok = auth.access_token;

const browser = await chromium.launch({ headless: false, args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-gpu'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
await ctx.addInitScript(({ tok, user }) => {
  localStorage.setItem('access_token', tok);
  localStorage.setItem('user_info', JSON.stringify(user));
}, { tok, user: auth.user || {} });

const result = { scene: SCENE, startedAt: new Date().toISOString(), steps: [] };
try {
  const page = await ctx.newPage();
  await page.goto(`${BASE}/admin/media/orbit-capture`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.oc-bottombar', { timeout: 30000 });
  await sleep(2000);
  if (!(await page.locator('.oc-hub-tabs').count())) {
    await page.getByText('打开模型中心', { exact: true }).first().click();
    await page.waitForSelector('.oc-hub-tabs', { timeout: 10000 });
  }
  await page.evaluate(() => [...document.querySelectorAll('.oc-hub-tab')].find((x) => (x.textContent || '').includes('多演员'))?.click());
  await page.locator('.oc-hub-multi input[placeholder]').first().fill(SCENE);
  await page.evaluate(() => [...document.querySelectorAll('.oc-hub-multi button')].find((x) => (x.textContent || '').replace(/\s+/g, '').includes('载入场景'))?.click());
  const selects = page.locator('.oc-hub-multi .ant-select');
  for (let i = 0; i < 30; i += 1) {
    await sleep(1000);
    const text = await page.evaluate(() => (document.querySelector('.oc-hub-multi')?.innerText || '').replace(/\s+/g, ' '));
    if (/全身覆盖\s*3\/3/.test(text) && (await selects.count()) >= 2) break;
  }
  result.steps.push({ step: 'scene-loaded', at: new Date().toISOString() });
  log('scene loaded');

  const popupPromise = ctx.waitForEvent('page', { timeout: 600000 });
  const importBtn = page.locator('.oc-hub-multi').getByText('导入训练', { exact: true }).first();
  await importBtn.waitFor({ timeout: 30000 });
  const t0 = Date.now();
  await importBtn.click();
  const gen = await popupPromise;
  await gen.waitForSelector('body', { timeout: 30000 });
  result.steps.push({ step: 'popup-opened', ms: Date.now() - t0 });
  log('generation tab opened', result.steps.at(-1).ms, 'ms');

  // 等待帧装载完成（缩略图或“共 N 张”）
  let frameCount = 0;
  for (let i = 0; i < 90; i += 1) {
    await sleep(2000);
    frameCount = await gen.evaluate(() => {
      const m = (document.body.innerText || '').match(/共\s*(\d+)\s*张/);
      if (m) return Number(m[1]);
      return document.querySelectorAll('.os-file-item, .ant-upload-list-item-container').length;
    });
    if (frameCount >= 8) break;
  }
  result.steps.push({ step: 'frames-imported', count: frameCount });
  log('frames imported', frameCount);
  if (frameCount < 8) throw new Error(`导入帧不足 8 张：${frameCount}`);

  // 读取当前训练参数（默认 CPU / 4 线程 / 2000 / 7000）
  const params = await gen.evaluate(() => {
    const txt = (document.body.innerText || '').replace(/\s+/g, ' ');
    const iters = txt.match(/(\d{3,6})\s*步/)?.[1] || null;
    return { textSample: txt.slice(0, 400), itersHint: iters };
  });
  result.params = params;

  const submitResp = gen.waitForResponse((r) => r.url().includes('/api/v1/generation/opensplat') && r.request().method() === 'POST', { timeout: 600000 });
  await gen.getByText('开始生成', { exact: false }).first().click();
  const resp = await submitResp;
  const fd = await resp.request().formData().catch(() => null);
  if (fd && typeof fd.entries === 'function') {
    result.submitParams = Object.fromEntries(
      [...fd.entries()].filter(([k]) => k !== 'files').map(([k, v]) => [k, typeof v === 'string' ? v : String(v)]),
    );
    result.submitFileCount = [...fd.values()].filter((v) => typeof v !== 'string').length;
    log('params', JSON.stringify(result.submitParams), 'files', result.submitFileCount);
  }
  const body = await resp.json().catch(() => null);
  const uid = body?.uid || body?.task_id || null;
  if (!uid) throw new Error(`提交未返回 uid: HTTP ${resp.status()} ${JSON.stringify(body).slice(0, 200)}`);
  result.taskUid = uid;
  result.submitAt = new Date().toISOString();
  log('training submitted', uid);
  await gen.screenshot({ path: 'shots/orbit-training-submitted.png' });

  // 轮询到终态
  let last = null;
  const started = Date.now();
  const phaseTimes = {};
  while (Date.now() - started < POLL_TIMEOUT_MS) {
    const r = await fetch(`${API}/experimental/task/${uid}`);
    const j = await r.json().catch(() => null);
    last = j?.data || j;
    const p = Number(last?.progress || 0);
    const phase = last?.step_info || last?.message || last?.status || 'unknown';
    if (!phaseTimes[phase]) phaseTimes[phase] = { at: Date.now() - started, progress: p };
    if (last?.status === 'completed' || last?.status === 'success' || last?.result_url) break;
    if (last?.status === 'failed') break;
    await sleep(10000);
  }
  result.finishedAt = new Date().toISOString();
  result.elapsedMs = Date.now() - started;
  result.phaseTimes = phaseTimes;
  result.final = last;
  log('training finished', last?.status, 'elapsed', Math.round(result.elapsedMs / 1000), 's');
  await gen.screenshot({ path: 'shots/orbit-training-finished.png' });
} finally {
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  await browser.close();
}
console.log(JSON.stringify({ uid: result.taskUid, status: result.final?.status, elapsedSec: Math.round((result.elapsedMs || 0) / 1000), frames: result.steps.find((s) => s.step === 'frames-imported')?.count }, null, 1));
