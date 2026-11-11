/**
 * 电子围栏探针（2026-11-07，M5 收口）
 * ============================================================================
 * 判据（三组对照，缺任一组都证不了"告警是真的"）：
 *   ① 围栏圈住**当前机位** → 3D 表现生成（fences=1）且告警条出现；
 *   ② 围栏在旁边（相机在圈外）→ 3D 表现仍在，但**不告警**；
 *   ③ 没有围栏数据 → fences=0 且不告警（旧场景零变化）。
 *
 * 走 preview 交接（与真实展厅同一套 manifestFromDoc 派生）。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/fence';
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
/**
 * ★ 优先挑**非流式**底模：8M 流式点云在无头环境里经常"加载超时"，
 *   一次超时就会把探针整体判成 INVALID，白跑几分钟（本轮实测踩到）。
 *   小体积静态模型足够验证围栏/告警这类与底模内容无关的功能。
 */
const list = await api('/scenes', { token });
let room = null;
let fallbackRoom = null;
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  const m = one.json?.data?.room?.model;
  if (!m?.modelId) continue;
  if (!fallbackRoom) fallbackRoom = one.json.data.room;
  if (!m.streaming) { room = one.json.data.room; break; }
}
if (!room) room = fallbackRoom;
if (!room) { console.log('[ABORT] 库里没有带底模的场景'); process.exit(2); }

const cam = room.defaultCamera ?? { position: [0, 2, 8], target: [0, 1, 0], zoom: 1 };
const cx = cam.position[0];
const cz = cam.position[2];
/** 以相机脚下为中心的方形圈 */
const ringAroundCam = (radius) => [
  [cx - radius, cz - radius],
  [cx + radius, cz - radius],
  [cx + radius, cz + radius],
  [cx - radius, cz + radius],
];

const baseDoc = (fences) => ({
  id: 'zz-probe-fence',
  name: 'ZZ-探针-电子围栏',
  status: 'draft',
  version: 1,
  updatedAt: new Date().toISOString(),
  room,
  instances: [],
  cruise: { enabled: false, intervalMs: 4000, loop: true, mode: 'orbit', waypoints: [], speed: 2 },
  panels: [],
  panelCullM: 0,
  data: { overlay: { panelMode: 'surface' }, ...(fences ? { fences } : {}) },
});

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

let visited = false;
const load = async (doc) => {
  // ★ 只在第一轮进首页（首页本身很重，反复访问会把 180s 超时耗光 —— 本轮实测踩到）；
  //   之后就地改 sessionStorage + reload，走的仍是同一条 preview 派生链。
  if (!visited) {
    await page.goto(APP + '/', { waitUntil: 'domcontentloaded', timeout: 120000 });
    visited = true;
  }
  await page.evaluate((d) => sessionStorage.setItem('showroom:preview-doc', JSON.stringify({ doc: d })), doc);
  if (!page.url().includes('/showroom')) {
    await page.goto(`${APP}/showroom?preview=1`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  } else {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
  }
  // 轮询等场景效果就绪（底模大小决定 ready 时间）
  for (let i = 0; i < 60; i += 1) {
    const v = await page.evaluate(() => window.__sceneEffects?.fences).catch(() => undefined);
    if (typeof v === 'number') break;
    await page.waitForTimeout(2000);
  }
  await page.waitForTimeout(2500);
  // ★ 环境失败必须与产品缺陷分开：底模加载超时/失败时画布根本不给挂载点，
  //   此时判 FAIL 会把"网不好"记成"围栏坏了"（本轮实测踩到）。
  const failed = await page.evaluate(() => /加载失败|加载超时|展厅不可用/.test(document.body.innerText)).catch(() => false);
  if (failed) {
    console.log('  INVALID  底模加载失败/超时 —— 画布未就绪，本轮不判产品结论');
    return { fences: null, alert: false, vignette: false, alertText: '', invalid: true };
  }
  return page.evaluate(() => ({
    fences: window.__sceneEffects?.fences ?? -1,
    alert: !!document.querySelector('.sr-fence-alert'),
    vignette: !!document.querySelector('.sr-fence-vignette'),
    alertText: document.querySelector('.sr-fence-alert')?.textContent?.trim() ?? '',
  })).catch(() => ({ fences: -1, alert: false, vignette: false, alertText: '' }));
};

/**
 * ★ 一次只验一个变体（`node tests/verify_fence_ui.mjs inside|outside|none`）。
 *   为什么：同一页面连续 reload 到第二次会卡死（模型流 + 上下文累积，实测 120s 超时），
 *   这不是产品缺陷，但会让三层对照永远跑不完。每个变体独立进程 + 独立浏览器最干净。
 */
const VARIANT = (process.argv[2] || 'inside').trim();
const DOCS = {
  inside: () => baseDoc([{ id: 'f-in', name: '煤气区域', ring: ringAroundCam(6), hysteresisM: 0.6 }]),
  outside: () => baseDoc([{ id: 'f-out', name: '东侧检修区', ring: ringAroundCam(6).map(([x, z]) => [x + 400, z]), hysteresisM: 0.6 }]),
  none: () => baseDoc(null),
};
try {
  const r = await load((DOCS[VARIANT] ?? DOCS.inside)());
  if (r.invalid) { console.log('RESULT: INVALID（底模环境不可用，非产品结论）'); await browser.close(); process.exit(2); }
  if (VARIANT === 'inside') {
    check('① 圈内：围栏 3D 表现生成', r.fences === 1, JSON.stringify(r));
    check('① 圈内：告警条出现且带区域名', r.alert && r.alertText.includes('煤气区域'), JSON.stringify(r));
    check('① 圈内：红色渐晕出现', r.vignette, JSON.stringify(r));
  } else if (VARIANT === 'outside') {
    check('② 圈外：围栏仍存在', r.fences === 1, JSON.stringify(r));
    check('② 圈外：**不告警**', !r.alert && !r.vignette, JSON.stringify(r));
  } else {
    check('③ 无围栏数据：fences=0 且不告警', r.fences === 0 && !r.alert, JSON.stringify(r));
  }
  await page.screenshot({ path: `${OUT}/${VARIANT}.png` }).catch(() => {});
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
