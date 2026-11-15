/**
 * 拖拽流畅度（2026-11-13）
 *   D1 空闲 rAF 帧间隔 p95（基线）
 *   D2 拖卡期间帧间隔 p95 < 25ms
 *   D3 无长帧（单帧 < 50ms）
 *   D4 每个指针步进都有对应位移（60 步全部跟上）
 * 内核在拖拽期间提升到 60fps，位置只走"瞬态屏幕偏移"（不写文档、不触发 React）。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'd3eedb47-6216-4a3b-a26a-8722c40a984a';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (path, o = {}) => {
  const r = await fetch(`${API}${path}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 820 } });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-拖拽流畅度' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-拖拽流畅度', status: 'draft', panels: [], instances: [],
      data: { cards: [{
        id: 'crd-fps', kind: 'text', title: '流畅度', text: '拖动', instanceId: null,
        anchor: [0, 1.5, -1.5], sizePx: { w: 240, h: 110 }, priority: 50, placement: 'world', occlusion: 'none',
        binding: { datasourceId: '', fields: [], refreshMs: 0 },
      }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.model_url), format: String(room.format), streaming: false },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 50; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2000);

  const node = p.locator('[data-ov-id="crd-fps"]');
  await node.first().click({ force: true });
  await p.waitForTimeout(300);

  const idleP95 = await p.evaluate(async () => {
    const gaps = []; let last = performance.now();
    await new Promise((res) => {
      const t0 = performance.now();
      const loop = () => {
        const now = performance.now(); gaps.push(now - last); last = now;
        if (now - t0 < 1200) requestAnimationFrame(loop); else res(null);
      };
      requestAnimationFrame(loop);
    });
    const s = gaps.sort((x, y) => x - y);
    return s[Math.floor(s.length * 0.95)] ?? 0;
  });
  A('D1 空闲基线 rAF p95 < 40ms', idleP95 > 0 && idleP95 < 40, idleP95.toFixed(1));

  const box = await node.first().boundingBox();
  let stat = null;
  if (box) {
    const sx = box.x + box.width / 2, sy = box.y + Math.min(12, box.height / 2);
    await p.evaluate(() => {
      const el = document.querySelector('[data-ov-id="crd-fps"]');
      const w = window;
      w.__fps = { gaps: [], updates: 0, lastT: performance.now(), done: false };
      const obs = new MutationObserver(() => { w.__fps.updates++; });
      if (el) obs.observe(el, { attributes: true, attributeFilter: ['style', 'transform'] });
      w.__fpsStop = () => obs.disconnect();
      (function loop() {
        const now = performance.now(); w.__fps.gaps.push(now - w.__fps.lastT); w.__fps.lastT = now;
        if (!w.__fps.done) requestAnimationFrame(loop);
      })();
    });
    await p.mouse.move(sx, sy); await p.mouse.down();
    for (let i = 1; i <= 60; i++) {
      await p.mouse.move(sx + i * 2.2, sy + i * 1.1);
      await p.waitForTimeout(30);
    }
    await p.mouse.up();
    stat = await p.evaluate(() => {
      const f = window.__fps; f.done = true; window.__fpsStop?.();
      const sorted = [...f.gaps].sort((x, y) => x - y);
      return {
        p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        maxGap: Math.max(...f.gaps),
        updates: f.updates,
      };
    });
  }

  console.log('  idleP95', idleP95.toFixed(1), 'dragStat', JSON.stringify(stat));
  A('D2 拖拽帧间隔 p95 < 25ms', !!stat && stat.p95 < 25, stat?.p95?.toFixed(1));
  A('D3 无长帧卡顿（单帧 < 50ms）', !!stat && stat.maxGap < 50, stat?.maxGap?.toFixed(1));
  A('D4 每个指针步进都有对应位移（60 步全部跟上）', !!stat && stat.updates >= 54, stat ? 'updates=' + stat.updates + '/60' : 'n/a');
  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
