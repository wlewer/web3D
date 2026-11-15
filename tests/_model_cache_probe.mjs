/**
 * 底模加载缓存实测（2026-11-13 用户问：每次是不是都从头下载？有没有缓存？）
 *
 * 做法：同一个**持久化浏览器 profile** 连续打开同一场景两次，统计
 *   - 模型相关请求数 / 命中 304 的个数 / 实际传输字节
 *   - 从 goto 到 stats.loaded 的耗时
 * 第一次 = 冷缓存（等价于探针每次新开 context），第二次 = 热缓存。
 * 只读临时场景，用完软删。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || '3d8ed8d2-4c45-420d-8637-267ea6b20551';
const PROFILE = path.resolve('tests/.cache/pw-profile');

let token = '', scene = null;
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

fs.mkdirSync(path.dirname(PROFILE), { recursive: true });

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false, channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'],
  viewport: { width: 1400, height: 820 },
});
const p = ctx.pages()[0] ?? await ctx.newPage();

async function measure(tag) {
  let modelReq = 0, notModified = 0, bytes = 0;
  const onResp = async (resp) => {
    const u = resp.url();
    if (!u.includes('/static-models')) return;
    modelReq++;
    if (resp.status() === 304) notModified++;
    else {
      try { const h = await resp.headerValue('content-length'); bytes += h ? Number(h) : 0; } catch { /* ignore */ }
    }
  };
  p.on('response', onResp);

  const t0 = Date.now();
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  let loadedMs = -1;
  for (let i = 0; i < 90; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100 && st?.pointCount > 0); });
    if (ok) { loadedMs = Date.now() - t0; break; }
    await p.waitForTimeout(500);
  }
  await p.waitForTimeout(1500);
  p.off('response', onResp);
  console.log(`  ${tag}: 请求=${modelReq} 304=${notModified} 传输=${(bytes / 1024 / 1024).toFixed(1)}MB 就绪=${loadedMs < 0 ? '超时' : (loadedMs / 1000).toFixed(1) + 's'}`);
  return { modelReq, notModified, bytes, loadedMs };
}

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-模型缓存' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-模型缓存', status: 'draft', panels: [], instances: [], data: { cards: [] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.6, 6], target: [0, 1, 0], fov: 60 }, description: '',
      },
    }),
  });

  const cold = await measure('冷启动');
  const warm = await measure('热缓存');
  const saved = cold.bytes > 0 ? 100 - (warm.bytes / cold.bytes) * 100 : 0;
  console.log(`\n结论：再进同一场景少下载 ${saved.toFixed(0)}%（${(cold.bytes / 1048576).toFixed(1)}MB → ${(warm.bytes / 1048576).toFixed(1)}MB），304 命中 ${warm.notModified}/${warm.modelReq}`);
  console.log(`耗时：${(cold.loadedMs / 1000).toFixed(1)}s → ${(warm.loadedMs / 1000).toFixed(1)}s`);
} catch (e) {
  console.log('异常', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  await ctx.close();
}
