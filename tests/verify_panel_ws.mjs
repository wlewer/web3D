/**
 * 面板 WebSocket 批量订阅 端到端探针（2026-11-07，M3）
 * ============================================================================
 * 前端刚接上 WS 通道（此前"后端已部署、前端零消费者"）。本探针走**真实协议**：
 *   发布场景 → 拿发布令牌 → `ws://…/api/v1/scenes/public/{id}/ws?token=…`
 *   → `{action:"subscribe", panel_ids:[…]}` → 等 `subscribed` → 等 `frame`。
 *
 * 判据：① 订阅被接受且回显我们的 panel id；② 6s 内收到该面板的帧（含降级帧也算，
 * 因为"永不白屏"是后端设计）；③ 未订阅的 id 被 rejected（白名单生效）。
 *
 * 用 Node 内置 WebSocket（Node 22+ 全局可用），不引依赖。
 */
import fs from 'node:fs';

const API = process.env.PROBE_API || 'http://127.0.0.1:8000/api/v1';
const WS_BASE = process.env.PROBE_WS || 'ws://127.0.0.1:8000';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/panel-ws';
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

const created = await api('/scenes', { method: 'POST', body: { name: 'ZZ-探针-面板WS' }, token });
const sceneId = created.json?.data?.id;
if (!sceneId) { console.log('[ABORT] 建场景失败'); process.exit(2); }

// 发布体检要求 room + 至少一个实例，一并借用
const list = await api('/scenes', { token });
let room = null;
let instances = [];
for (const r of (list.json?.data ?? [])) {
  const one = await api(`/scenes/${r.id}`, { token });
  const d = one.json?.data;
  if (d?.room?.model?.modelId && Array.isArray(d.instances) && d.instances.length > 0) {
    room = d.room;
    instances = d.instances.slice(0, 1);
    break;
  }
}
if (!room) { console.log('[ABORT] 没有"底模+实例"齐全的场景'); await api(`/scenes/${sceneId}`, { method: 'DELETE', token }); process.exit(2); }

const PANEL_ID = 'pnl-ws';
await api(`/scenes/${sceneId}`, {
  method: 'PUT',
  body: {
    name: 'ZZ-探针-面板WS', version: created.json?.data?.version ?? 1, room, instances,
    panels: [{
      id: PANEL_ID, title: 'WS 探针看板', instanceId: null, anchor: [0, 1.6, -3],
      size: { w: 2, h: 1.2 }, component: 'kpi',
      binding: { datasourceId: '', fields: [], refreshMs: 2000, resource: '/app/probe.png' },
    }],
    panelCullM: 0,
  },
  token,
});

const pub = await api(`/scenes/${sceneId}/publish`, { method: 'POST', token });
if (pub.status >= 400) {
  console.log(`  INVALID  发布未过体检：${JSON.stringify(pub.json?.detail ?? '').slice(0, 200)}`);
  await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  process.exit(2);
}
const pt = pub.json?.publishToken ?? null;
console.log(`[setup] scene=${sceneId} token=${pt ? '有' : '无'}`);

const url = `${WS_BASE}/api/v1/scenes/public/${sceneId}/ws${pt ? `?token=${encodeURIComponent(pt)}` : ''}`;
const ws = new WebSocket(url);
let subscribed = null;
let frame = null;

const done = new Promise((resolve) => {
  const timer = setTimeout(() => resolve('timeout'), 15000);
  ws.onopen = () => {
    ws.send(JSON.stringify({ action: 'subscribe', panel_ids: [PANEL_ID, 'not-exist-id'] }));
  };
  ws.onmessage = (ev) => {
    let msg = null;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ''); } catch { return; }
    if (msg?.type === 'subscribed') subscribed = msg;
    if (msg?.type === 'frame' && msg.panel_id === PANEL_ID) frame = msg;
    if (subscribed && frame) { clearTimeout(timer); resolve('ok'); }
  };
  ws.onerror = () => { /* onclose 统一收尾 */ };
  ws.onclose = () => resolve('closed');
});

try {
  const outcome = await done;
  check('① 订阅被接受并回显 panel id', !!subscribed && (subscribed.panel_ids || []).includes(PANEL_ID), JSON.stringify(subscribed));
  check('③ 未登记的 id 被 rejected（白名单生效）', !!subscribed && (subscribed.rejected || []).includes('not-exist-id'), JSON.stringify(subscribed?.rejected));
  check('② 收到该面板的帧', !!frame, `outcome=${outcome} frame=${JSON.stringify(frame)?.slice(0, 180)}`);
  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ results, subscribed, frame }, null, 2).slice(0, 4000));
} catch (e) {
  check('探针执行', false, String(e.message));
} finally {
  try { ws.close(); } catch { /* 已关 */ }
  const del = await api(`/scenes/${sceneId}`, { method: 'DELETE', token });
  console.log(`[cleanup] DELETE -> ${del.status}`);
}

const failed = results.filter((r) => !r.ok).length;
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL` : 'RESULT: ALL PASS');
process.exit(failed ? 1 : 0);
