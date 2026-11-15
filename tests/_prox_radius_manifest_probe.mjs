/**
 * 走近讲解半径：scenes.data.audioGuide.radiusM 是否真的进发布清单（2026-11-13）
 *   M1 配了 radiusM=25 → 清单 audioGuide.radiusM=25
 *   M2 没配 → 清单不出现 audioGuide（旧清单键集零变化）
 *   M3 非法值（999）→ 不下发（回退缺省 5）
 *   M4 显式关闭 → {"enabled": false}（不夹带 radiusM）
 * 临时场景用完软删。
 */
const API = 'http://127.0.0.1:8000/api/v1';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};
const scenes = [];
const rr = await api('/models/d3eedb47-6216-4a3b-a26a-8722c40a984a');
const ROOM = rr.body?.data ?? rr.body;
const ir = await api('/models/d571a9e5-be8a-4b56-a602-601a84296018');
const INST = ir.body?.data ?? ir.body;
const lr = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
token = (await lr.json())?.data?.access_token ?? '';

async function make(name, data) {
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name }) });
  const id = (c.body.data || c.body).id; scenes.push(id);
  await api(`/scenes/${id}`, {
    method: 'PUT', body: JSON.stringify({
      name, status: 'draft', panels: [],
      instances: [{
        instanceId: 'inst-r', model: { modelId: INST.id, name: INST.name, url: `http://localhost:8000${INST.model_url}`, format: 'glb' },
        alias: '半径测试件', transform: { position: [0, 0.5, 0], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [],
        info: { tagline: '测试', summary: '用于验证走近讲解半径配置。' }, posterImage: null, shotCamera: null,
      }],
      data,
      room: {
        model: { modelId: ROOM.id, name: ROOM.name, url: `http://localhost:8000${ROOM.model_url}`, format: String(ROOM.format), streaming: false },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1, 3], target: [0, 1, 0], fov: 60 }, description: '',
      },
    }),
  });
  const bak = await api(`/scenes/${id}`);
  const stored = (bak.body?.data ?? bak.body)?.data ?? null;
  console.log(`  [${name}] 落库 data keys=${JSON.stringify(stored && Object.keys(stored))} audioGuide=${JSON.stringify(stored?.audioGuide ?? null)}`);
  const pub = await api(`/scenes/${id}/publish`, { method: 'POST' });
  const mr = await fetch(`${API}/scenes/public/${id}/manifest`);
  const man = await mr.json().catch(() => null);
  return { id, pub: pub.status, manStatus: mr.status, man, pubMsg: pub.body?.detail ?? pub.body?.message ?? null };
}

try {
  const a = await make('探针-半径-25', { audioGuide: { radiusM: 25 } });
  A('M1 radiusM=25 下发到清单', a.pub === 200 && a.man?.data?.audioGuide?.radiusM === 25,
    `pub=${a.pub} ${a.pubMsg ?? ''} man=${a.manStatus} audioGuide=${JSON.stringify(a.man?.data?.audioGuide ?? null)}`);
  const b = await make('探针-半径-缺省', {});
  A('M2 未配置 → 清单无 audioGuide（旧清单零变化）', b.pub === 200 && !('audioGuide' in (b.man?.data ?? {})), `pub=${b.pub} man=${b.manStatus} audioGuide=${JSON.stringify(b.man?.data?.audioGuide ?? null)}`);
  const c = await make('探针-半径-非法', { audioGuide: { radiusM: 999 } });
  A('M3 非法半径（999）不下发', c.pub === 200 && !c.man?.data?.audioGuide?.radiusM, JSON.stringify(c.man?.data?.audioGuide ?? null));
  const d = await make('探针-半径-关闭', { audioGuide: { enabled: false, radiusM: 25 } });
  A('M4 显式关闭仍只下发 enabled:false', d.pub === 200 && d.man?.data?.audioGuide?.enabled === false && !d.man?.data?.audioGuide?.radiusM, JSON.stringify(d.man?.data?.audioGuide ?? null));
} catch (e) {
  fail++; console.log('FAIL 异常', String(e).slice(0, 200));
} finally {
  for (const s of scenes) { try { await api(`/scenes/${s}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
