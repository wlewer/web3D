/** 展签渲染取证：用真实 drawSignPanel 画「有字段=实时读数」与「无字段=静态正文」两种形态 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--window-size=1200,800'] });
const ctx = await b.newContext({ viewport: { width: 1100, height: 760 } });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(900);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1400); }

const res = await p.evaluate(async () => {
  const m = await import('/src/showroom/panelSurfaceRenderer.ts');
  const host = document.createElement('div');
  host.id = 'sign-harness';
  host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#0b1120;padding:16px;display:flex;gap:16px';
  document.body.appendChild(host);
  const mk = (label, view) => {
    const canvas = document.createElement('canvas');
    canvas.width = 480; canvas.height = 300;
    canvas.style.cssText = 'width:480px;height:300px;border-radius:10px;background:#0b1120';
    const c = canvas.getContext('2d');
    m.drawSignPanel(c, { designW: 480, designH: 300, spec: { title: '轴承温度', text: '设备运行正常，巡检周期 2 小时。' } }, view);
    const cap = document.createElement('div');
    cap.textContent = label;
    cap.style.cssText = 'color:#9fb6d4;font:12px system-ui;margin-top:6px';
    const box = document.createElement('div');
    box.appendChild(canvas); box.appendChild(cap);
    host.appendChild(box);
    return canvas;
  };
  mk('有绑定字段 → 实时读数', { values: [
    { label: '温度', value: '62.4 ℃' },
    { label: '振动', value: '1.7 mm/s' },
    { label: '状态', value: '报警' },
  ] });
  mk('无字段 → 静态正文', null);
  return { ok: !!document.querySelector('#sign-harness canvas') };
});
console.log('harness:', JSON.stringify(res), 'errs:', errs.slice(0, 2).join(' | ') || 'none');
await p.waitForTimeout(400);
const el = await p.$('#sign-harness');
await el.screenshot({ path: 'tests/out/spatial/92-sign-render.png' });
await b.close();
