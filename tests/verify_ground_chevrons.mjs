/**
 * 地面导航箭头探针（2026-11-07，M5 首段验收）
 * ============================================================================
 * 参考帧 img_5 的蓝色 V 形箭头：贴地、随通道拐弯、串成引导线。
 * 它由**巡航航点自动推导**（不需要新编排入口），所以判据要同时验正负两面：
 *   ① path 模式 + ≥2 航点 → 生成实例（count > 0），并出现在画面里（截图）；
 *   ② orbit 模式 → **不生成**（没有"路径"这回事，硬画等于伪造引导）；
 *   ③ 航点不足 2 个 → 不生成（不抛错）。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/ground-chevrons';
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
let room = null;
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  if (one.json?.data?.room?.model?.modelId) { room = one.json.data.room; break; }
}
if (!room) { console.log('[ABORT] 库里没有带底模的场景'); process.exit(2); }

const cam = room.defaultCamera ?? { position: [4, 2, 8], target: [0, 1, 0], zoom: 1 };
const t = cam.target;
const wp = (dx, dz, dy = 0) => ({
  id: `w${dx}_${dz}`,
  position: [t[0] + dx, (t[1] ?? 1) - 0.9 + dy, t[2] + dz],
  target: [t[0] + dx * 1.6, (t[1] ?? 1) - 0.9, t[2] + dz * 1.6],
});

const baseDoc = (cruise) => ({
  id: 'zz-probe-chevrons',
  name: 'ZZ-探针-地面箭头',
  status: 'draft',
  version: 1,
  updatedAt: new Date().toISOString(),
  room,
  instances: [],
  cruise,
  panels: [],
  panelsCullM: 0,
  data: { overlay: { panelMode: 'surface' } },
});

const pathCruise = {
  enabled: false, intervalMs: 4000, loop: false, mode: 'path', speed: 2,
  waypoints: [wp(-8, -6), wp(0, -2), wp(8, 4), wp(12, 10)],
};
const orbitCruise = { enabled: false, intervalMs: 4000, loop: true, mode: 'orbit', speed: 2, waypoints: [] };

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const load = async (doc) => {
  await page.goto(APP + '/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.evaluate((d) => sessionStorage.setItem('showroom:preview-doc', JSON.stringify({ doc: d })), doc);
  await page.goto(`${APP}/showroom?preview=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  // 等 3D 画布就绪（ready 置位后才会生成场景效果）
  // ★ 轮询而不是固定等待：底模大小决定 ready 时间（小模型 3s、8M 点云 40s+）。
  //   等不到就返回 -1（= 功能没跑到），与 0（= 算过了、不该有）严格区分。
  for (let i = 0; i < 60; i += 1) {
    const v = await page.evaluate(() => window.__sceneEffects?.chevrons).catch(() => undefined);
    if (typeof v === 'number') { await page.waitForTimeout(1500); return v; }
    await page.waitForTimeout(2000);
  }
  return -1;
};

try {
  const nPath = await load(baseDoc(pathCruise));
  check('① path 模式生成地面箭头实例', nPath > 0, `count=${nPath}`);
  await page.screenshot({ path: `${OUT}/1-chevrons.png` }).catch(() => {});

  const nOrbit = await load(baseDoc(orbitCruise));
  check('② orbit 模式不生成（不伪造引导）', nOrbit === 0, `count=${nOrbit}`);
  await page.screenshot({ path: `${OUT}/2-orbit-none.png` }).catch(() => {});

  const nOne = await load(baseDoc({ ...pathCruise, waypoints: [wp(0, 0)] }));
  check('③ 航点不足 2 个不生成', nOne === 0, `count=${nOne}`);
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results, logs: logs.slice(-20) }, null, 2));
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL（${OUT}/report.json）` : 'RESULT: ALL PASS');
if (logs.length) console.log('页面错误：', logs.slice(0, 3).join(' | '));
process.exit(failed ? 1 : 0);
