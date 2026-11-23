/**
 * P1b smoke: SceneDocument -> actors -> full-body coverage -> clip switch -> 1080p QC.
 * Prereq: backend :8000 + frontend :5173, dedicated test scene exists.
 * Usage: node scripts/e2e/p1b-smoke.mjs
 * Env: BASE, API, SCENE_ID, ADMIN_USER, ADMIN_PASS
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import JSZip from 'jszip';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const API = process.env.API || 'http://127.0.0.1:8000/api/v1';
const SCENE_ID = process.env.SCENE_ID || '16906c1e-19c8-41cd-b8e5-e4fa499bcfe9';
const USER = process.env.ADMIN_USER || 'admin';
const PASS = process.env.ADMIN_PASS || '';
if (!PASS) { console.error('ADMIN_PASS env required'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(msg) {
  console.log(`FAIL ${msg}`);
  process.exitCode = 1;
}

const loginRes = await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS }),
});
if (!loginRes.ok) {
  console.error(`login failed HTTP ${loginRes.status}`);
  process.exit(1);
}
const body = await loginRes.json();
const data = body.data || body;
const token = data.access_token;
const user = data.user || {};

const browser = await chromium.launch({ headless: false, args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-gpu'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(({ token, user }) => {
  try {
    localStorage.setItem('access_token', token);
    localStorage.setItem('user_info', JSON.stringify(user));
  } catch { /* noop */ }
}, { token, user });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));

try {
  await page.goto(`${BASE}/admin/media/orbit-capture`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.oc-bottombar', { timeout: 30000 });
  await sleep(1800);

  let hub = await page.locator('.oc-hub-tabs').count();
  if (!hub) {
    await page.getByText('打开模型中心', { exact: true }).first().click();
    await page.waitForSelector('.oc-hub-tabs', { timeout: 10000 });
  }
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.oc-hub-tab')].find((x) => (x.textContent || '').includes('多演员'));
    tab?.click();
  });
  await sleep(1200);
  await page.locator('.oc-hub-multi input[placeholder]').first().fill(SCENE_ID);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.oc-hub-multi button')].find((x) => (x.textContent || '').replace(/\s+/g, '').includes('载入场景'));
    btn?.click();
  });

  let text = '';
  for (let i = 0; i < 40; i += 1) {
    await sleep(1000);
    text = await page.evaluate(() => (document.querySelector('.oc-hub-multi')?.innerText || '').replace(/\s+/g, ' '));
    if (text.includes('已载入')) break;
  }
  if (!text.includes('已载入')) fail('scene not loaded');
  // wait for coverage line + runtime rows (loaded callback fires after models mount)
  const selects = page.locator('.oc-hub-multi .ant-select');
  for (let i = 0; i < 20; i += 1) {
    await sleep(1000);
    text = await page.evaluate(() => (document.querySelector('.oc-hub-multi')?.innerText || '').replace(/\s+/g, ' '));
    if (/全身覆盖\s*3\/3/.test(text) && (await selects.count()) >= 2) break;
  }
  if (!/全身覆盖\s*3\/3/.test(text)) fail('full-body coverage != 3/3');
  if ((await selects.count()) < 2) fail('no animated actor clip selects');
  if (process.env.ANIM === '1') {
    await page.evaluate(() => {
      const label = [...document.querySelectorAll('.oc-hub-multi label')].find((x) => (x.textContent || '').includes('动作取景'));
      label?.click();
    });
    await sleep(2500);
  }
  const before = (await selects.first().textContent()) || '';
  let after = before;
  if (process.env.KEEP_CLIP !== '1') {
    await selects.first().click();
    await sleep(300);
    const optWalking = page.locator('.ant-select-item-option').filter({ hasText: 'Walking' });
    if (await optWalking.count()) await optWalking.first().click();
    else await page.locator('.ant-select-item-option').nth(1).click();
    await sleep(400);
    after = (await selects.first().textContent()) || '';
    if (after === before) fail('clip did not change');
  }

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.oc-hub-multi button')].find((x) => (x.textContent || '').replace(/\s+/g, '').includes('1080p质检'));
    btn?.click();
  });
  let qc = '';
  for (let i = 0; i < 40; i += 1) {
    await sleep(1000);
    qc = await page.evaluate(() => {
      const m = document.querySelector('.oc-hub-multi')?.innerText || '';
      return (m.match(/1920×1080[^\n]*/) || [''])[0].replace(/\s+/g, ' ');
    });
    if (qc) break;
  }
  if (!qc.includes('1920×1080')) fail('QC frame not 1920x1080');
  if (!qc.includes('质检通过')) fail(`QC not passed: ${qc}`);
  if (process.env.PACK === '1') {
    if (process.env.KEEP_CLIP !== '1') {
      // 480 帧样片用原地动作（Idle），避免位移动作把演员带出取景导致覆盖掉档
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('.oc-hub-multi button')].find((x) => (x.textContent || '').trim() === 'Idle');
        btn?.click();
      });
      await sleep(1200);
    }
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 420000 }),
      page.evaluate(() => {
        const btn = [...document.querySelectorAll('.oc-hub-multi button')].find((x) => (x.textContent || '').replace(/\s+/g, '').includes('1080p打包'));
        btn?.click();
      }),
    ]);
    let packLine = '';
    for (let i = 0; i < 200; i += 1) {
      await sleep(2000);
      const m = await page.evaluate(() => (document.querySelector('.oc-hub-multi')?.innerText || '').replace(/\s+/g, ' '));
      const hit = m.match(/\d+ 帧[^ ]*[^]{0,120}?T[012]/);
      if (hit) { packLine = hit[0]; break; }
    }
    if (!packLine) fail('pack finished without grade');
    else {
      console.log('PACK', packLine);
      if (!/T[12]/.test(packLine)) fail(`pack grade not T1/T2: ${packLine}`);
    }
    const dl = await download.path();
    if (!dl) fail('zip download missing');
    else {
      const zip = await JSZip.loadAsync(fs.readFileSync(dl));
      const meta = JSON.parse(await zip.file('metadata.json').async('string'));
      const occCams = (meta.occlusion || []).length;
      const occFrames = (meta.frames || []).filter((f) => (f.occluded_actors || []).length).length;
      const summary = { frames: (meta.frames || []).length, actors: (meta.actors || []).length, occlusionCams: occCams, occlusionFrames: occFrames, zipBytes: fs.statSync(dl).size };
      console.log('META', JSON.stringify(summary));
      if (summary.frames !== 480) fail(`zip frames != 480: ${summary.frames}`);
      if (!summary.actors) fail('zip actors missing');
      if (!occCams || !occFrames) fail('zip occlusion metadata missing');
    }
  }

  await page.screenshot({ path: 'shots/p1b-smoke.png' });
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);

  console.log(JSON.stringify({ scene: SCENE_ID, coverage: '3/3', clipBefore: before.trim(), clipAfter: after.trim(), qc, errors }, null, 1));
  if (!process.exitCode) console.log('PASS p1b smoke');
} finally {
  await browser.close();
}
