/** gizmo 拖拽真实帧率（Δrenderer.info.render.frame / Δt），含撤销还原 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(900);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1500); }
await p.goto('http://localhost:5173/admin/spatial-composer', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 8; i++) { await p.waitForTimeout(2000); const s = await p.evaluate(() => window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }
await p.locator('.sp-pane-tree .sp-row', { hasText: '彩虹蝴蝶' }).first().click();
await p.waitForTimeout(800);
await p.keyboard.press('f');
await p.waitForTimeout(2000);
console.log('frame 计数可用:', await p.evaluate(() => window.__spViewer?.current?.getStats?.()?.frame ?? null));

const frame = () => p.evaluate(() => window.__spViewer?.current?.getStats?.()?.frame ?? -1);
const readPos = () => p.evaluate(() => Array.from(document.querySelectorAll('.sp-coord__row input')).slice(0,3).map(i=>Number(i.value)));
const screenOf = () => p.evaluate(() => {
  const cam = window.__spViewer?.current?.getCamera?.();
  const r = document.querySelector('.sp-viewport').getBoundingClientRect();
  const [x,y,z] = Array.from(document.querySelectorAll('.sp-coord__row input')).slice(0,3).map(i=>Number(i.value));
  const m = cam.matrixWorldInverse.elements, pm = cam.projectionMatrix.elements;
  const vx=m[0]*x+m[4]*y+m[8]*z+m[12], vy=m[1]*x+m[5]*y+m[9]*z+m[13], vz=m[2]*x+m[6]*y+m[10]*z+m[14], vw=m[3]*x+m[7]*y+m[11]*z+m[15];
  const cx=pm[0]*vx+pm[4]*vy+pm[8]*vz+pm[12]*vw, cy=pm[1]*vx+pm[5]*vy+pm[9]*vz+pm[13]*vw, cw=pm[3]*vx+pm[7]*vy+pm[11]*vz+pm[15]*vw;
  return { x: r.left+(cx/cw*0.5+0.5)*r.width, y: r.top+(-cy/cw*0.5+0.5)*r.height };
});

async function measureDuring(fn, ms) {
  const f0 = await frame(); const t0 = Date.now();
  await fn();
  const t1 = Date.now(); const f1 = await frame();
  return { frames: f1 - f0, ms: t1 - t0, fps: +(((f1 - f0) * 1000) / Math.max(1, t1 - t0)).toFixed(1) };
}

// 空闲（按需渲染：应接近 0 帧）
const idle = await measureDuring(async () => { await p.waitForTimeout(1500); }, 1500);
ok('空闲期按需渲染（几乎不出画）', idle.frames <= 3, JSON.stringify(idle));

// 轨道拖拽（连续出画基准）
const orbit = await measureDuring(async () => {
  await p.mouse.move(700, 460); await p.mouse.down();
  for (let i = 0; i < 30; i++) { await p.mouse.move(700 + i * 6, 460 + Math.sin(i / 4) * 10); await p.waitForTimeout(35); }
  await p.mouse.up();
}, 1500);
ok('轨道拖拽帧率', orbit.fps > 0, JSON.stringify(orbit));

// 命中 gizmo 后拖拽
const s0 = await screenOf();
const before = await readPos();
const hitPt = { x: s0.x - 45, y: s0.y };
await p.mouse.move(hitPt.x, hitPt.y); await p.mouse.down();
const gz = await measureDuring(async () => {
  for (let i = 1; i <= 30; i++) { await p.mouse.move(hitPt.x - i * 3, hitPt.y); await p.waitForTimeout(35); }
}, 1500);
await p.mouse.up(); await p.waitForTimeout(400);
const after = await readPos();
const moved = Math.abs(after[0]-before[0]) + Math.abs(after[1]-before[1]) + Math.abs(after[2]-before[2]) > 0.01;
ok('gizmo 拖拽改动坐标', moved, `${before} → ${after}`);
ok('gizmo 拖拽帧率 ≥ 轨道的一半', moved && gz.fps >= orbit.fps * 0.5, `轨道 ${orbit.fps} / gizmo ${gz.fps}`);
await p.keyboard.press('Control+z'); await p.waitForTimeout(700);
const back = await readPos();
ok('撤销还原', Math.abs(back[0]-before[0]) < 0.05 && Math.abs(back[2]-before[2]) < 0.05, `${back}`);
await b.close();
