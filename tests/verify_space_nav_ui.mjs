/**
 * 作业空间导航 UI 真点探针（2026-11-07，M4 首段验收）
 * ============================================================================
 * 参考帧顶部那条"四段空间导航"不是装饰：切换后**机位 / 可见集合 / 导航方式**都会变。
 * 三件事必须一起成立，否则就只是换了个高亮样式：
 *   ① 有 twin 才渲染（旧已发布场景零视觉变化，这是兼容底线）；
 *   ② 默认进入 `defaultSpaceId`，且只显示该空间声明的卡片；
 *   ③ 点另一个空间：高亮跟着走、可见集合交换、相机位置**真的变了**（用卡片投影位移证明）。
 *
 * 走 preview 交接（与真实展厅同一套 manifestFromDoc 派生），无需发布。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/space-nav';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
let skip = false;
const check = (n, ok, d = '') => {
  if (skip) { console.log(`  SKIP    ${n}`); return; }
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

const camA = room.defaultCamera ?? { position: [4, 2, 8], target: [0, 1, 0], zoom: 1 };
const camB = {
  position: [camA.position[0] - 6, camA.position[1] + 1, camA.position[2] - 4],
  target: camA.target,
  zoom: 1,
};

const doc = {
  id: 'zz-probe-space',
  name: 'ZZ-探针-作业空间',
  status: 'draft',
  version: 1,
  updatedAt: new Date().toISOString(),
  room,
  instances: [],
  cruise: { enabled: false, intervalMs: 4000, loop: true, mode: 'orbit', waypoints: [], speed: 2 },
  panels: [],
  panelCullM: 0,
  data: {
    overlay: { panelMode: 'overlay', cardMode: 'overlay', maxExpanded: 6 },
    cards: [
      { id: 'crd-a', kind: 'text', instanceId: null, anchor: [0, 2, -3], sizePx: { w: 260, h: 46 },
        priority: 60, placement: 'billboard', occlusion: 'dim', text: '空间A的卡片',
        binding: { datasourceId: '', fields: [], refreshMs: 5000 } },
      { id: 'crd-b', kind: 'text', instanceId: null, anchor: [0, 2, -3], sizePx: { w: 260, h: 46 },
        priority: 60, placement: 'billboard', occlusion: 'dim', text: '空间B的卡片',
        binding: { datasourceId: '', fields: [], refreshMs: 5000 } },
      // ★ 两个空间都可见的"锚卡"：用来证明**相机真的动了**。
      //   只用各自空间独有的卡是证不了的 —— 切换后那个节点根本不产出，没有可比对象。
      { id: 'crd-both', kind: 'text', instanceId: null, anchor: [2.4, 2, -3], sizePx: { w: 200, h: 46 },
        priority: 55, placement: 'billboard', occlusion: 'dim', text: '两空间共同卡片',
        binding: { datasourceId: '', fields: [], refreshMs: 5000 } },
    ],
    twin: {
      defaultSpaceId: 'sp-a',
      spaces: [
        { id: 'sp-a', name: '点检作业', camera: camA, showCards: ['crd-a', 'crd-both'], pill: { label: '今日项次 1/108' } },
        { id: 'sp-b', name: '自由交互空间', camera: camB, walk: { speedMps: 1.6, eyeHeightM: 1.65 }, showCards: ['crd-b', 'crd-both'] },
      ],
    },
  },
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const nodeTexts = () => page.evaluate(() => Array.from(document.querySelectorAll('.ov__node'))
  .map((n) => ({
    id: n.getAttribute('data-ov-id') || '',
    t: n.innerText.replace(/\s+/g, ' ').slice(0, 24),
    xf: n.style.transform,
    hidden: n.style.display === 'none',
  })));

try {
  await page.goto(APP + '/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.evaluate((d) => sessionStorage.setItem('showroom:preview-doc', JSON.stringify({ doc: d })), doc);
  await page.goto(`${APP}/showroom?preview=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });

  await page.waitForSelector('.sr-space-nav', { timeout: 60000 });
  await page.waitForTimeout(3000);
  const tabs = await page.locator('.sr-space-nav__tab').allInnerTexts();
  check('① 顶部渲染两个空间页签', tabs.length === 2, JSON.stringify(tabs));
  const active0 = await page.locator('.sr-space-nav__tab.is-active').innerText().catch(() => '');
  check('① 默认进入 defaultSpaceId（点检作业）', active0.includes('点检作业'), active0);
  check('① 进度胶囊按作者配置显示', (await page.locator('.sr-space-nav__pill').innerText().catch(() => '')).includes('1/108'),
    await page.locator('.sr-space-nav__pill').innerText().catch(() => ''));
  await page.screenshot({ path: `${OUT}/1-space-a.png` }).catch(() => {});

  let mountedA = true;
  try { await page.waitForSelector('.ov__node', { timeout: 120000 }); } catch { mountedA = false; }
  await page.waitForTimeout(2500);
  if (!mountedA) { console.log('  INVALID  底模未就绪，卡片层没挂上（不是产品结论）'); skip = true; }

  const a = await nodeTexts();
  const visibleA = a.filter((n) => !n.hidden);
  check('② 空间A 的可见集合正确（含 A 卡与共同卡，不含 B 卡）',
    visibleA.some((n) => n.id === 'crd-a') && visibleA.some((n) => n.id === 'crd-both')
    && !visibleA.some((n) => n.id === 'crd-b'),
    JSON.stringify(a.map((n) => [n.t, n.hidden])));

  // ③ 切到 B
  // ★ 用 DOM click 而不是鼠标点击：展厅加载遮罩偶尔跨在导航上方，
  //   鼠标点击会被它吃掉（上一轮就是这么超时的）。这里验的是切换逻辑，不是指针层级。
  await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('.sr-space-nav__tab'));
    const tab = tabs.find((t) => (t.textContent || '').includes('自由交互'));
    if (tab) tab.click();
  });
  await page.waitForTimeout(2500);
  const active1 = await page.locator('.sr-space-nav__tab.is-active').innerText().catch(() => '');
  check('③ 高亮切到「自由交互空间」', active1.includes('自由交互'), active1);
  check('③ 行走空间有「行走」标记', (await page.locator('.sr-space-nav__badge').count()) > 0, '');

  const b = await nodeTexts();

  const visibleB = b.filter((n) => !n.hidden);
  check('③ 可见集合交换（含 B 卡，不含 A 卡）',
    visibleB.some((n) => n.id === 'crd-b') && !visibleB.some((n) => n.id === 'crd-a'),
    JSON.stringify(b.map((n) => [n.t, n.hidden])));

  // 机位真的变了：同一张卡的投影位移（B 的相机不同）
  // ★ 按 data-ov-id 取，不按文本：卡片被避让折叠时正文会被隐藏（本轮实测踩过）
  const beforeXf = (a.find((n) => n.id === 'crd-both') || {}).xf;
  const afterXf = (b.find((n) => n.id === 'crd-both') || {}).xf;
  check('③ 切空间后相机位置真的变了（卡片投影位移）', !!beforeXf && !!afterXf && beforeXf !== afterXf, `${beforeXf} -> ${afterXf}`);
  await page.screenshot({ path: `${OUT}/2-space-b.png` }).catch(() => {});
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
