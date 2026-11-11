/**
 * 展签全链取证（只读）：GET /dashboard/frames（服务端真实帧）→ toView（展厅同款映射）→ drawSignPanel（展厅同款绘制）
 * 不写库、不发布、不改场景。
 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--window-size=1100,700'] });
const ctx = await b.newContext({ viewport: { width: 1000, height: 620 } });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(800);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1400); }

const res = await p.evaluate(async () => {
  const token = localStorage.getItem('token') || localStorage.getItem('access_token') || '';
  const H = token ? { Authorization: `Bearer ${token}` } : {};
  // ① 服务端真实帧（未指定数据源 → 演示帧，字段映射照样走真实链路）
  const fields = encodeURIComponent(JSON.stringify({ 温度: 'env.temperature', 湿度: 'env.humidity' }));
  const fr = await fetch(`/api/v1/dashboard/frames?fields=${fields}`, { headers: H });
  const frame = await fr.json();

  // ② 展厅同款映射
  const { toView } = await import('/src/showroom/ScenePanelSurfaceLayer.tsx');
  const { drawSignPanel } = await import('/src/showroom/panelSurfaceRenderer.ts');
  const panel = {
    id: 'p1', component: 'sign', title: '3# 泵轴承温度', text: '',
    instanceId: null, worldAnchor: [0, 1.2, 0], size: { w: 0.6, h: 0.36 },
    binding: { datasourceId: '', fields: [
      { label: '温度', path: 'env.temperature', unit: '℃' },
      { label: '湿度', path: 'env.humidity', unit: '%' },
    ], refreshMs: 5000 },
  };
  const view = toView(panel, frame, [], Date.now(), Date.now(), true);

  // ③ 展厅同款绘制
  const host = document.createElement('div');
  host.id = 'pipe-harness';
  host.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0b1120;padding:20px';
  document.body.appendChild(host);
  const canvas = document.createElement('canvas');
  canvas.width = 480; canvas.height = 300;
  canvas.style.cssText = 'width:480px;height:300px;border-radius:10px';
  host.appendChild(canvas);
  drawSignPanel(canvas.getContext('2d'), { designW: 480, designH: 300, spec: { title: panel.title, text: '' } }, view);

  return { frameOk: frame && frame.data ? true : false, data: frame?.data ?? null, fallback: frame?.fallback, values: view.values };
});
console.log(JSON.stringify(res));
const el = await p.$('#pipe-harness');
await el.screenshot({ path: 'tests/out/spatial/96-sign-pipeline.png' });
console.log('ERRORS:', errs.slice(0, 2).join(' | ') || 'none');
await b.close();
