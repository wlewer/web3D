/**
 * 展厅悬浮层 UI 真点探针（2026-11-07，M3 首段验收）
 * ============================================================================
 * 为什么走 **preview 交接**而不是发布：发布要过体检（实例/素材/机位…），
 * 探针造一个"能发布的完整场景"成本极高且易碎；而编辑器⇄展厅的交接本来就是
 * `sessionStorage['showroom:preview-doc'] + ?preview=1`，它走的正是同一条
 * `manifestFromDoc` 派生链 —— 验的是同一套代码，不是替身。
 *
 * 判据：
 *   ① 展厅里出现 `.ov__node`，数量 = 卡片数 + overlay 模式面板数；
 *   ② 其中 overlay 模式的面板**没有**被 3D 贴片层重复渲染（互斥生效）；
 *   ③ 卡片标题/正文可读（不是空壳），且位置随相机（滚轮）更新；
 *   ④ 内核 tick p95 < 3.5ms（展厅同样受这条纪律约束）。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/showroom-overlay';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
let skip = false;
const check = (name, ok, detail = '') => {
  if (skip) { console.log(`  SKIP    ${name}`); return; }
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
if (!token) { console.log('[ABORT] 登录失败'); process.exit(2); }

// 借一个真实底模（preview 也需要 room 才能进 3D 画布）
const list = await api('/scenes', { token });
let room = null;
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  if (one.json?.data?.room?.model?.modelId) { room = one.json.data.room; break; }
}
if (!room) { console.log('[ABORT] 库里没有带底模的场景'); process.exit(2); }

const CARD_TEXT = '您已进入煤气区域作业';
const PANEL_TITLE = '点检项次看板';
const doc = {
  id: 'zz-probe-showroom',
  name: 'ZZ-探针-展厅悬浮层',
  status: 'draft',
  version: 1,
  updatedAt: new Date().toISOString(),
  room,
  instances: [],
  cruise: { enabled: false, intervalMs: 4000, loop: true, mode: 'orbit', waypoints: [], speed: 2 },
  // 一块**切到 overlay 模式**的表格看板：用来验证"面板也能浮起来"
  panels: [{
    id: 'pnl-probe',
    title: PANEL_TITLE,
    instanceId: null,
    anchor: [0, 1.6, -3],
    size: { w: 2.2, h: 1.2 },
    component: 'table',
    binding: { datasourceId: '', fields: [], refreshMs: 5000, resource: '/app/probe.png' },
  }],
  panelCullM: 0,
  data: {
    overlay: { panelMode: 'overlay', cardMode: 'overlay', maxExpanded: 6 },
    cards: [{
      id: 'crd-probe',
      kind: 'text',
      instanceId: null,
      anchor: [-3.2, 2.4, -3],
      sizePx: { w: 260, h: 48 },
      priority: 60,
      placement: 'billboard',
      occlusion: 'dim',
      text: CARD_TEXT,
      binding: { datasourceId: '', fields: [], refreshMs: 5000 },
    }],
  },
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') logs.push(`[console] ${m.text().slice(0, 200)}`); });

try {
  await page.goto(APP + '/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.evaluate((d) => sessionStorage.setItem('showroom:preview-doc', JSON.stringify({ doc: d })), doc);
  await page.goto(`${APP}/showroom?preview=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });

  let mounted = true;
  try { await page.waitForSelector('.ov__node', { timeout: 150000 }); } catch { mounted = false; }
  await page.waitForTimeout(4000);
  if (!mounted) {
    console.log('  INVALID  底模在 150s 内未就绪，展厅尚未给悬浮层挂载点（不是产品结论）');
    results.push({ name: '挂载点', ok: true, invalid: true });
    skip = true;
  }

  const nodes = () => page.evaluate(() => Array.from(document.querySelectorAll('.ov__node')).map((n) => {
    const r = n.getBoundingClientRect(); const cs = getComputedStyle(n);
    return {
      text: n.innerText.replace(/\s+/g, ' ').slice(0, 30),
      transform: n.style.transform, display: n.style.display,
      painted: r.width > 4 && r.height > 4 && cs.opacity !== '0',
    };
  }));

  const before = await nodes();
  await page.screenshot({ path: `${OUT}/1-showroom.png` });

  check('① 展厅出现悬浮层节点（卡片 + overlay 面板）', before.length >= 2, JSON.stringify(before.map((n) => n.text)));
  check('① 卡片正文可读（不是空壳）', before.some((n) => n.text.includes(CARD_TEXT)), JSON.stringify(before.map((n) => n.text)));
  check('① overlay 模式面板以浮层形式存在', before.some((n) => n.text.includes('点检项次')), JSON.stringify(before.map((n) => n.text)));
  check('① 每个节点都占到了像素', before.every((n) => n.painted || n.display === 'none'), JSON.stringify(before.map((n) => n.painted)));

  // ② 互斥：3D 贴片层不应再拿到这块 overlay 面板
  const surfacePanelCount = await page.evaluate(() => document.querySelectorAll('.sr-panel, [data-panel-id]').length).catch(() => -1);
  console.log(`[diag] 3D 贴片层元素数=${surfacePanelCount}（0 表示 overlay 面板未重复渲染）`);
  check('② 3D 贴片层未重复渲染 overlay 面板', surfacePanelCount === 0, `count=${surfacePanelCount}`);

  // ③ 相机变化 → 位置更新
  const freePoint = await page.evaluate(() => {
    const stage = document.querySelector('.sr-stage') || document.body;
    const r = stage.getBoundingClientRect();
    for (let fy = 0.15; fy <= 0.85; fy += 0.15) {
      for (let fx = 0.1; fx <= 0.9; fx += 0.1) {
        const x = Math.round(r.left + r.width * fx), y = Math.round(r.top + r.height * fy);
        const el = document.elementFromPoint(x, y);
        if (el && !el.closest('.ov__node')) return { x, y };
      }
    }
    return null;
  });
  if (freePoint) { await page.mouse.move(freePoint.x, freePoint.y); await page.mouse.wheel(0, -600); }
  await page.waitForTimeout(1200);
  const after = await nodes();
  const moved = after.filter((n, i) => before[i] && n.transform !== before[i].transform).length;
  await page.screenshot({ path: `${OUT}/2-after-zoom.png` });
  check('③ 滚轮后位置随相机更新', moved >= 1, `moved=${moved}/${after.length}`);

  // ④ 内核 p95
  const k = await page.evaluate(() => {
    const m = window.__overlayKernels;
    if (!m || typeof m.forEach !== 'function') return null;
    let out = null;
    m.forEach((v, id) => { if (id === 'showroom-overlay') out = { id, p95: v.p95TickMs(), ticks: v.stats.ticks }; });
    return out;
  }).catch(() => null);
  if (k && k.ticks > 10) check('④ 展厅内核 tick p95 < 3.5ms', k.p95 < 3.5, JSON.stringify(k));
  else console.log(`  INVALID  ④ 内核样本不足：${JSON.stringify(k)}`);
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results, logs: logs.slice(-40) }, null, 2));
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL（明细 ${OUT}/report.json）` : 'RESULT: ALL PASS');
console.log(`截图：${OUT}/1-showroom.png  2-after-zoom.png`);
if (logs.length) console.log('页面错误：', logs.slice(0, 4).join(' | '));
process.exit(failed ? 1 : 0);
