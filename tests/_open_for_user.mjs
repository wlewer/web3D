/**
 * 给用户打开一个"可调整方向"的编辑器窗口（保持不关闭）
 * - 场景：好八连展馆三层；机位取模型库自带；**不设环绕边界**（先让用户把模型方向调好）
 * - 输出场景 ID 与 URL
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1';
const MODEL = 'a92e7572-c7a3-43d1-a00b-d667a25a2de5';
const NAME = '好八连-方向与环绕调试';

const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 880 } });
const page = await ctx.newPage();
await page.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1000);
const q = page.locator('text=快速登录').first();
if (await q.count()) { await q.click(); await page.waitForTimeout(1600); }
const token = await page.evaluate(() => localStorage.getItem('access_token') || '');
const api = async (path, opts = {}) => {
  const r = await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};

const detail = (await api(`/models/${MODEL}`))?.data ?? await api(`/models/${MODEL}`);
const cam = JSON.parse(detail.camera_params || '{}');
const pos = cam.position || [0, 2, 0];
const dist = cam.distance || 4;
const pitch = (cam.angles?.[0] || 0) * Math.PI / 180;
const yaw = (cam.angles?.[1] || 0) * Math.PI / 180;
const fwd = [-Math.sin(yaw), Math.cos(yaw) * Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
const target = [pos[0] + fwd[0] * dist, pos[1] + fwd[1] * dist, pos[2] + fwd[2] * dist];
const abs = (u) => (String(u || '').startsWith('http') ? String(u) : `http://localhost:8000${u}`);

// 复用同名场景（避免每次新建一堆）
const list = (await api('/scenes?page=1&page_size=200'))?.data?.items ?? (await api('/scenes?page=1&page_size=200'))?.data ?? [];
const hit = Array.isArray(list) ? list.find((s) => s.name === NAME) : null;
let id = hit?.id ?? null;
const body = {
  name: NAME, status: 'draft', panels: [], instances: [], cruise: null, coverUrl: null, panelCullM: null,
  data: {},
  room: {
    model: {
      modelId: detail.id, name: detail.name,
      url: abs(detail.model_url || detail.stream_url), format: String(detail.format || 'sog'), streaming: false,
      thumbnail: detail.thumbnail_url ? abs(detail.thumbnail_url) : undefined,
      category: detail.category, fileSize: detail.file_size, cameraParams: detail.camera_params,
    },
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
    defaultCamera: { id: 'model-default', label: '模型自带机位', position: pos, target, zoom: 1, fov: cam.fov ?? 75 },
    description: '',
  },
};
if (id) await api(`/scenes/${id}`, { method: 'PUT', body: JSON.stringify(body) });
else {
  const created = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: NAME }) });
  id = (created?.data || created).id;
  await api(`/scenes/${id}`, { method: 'PUT', body: JSON.stringify(body) });
}

const url = `http://localhost:5173/spatial-editor?scene=${id}`;
console.log(`SCENE=${id}`);
console.log(`URL=${url}`);
await page.goto(url, { waitUntil: 'domcontentloaded' });
// 等底模出来（最多 90s），然后保持窗口开启，供用户手动调方向
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(1500);
  const ok = await page.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
  if (ok) break;
}
console.log('READY（窗口保持打开，供调整方向）');
await new Promise(() => { /* 保持进程 */ });
