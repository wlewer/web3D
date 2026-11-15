/**
 * 3D ⇄ 2D 验收：真实正交投影 + 不重建场景 + 旧编排器回归
 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(900);
const q = p.locator('text=快速登录').first();
if (await q.count()) { await q.click(); await p.waitForTimeout(1500); }

await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 10; i++) { await p.waitForTimeout(2000); const s = await p.evaluate(() => window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }

const camInfo = () => p.evaluate(() => {
  const v = window.__spViewer?.current;
  const c = v?.getCamera?.();
  const st = v?.getStats?.();
  return {
    ortho: !!(c && c.isOrthographicCamera),
    persp: !!(c && c.isPerspectiveCamera),
    fov: c?.fov ?? null,
    zoom: c?.zoom ?? null,
    left: c?.left ?? null,
    right: c?.right ?? null,
    proj: v?.getProjection?.(),
    fps: st?.fps ?? null,
  };
});

const before = await camInfo();
ok('默认是透视相机', before.persp === true && before.proj === 'persp', JSON.stringify(before));

await p.locator('.sp-switch button', { hasText: '2D' }).click();
await p.waitForTimeout(1200);
const d2 = await camInfo();
ok('切 2D：相机变为正交（isOrthographicCamera）', d2.ortho === true && d2.proj === 'ortho', JSON.stringify(d2));
ok('正交视口有有效宽度（left<0<right）', d2.left < 0 && d2.right > 0, `${d2.left} / ${d2.right}`);
await p.screenshot({ path: 'tests/out/spatial/60-2d-ortho.png' });

// 2D 下滚轮应改变 zoom（正交缩放的正确语义），且不报错
await p.mouse.move(750, 470);
const z0 = (await camInfo()).zoom;
await p.mouse.move(760, 450);
await p.mouse.wheel(0, -400);
await p.waitForTimeout(600);
const z1 = (await camInfo()).zoom;
ok('2D 滚轮缩放（zoom 变化）', typeof z0 === 'number' && typeof z1 === 'number' && Math.abs(z1 - z0) > 1e-4, `${z0} → ${z1}`);

// 2D 下不应允许旋转（enableRotate=false 由内核保证）；此处验证拖拽不报错
await p.mouse.move(700, 430); await p.mouse.down(); await p.mouse.move(820, 470, { steps: 6 }); await p.mouse.up();
await p.waitForTimeout(400);
ok('2D 下拖拽无异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');

await p.locator('.sp-switch button', { hasText: '3D' }).click();
await p.waitForTimeout(900);
const d3 = await camInfo();
ok('切回 3D：恢复透视相机', d3.persp === true && d3.proj === 'persp', JSON.stringify({ persp: d3.persp, proj: d3.proj }));

/* 旧编排器回归：不调用 setProjection，行为应零变化 */
await p.goto('http://localhost:5173/admin/scene-composer', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(9000);
const oldOk = await p.evaluate(() => {
  const c = document.querySelector('canvas');
  return { canvas: !!c, w: c?.width ?? 0, hasSpRoot: !!document.querySelector('.sp-root') };
});
ok('旧编排器仍正常渲染且不混入新壳', oldOk.canvas && oldOk.w > 300 && !oldOk.hasSpRoot, JSON.stringify(oldOk));

console.log('ERRORS:', errs.slice(0, 3).join(' | ') || 'none');
await b.close();
