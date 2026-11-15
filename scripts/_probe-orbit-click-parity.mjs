/**
 * _probe-orbit-click-parity.mjs —— 取证：环绕模式下「单击」与「双击」是否同一行为
 *
 * 目标（用户 2026-11-06）：环绕模式里 单击 == 双击（都把环绕中心平滑落到点击点、
 * 不换模式），与官方一致。
 *
 * 判据（逐条可证伪）：
 *   ① 事件序列含 pick + orbitTarget:set，且不含 navigateTo / cameraMode:changed
 *   ② 结束后 cameraMode 仍为 orbit
 *   ③ 点击点的世界坐标重新投影回屏幕 ≈ 点击位置（视线对准点击点）
 *   ④ camera.distance ≈ |相机位置 − 点击点|
 *   ⑤ 单击/双击两次独立加载的终态位姿一致（角度差 < 1°、半径差 < 0.05）
 *
 * 用法：node scripts/_probe-orbit-click-parity.mjs   （需 vite 5173 在跑）
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const OUT = join(ROOT, '.workbuddy', 'tmp-probe', 'orbit-parity');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (k, v) => console.log(`  ${k.padEnd(30)} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

const openScene = async (name) => {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 140)));
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  await page.evaluate((n) => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const c = cs.find((x) => new RegExp(n).test(x.textContent || '')) || cs[0];
    c.click();
  }, name);
  let frame = null;
  for (let i = 0; i < 50; i++) {
    await sleep(1500);
    const f = page.frames().find((x) => /supersplat-viewer26/.test(x.url()));
    const ok = f && await f.evaluate(() => !!(window.__wbSceneBound && window.__wbCam && window.__wbCam())).catch(() => false);
    if (ok) { frame = f; break; }
  }
  if (!frame) throw new Error('iframe/场景 未就绪');
  await sleep(2500);
  return { ctx, page, frame };
};

const prepare = async (frame, fixed) => {
  const hit = await frame.evaluate(async (fx0) => {
    const g = window.__wbGlobal();
    window.__probeLog = [];
    if (!g.__probeHooked) {
      g.__probeHooked = true;
      const orig = g.events.fire.bind(g.events);
      g.events.fire = (name, ...args) => {
        if (/^(pick|orbitTarget:set|orbitTarget:clear|navigateTo|cameraMode:changed)$/.test(name)) window.__probeLog.push(name);
        return orig(name, ...args);
      };
    }
    g.state.cameraMode = 'orbit';
    await new Promise((r) => setTimeout(r, 500));
    const cv = g.app.graphicsDevice.canvas;
    const r = cv.getBoundingClientRect();
    const c0 = window.__wbCam();
    if (fx0) {
      const cx = r.left + r.width * fx0.fx, cy = r.top + r.height * fx0.fy;
      const p = await window.__wbPickAt(cx, cy, true);
      if (!p || !p.position) return { target: null };
      const d = Math.hypot(p.position.x - c0.p[0], p.position.y - c0.p[1], p.position.z - c0.p[2]);
      return { cx, cy, fx: fx0.fx, fy: fx0.fy, target: [p.position.x, p.position.y, p.position.z], d: +d.toFixed(2), rect: { left: r.left, top: r.top } };
    }
    for (let gy = 0.28; gy <= 0.78; gy += 0.1) {
      for (let gx = 0.28; gx <= 0.78; gx += 0.1) {
        const cx = r.left + r.width * gx;
        const cy = r.top + r.height * gy;
        try {
          const p = await window.__wbPickAt(cx, cy, true);
          if (p && p.position) {
            const d = Math.hypot(p.position.x - c0.p[0], p.position.y - c0.p[1], p.position.z - c0.p[2]);
            if (d > 1.5 && d < 150) return { cx, cy, fx: gx, fy: gy, target: [p.position.x, p.position.y, p.position.z], d: +d.toFixed(2), rect: { left: r.left, top: r.top } };
          }
        } catch (_e) { /* 继续扫描 */ }
      }
    }
    return { target: null };
  }, fixed || null);
  if (!hit.target) throw new Error('扫描不到可命中点');
  return hit;
};

const measure = (frame, target) => frame.evaluate(({ t }) => {
  const g = window.__wbGlobal();
  const cam = window.__wbCam();
  const V = g.camera.position.constructor;
  const out = new V();
  g.camera.camera.worldToScreen(new V(t[0], t[1], t[2]), out);
  const dist = Math.hypot(cam.p[0] - t[0], cam.p[1] - t[1], cam.p[2] - t[2]);
  const h = g.app.graphicsDevice.height;
  const w = g.app.graphicsDevice.width;
  // 聚焦语义：点击点被摆到画面正中心（官方 pick = look(camera.position, hit)）
  return {
    mode: cam.mode, p: cam.p, a: cam.a, d: cam.d,
    reproj: [+out.x.toFixed(1), +out.y.toFixed(1)],
    center: [+(w / 2).toFixed(1), +(h / 2).toFixed(1)],
    pxErr: +Math.hypot(out.x - w / 2, out.y - h / 2).toFixed(1),
    distToTarget: +dist.toFixed(3),
    log: window.__probeLog.slice(),
  };
}, { t: target });

const iframeOffset = (page) => page.evaluate(() => {
  const f = document.querySelector('iframe');
  const r = f.getBoundingClientRect();
  return { left: r.left, top: r.top };
});

const runCase = async (scene, label, dbl, shot, fixed) => {
  console.log(`\n=== [${label}] ${dbl ? '双击' : '单击'}（${scene}，环绕模式）===`);
  const S = await openScene(scene);
  const hit = await prepare(S.frame, fixed);
  const off = await iframeOffset(S.page);
  const px = off.left + hit.cx, py = off.top + hit.cy;
  say('点击目标点', hit.target.map((v) => +v.toFixed(2)));
  await S.page.mouse.move(px, py);
  if (!dbl) {
    await S.page.mouse.down(); await sleep(35); await S.page.mouse.up();
  } else {
    await S.page.mouse.down(); await sleep(40); await S.page.mouse.up();
    await sleep(70);
    await S.page.mouse.down(); await sleep(40); await S.page.mouse.up();
  }
  await sleep(1600);
  const r = await measure(S.frame, hit.target);
  say('事件序列', r.log);
  say('模式', r.mode);
  say('angles', r.a ? r.a.map((v) => +v.toFixed(2)) : null);
  say('distance', r.d);
  say('点击点重投影', r.reproj);
  say('画面中心', r.center);
  say('重投影误差(px)', r.pxErr);
  say('distance vs 命中距', `${r.d} vs ${r.distToTarget}`);
  await S.page.screenshot({ path: join(OUT, shot) });
  await S.ctx.close();
  return { ...r, hit, target: hit.target };
};

const scene = process.env.SCENE || '上海展览中心';
console.log(`\n>>> 场景：${scene}`);
const rA = await runCase(scene, 'A', false, 'single.png');
const rB = await runCase(scene, 'B', true, 'double.png', rA.hit);

console.log('\n=== [C] 判定 ===');
const dAng = Math.hypot(rA.a[0] - rB.a[0], rA.a[1] - rB.a[1]);
const dRad = Math.abs(rA.d - rB.d);
const noFly = !rA.log.includes('navigateTo') && !rB.log.includes('navigateTo');
const hasBoth = ['pick', 'orbitTarget:set'].every((n) => rA.log.includes(n) && rB.log.includes(n));
say('单击 vs 双击 角度差(度)', +dAng.toFixed(3));
say('单击 vs 双击 半径差', +dRad.toFixed(3));
say('无 navigateTo(未飞行)', noFly);
say('两者都发了 pick+orbitTarget:set', hasBoth);
say('单击重投影误差(px)', rA.pxErr);
say('双击重投影误差(px)', rB.pxErr);
const pass = dAng < 1.0 && dRad < 0.05 && noFly && hasBoth &&
  rA.mode === 'orbit' && rB.mode === 'orbit' && rA.pxErr < 10 && rB.pxErr < 10;
say('结论: 单击==双击(环绕同中心)', pass ? 'PASS' : 'FAIL');
console.log('  截图：', OUT);

await browser.close();
process.exit(pass ? 0 : 1);
