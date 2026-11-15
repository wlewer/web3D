/**
 * 3DGS 底模「表面拾取」诊断（2026-11-13）
 *   目的：查清为什么 splat 房间里 pickSurfaceOnly 全 null（圆点无法贴墙）。
 *   打开 ?scdiag=1 采集 [wb:splat-idx] / [wb:splat-ray] 日志 + splatInfo。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
let token = '', scene = null;

const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 820 } });
const p = await ctx.newPage();
const logs = [];
p.on('console', (m) => { const t = m.text(); if (t.includes('[wb:') || t.includes('[SceneCanvas]')) logs.push(t); });

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-点云拾取' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-点云拾取', status: 'draft', panels: [], instances: [],
      data: { cards: [{ id: 'crd-p', kind: 'text', title: 'p', text: 'p', instanceId: null, anchor: [0, 1.5, -1.5], sizePx: { w: 200, h: 90 }, offsetPx: [120, -60], priority: 50, placement: 'world', occlusion: 'none', binding: { datasourceId: '', fields: [], refreshMs: 0 } }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}&scdiag=1`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(3000);

  const info = await p.evaluate(() => {
    const v = window.__spViewer?.current;
    const host = v?.getSplatHost?.();
    const kids = [];
    host?.traverse?.((o) => {
      const n = o?.packedSplats?.getNumSplats?.() ?? -1;
      const pos = o?.geometry?.getAttribute?.('position')?.count ?? -1;
      if (n > 0 || pos > 0 || /splat|splatmesh/i.test(o?.type || '')) kids.push({ type: o.type, name: String(o.name || '').slice(0, 30), n, pos });
    });
    const m = v?.getModel?.();
    return {
      model: m ? { type: m.type, name: String(m.name || '').slice(0, 30), children: m.children?.length ?? 0 } : null,
      splatHost: host ? { type: host.type, kids: kids.slice(0, 12) } : null,
      stats: v?.getStats?.() ?? null,
      splatInfo: window.__scGizmo?.splatInfo?.() ?? null,
    };
  });
  console.log('info', JSON.stringify(info, null, 1).slice(0, 2200));

  const scan = await p.evaluate(() => {
    const el = document.querySelector('.sc-stage__viewport');
    const r = el.getBoundingClientRect();
    let only = 0, fb = 0, n = 0;
    const samples = [];
    for (let gy = 0.15; gy <= 0.9; gy += 0.08) {
      for (let gx = 0.15; gx <= 0.85; gx += 0.08) {
        const x = r.left + r.width * gx, y = r.top + r.height * gy;
        n++;
        const a = window.__scGizmo?.pickSurfaceOnly?.(x, y) ?? null;
        if (a) { only++; if (samples.length < 4) samples.push(a.map((v) => +v.toFixed(2))); }
      }
    }
    return { n, only, samples };
  });
  console.log('PickSurfaceOnly', JSON.stringify(scan));
  console.log('logs', logs.filter((l) => l.includes('splat-idx') || l.includes('splat-ray')).slice(-14).join('\n'));
} catch (e) {
  console.log('异常', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  await b.close();
}
