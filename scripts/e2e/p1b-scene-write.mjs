/**
 * P1b scene-motion e2e:
 *   切到非默认 clip(Wave) -> 写入场景 -> 后端 stageActor.motion 落库
 *   -> 全新浏览器上下文（无本机动作缓存）载入同场景仍为 Wave
 *   -> 恢复场景原值（finally，CAS）
 * Prereq: backend :8000, frontend :5173, dedicated test scene.
 * Env: ADMIN_PASS(required), BASE, API, SCENE_ID, ADMIN_USER
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const API = process.env.API || 'http://127.0.0.1:8000/api/v1';
const SCENE = process.env.SCENE_ID || '16906c1e-19c8-41cd-b8e5-e4fa499bcfe9';
const USER = process.env.ADMIN_USER || 'admin';
const PASS = process.env.ADMIN_PASS;
if (!PASS) { console.error('ADMIN_PASS env required'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(msg) {
  console.log(`FAIL ${msg}`);
  process.exitCode = 1;
}

const login = await fetch(`${API}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS }),
});
if (!login.ok) { console.error(`login failed HTTP ${login.status}`); process.exit(1); }
const body = await login.json();
const tok = (body.data || body).access_token;
const user = (body.data || body).user || {};
const H = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' };

const before = await fetch(`${API}/scenes/${SCENE}`, { headers: H });
if (!before.ok) { console.error(`scene GET HTTP ${before.status}`); process.exit(1); }
const beforeDoc = (await before.json()).data;
const origMotions = beforeDoc.instances.map((it) => it?.stageActor?.motion ?? null);

async function openAndLoad(page) {
  await page.goto(`${BASE}/admin/media/orbit-capture`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.oc-bottombar', { timeout: 30000 });
  await sleep(1800);
  if (!(await page.locator('.oc-hub-tabs').count())) {
    await page.getByText('打开模型中心', { exact: true }).first().click();
    await page.waitForSelector('.oc-hub-tabs', { timeout: 10000 });
  }
  await page.evaluate(() => [...document.querySelectorAll('.oc-hub-tab')].find((x) => (x.textContent || '').includes('多演员'))?.click());
  await page.locator('.oc-hub-multi input[placeholder]').first().fill(SCENE);
  await page.evaluate(() => [...document.querySelectorAll('.oc-hub-multi button')].find((x) => (x.textContent || '').replace(/\s+/g, '').includes('载入场景'))?.click());
  await page.waitForFunction(() => (document.querySelector('.oc-hub-multi')?.innerText || '').includes('已载入'), null, { timeout: 60000 });
  for (let i = 0; i < 20; i += 1) {
    await sleep(1000);
    if ((await page.locator('.oc-hub-multi .ant-select').count()) >= 2) break;
  }
}

const browser = await chromium.launch({ headless: false, args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-gpu'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(({ tok, user }) => {
    localStorage.setItem('access_token', tok);
    localStorage.setItem('user_info', JSON.stringify(user));
  }, { tok, user });
  const page = await ctx.newPage();
  await openAndLoad(page);

  await page.evaluate(() => [...document.querySelectorAll('.oc-hub-multi button')].find((x) => (x.textContent || '').trim() === 'Wave')?.click());
  await sleep(1200);
  await page.locator('.oc-hub-multi').getByText('写入场景', { exact: true }).first().click();
  await page.locator('.oc-hub-multi').getByText('动作已写入场景（跨设备生效）', { exact: false }).first().waitFor({ timeout: 30000 });

  const after = await (await fetch(`${API}/scenes/${SCENE}`, { headers: H })).json();
  const written = after.data.instances
    .map((it) => ({ id: it.instanceId, motion: it?.stageActor?.motion ?? null }))
    .filter((x) => x.motion?.kind === 'clip');
  if (written.length < 2) fail(`expected >=2 clip motions, got ${written.length}`);
  if (!written.every((w) => w.motion.clip === 'Wave')) fail(`unexpected clips ${JSON.stringify(written)}`);
  await page.screenshot({ path: 'shots/p1b-scene-write.png' });

  // 跨设备：全新上下文，无本机动作缓存
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx2.addInitScript(({ tok, user }) => {
    localStorage.clear();
    localStorage.setItem('access_token', tok);
    localStorage.setItem('user_info', JSON.stringify(user));
  }, { tok, user });
  const p2 = await ctx2.newPage();
  await openAndLoad(p2);
  const freshClips = await p2.evaluate(() => [...document.querySelectorAll('.oc-hub-multi .ant-select')].map((e) => e.textContent?.trim()));
  const localKeys = await p2.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('oc.stageActorMotion')).length);
  if (!freshClips.some((c) => (c || '').includes('Wave'))) fail(`fresh context clips ${JSON.stringify(freshClips)}`);
  if (localKeys !== 0) fail(`fresh context has ${localKeys} local motion keys`);
  await p2.screenshot({ path: 'shots/p1b-scene-write-crossdevice.png' });
  await ctx2.close();

  console.log(JSON.stringify({ scene: SCENE, clipActors: written.length, freshClips, localMotionKeys: localKeys }, null, 1));
  if (!process.exitCode) console.log('PASS p1b scene-motion');
} finally {
  await browser.close();
  const cur = await (await fetch(`${API}/scenes/${SCENE}`, { headers: H })).json();
  const restored = cur.data.instances.map((it, i) => {
    const m = origMotions[i];
    const actor = it.stageActor && typeof it.stageActor === 'object' ? { ...it.stageActor } : null;
    if (!actor) return it;
    if (m) actor.motion = m; else delete actor.motion;
    return { ...it, stageActor: actor };
  });
  const r = await fetch(`${API}/scenes/${SCENE}`, {
    method: 'PUT', headers: H, body: JSON.stringify({ version: cur.version, instances: restored }),
  });
  const check = await (await fetch(`${API}/scenes/${SCENE}`, { headers: H })).json();
  const clipLeft = check.data.instances.filter((it) => it?.stageActor?.motion?.kind === 'clip').length;
  console.log('RESTORE', r.status, 'remaining clip motions', clipLeft);
}
