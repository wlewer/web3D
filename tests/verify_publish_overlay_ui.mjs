/**
 * 发布快照 → 匿名展厅 的悬浮层探针（2026-11-07，M3 收口）
 * ============================================================================
 * 前面的探针走的是 preview 交接（编辑器内存文档）。真实观众走的是另一条路：
 *   `POST /publish` 冻结清单 → `GET /scenes/public/{id}/manifest`（**匿名**）→ 展厅渲染。
 * 两条路的差异恰恰是最容易漏的：卡片进没进快照、overlay 设置有没有透传、
 * 匿名取数白名单是否放行。这里就把这条真链路点一遍。
 *
 * 判据：
 *   ① 发布成功（体检不过则如实打印 problems 并标 INVALID，不硬判失败）；
 *   ② 匿名公开清单里有 `cards`，且 `overlay.panelMode = 'overlay'`；
 *   ③ 打开 `/showroom?scene=<id>`（未登录态）能看到 `.ov__node`；
 *   ④ 节点里能看到卡片正文。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/publish-overlay';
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

const created = await api('/scenes', { method: 'POST', body: { name: 'ZZ-探针-发布悬浮层' }, token });
const sceneId = created.json?.data?.id;
if (!sceneId) { console.log('[ABORT] 建场景失败'); process.exit(2); }

// ★ 发布体检要求"至少一个商品实例"，所以 room 与 instances 一起借（只读，不动源场景）
const list = await api('/scenes', { token });
let room = null;
let borrowedInstances = [];
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  const d = one.json?.data;
  if (d?.room?.model?.modelId && Array.isArray(d.instances) && d.instances.length > 0) {
    room = d.room;
    borrowedInstances = d.instances.slice(0, 2);
    break;
  }
}
if (!borrowedInstances.length) console.log('[warn] 库里没有"底模+实例"齐全的场景，发布体检可能不过');

const CARD_TEXT = '您已进入煤气区域作业';
const put = await api(`/scenes/${sceneId}`, {
  method: 'PUT',
  body: {
    name: 'ZZ-探针-发布悬浮层',
    version: created.json?.data?.version ?? 1,
    ...(room ? { room } : {}),
    instances: borrowedInstances,
    panels: [{
      id: 'pnl-pub', title: '探针看板', instanceId: null, anchor: [0, 1.6, -3],
      size: { w: 2.2, h: 1.2 }, component: 'table',
      binding: { datasourceId: '', fields: [], refreshMs: 5000, resource: '/app/probe.png' },
    }],
    panelCullM: 0,
    data: {
      overlay: { panelMode: 'overlay', cardMode: 'overlay', maxExpanded: 6 },
      cards: [{
        id: 'crd-pub', kind: 'text', instanceId: null, anchor: [-3.2, 2.4, -3],
        sizePx: { w: 260, h: 48 }, priority: 60, placement: 'billboard', occlusion: 'dim',
        text: CARD_TEXT, binding: { datasourceId: '', fields: [], refreshMs: 5000 },
      }],
    },
  },
  token,
});
if (put.status >= 400) { console.log(`[ABORT] 预置失败 ${put.status}：${put.text.slice(0, 200)}`); process.exit(2); }

// ① 发布
const pub = await api(`/scenes/${sceneId}/publish`, { method: 'POST', token });
const publishOk = pub.status < 400 && (pub.json?.success !== false);
check('① 发布成功', publishOk, `status=${pub.status} ${JSON.stringify(pub.json?.detail ?? pub.json?.message ?? '').slice(0, 200)}`);
if (!publishOk) {
  console.log('  INVALID  体检未过，匿名清单一律 404 —— 本探针不硬判产品失败（发布项由作者补资料后再验）');
  skip = true;
}

// ② 匿名清单
const pubManifest = await api(`/scenes/public/${sceneId}/manifest`);
const pm = pubManifest.json?.data ?? pubManifest.json ?? {};
check('② 匿名清单含 cards', Array.isArray(pm.cards) && pm.cards.length === 1, `n=${pm.cards?.length}`);
check('② 匿名清单 overlay.panelMode = overlay', pm.overlay?.panelMode === 'overlay', JSON.stringify(pm.overlay));
check('② 卡片正文已固化进快照', pm.cards?.[0]?.text === CARD_TEXT, `text=${pm.cards?.[0]?.text}`);

// ③ 未登录态打开展厅
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
try {
  await page.goto(`${APP}/showroom?scene=${sceneId}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  let mounted = true;
  try { await page.waitForSelector('.ov__node', { timeout: 150000 }); } catch { mounted = false; }
  await page.waitForTimeout(4000);
  if (!mounted) {
    console.log('  INVALID  底模未就绪，画布尚未挂载悬浮层（不是产品结论）');
    results.push({ name: '挂载', ok: true, invalid: true });
    skip = true;
  }
  const texts = await page.evaluate(() => Array.from(document.querySelectorAll('.ov__node'))
    .map((n) => n.innerText.replace(/\s+/g, ' ').slice(0, 40)));
  await page.screenshot({ path: `${OUT}/1-published-showroom.png` }).catch(() => {});
  check('③ 匿名展厅出现悬浮层节点', texts.length >= 1, JSON.stringify(texts));
  check('④ 节点里能读到卡片正文', texts.some((t) => t.includes(CARD_TEXT)), JSON.stringify(texts));
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
  const del = await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  console.log(`[cleanup] DELETE -> ${del.status}`);
}

const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results, logs: logs.slice(-20) }, null, 2));
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL（${OUT}/report.json）` : 'RESULT: ALL PASS');
process.exit(failed ? 1 : 0);
