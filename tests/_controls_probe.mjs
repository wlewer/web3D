/**
 * 编辑器操控实测探针（2026-10-28，对齐 SuperSplat 官方 controllers.ts）
 *
 * 为什么必须实测：上一轮只做到「代码按官方常数改对了」= 机制生效，不等于体验达标。
 * three 的 OrbitControls 与官方 PlayCanvas 相机的量纲换算依赖 clientHeight 与阻尼收敛，
 * 只有拖真实像素、读真实相机才能判对错。
 *
 * 官方基准（playcanvas/supersplat main@src/controllers.ts，已拉本地 tests/out/ss-official/）：
 *   orbit  orbitSensitivity 0.3°/px；zoom 每格距离 ×(1−0.4×0.002×120)=0.904
 *   fly    look 同 0.3°/px；WASD 沿「压平(y=0)再归一化」的相机轴；Q/E 世界 Y；
 *          Shift ×10 / Alt ×0.1；滚轮 zAxis×deltaY×flySpeed×0.01（= 沿前向等量推进）
 *
 * 用法：node tests/_controls_probe.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-controls';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.addInitScript(() => {
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl2' || type === 'webgl') {
      return orig.call(this, type, Object.assign({}, attrs, { preserveDrawingBuffer: true }));
    }
    return orig.call(this, type, attrs);
  };
});

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(6000);   // 机位动画落位 + 阻尼收敛

const cam = () => page.evaluate(() => {
  const c = window.__editorCam;
  const o = window.__editorControls;
  const f = c.position.clone().set(0, 0, -1).applyQuaternion(c.quaternion);
  const fc = window.__editorFlyControls;
  return {
    pos: [c.position.x, c.position.y, c.position.z],
    target: o ? [o.target.x, o.target.y, o.target.z] : null,
    fwd: [f.x, f.y, f.z],
    dist: o ? c.position.distanceTo(o.target) : null,
    rotateSpeed: o?.rotateSpeed ?? null,
    zoomSpeed: o?.zoomSpeed ?? null,
    clientH: o?.domElement?.clientHeight ?? null,
    // 引擎侧真源：区分「编辑器 flyStep 在写」与「引擎控制器也在写」两类病因
    mode: window.__editorMode ? window.__editorMode() : null,
    ocEnabled: o ? o.enabled : null,
    fcEnabled: fc ? fc.enabled : null,
  };
});
const R = (v) => (180 / Math.PI) * Math.atan2(v[0], v[2]);   // 方位角（x/z 平面，度）
const E = (v) => (180 / Math.PI) * Math.asin(Math.max(-1, Math.min(1, v[1])));
const azimOf = (s) => R([s.pos[0] - s.target[0], s.pos[1] - s.target[1], s.pos[2] - s.target[2]]);
const dist2 = (a, b) => Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]);
const mod = (d) => ((d % 360) + 360) % 360;
const signed = (d) => (mod(d) > 180 ? mod(d) - 360 : mod(d));

const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;

const drag = async (dx, dy, ms = 260) => {
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  const steps = 12;
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(cx + (dx * i) / steps, cy + (dy * i) / steps);
    await page.waitForTimeout(ms / steps);
  }
  await page.mouse.up({ button: 'left' });
};

const wheel = async (dy) => {
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, dy);
};

// ★ headless 帧泵：实测发现探针环境会整段停发 BeginFrame（Q/E 窗口里 App 的 flyStep 与
//   探针自己的独立 rAF 链同时收到 0 次回调 ⇒ 是「浏览器没发帧」，不是代码没跑）。
//   按住键期间每 ~80ms 挪 1px 鼠标（不按下 ⇒ 不触发任何控制器）强制合成一帧，顺带取 mid-hold 快照。
let pumpFlip = 0;
const keyHold = async (key, modifiers, ms, onSample) => {
  if (modifiers) for (const m of modifiers) await page.keyboard.down(m);
  await page.keyboard.down(key);
  const until = Date.now() + ms;
  while (Date.now() < until) {
    pumpFlip ^= 1;
    await page.mouse.move(cx + pumpFlip, cy);
    if (onSample) await onSample();
    await page.waitForTimeout(Math.max(1, Math.min(80, until - Date.now())));
  }
  await page.keyboard.up(key);
  if (modifiers) for (const m of modifiers.reverse()) await page.keyboard.up(m);
};

const report = {};
const init = await cam();
report.initial = init;
console.log('INITIAL=', JSON.stringify(init));

// ── 静置漂移：先排除「有时间驱动的相机写入者」（autoRotate / 路径动画 / 第二控制器）──
{
  const a = await cam();
  await page.waitForTimeout(2500);
  const b = await cam();
  report.idleDrift = {
    azimDeg: +signed(azimOf(b) - azimOf(a)).toFixed(3),
    distRatio: +(b.dist / a.dist).toFixed(5),
    degPerSec: +(signed(azimOf(b) - azimOf(a)) / 2.5).toFixed(3),
  };
  console.log('IDLE-DRIFT', JSON.stringify(report.idleDrift));
}

// ── 环绕（默认模式）────────────────────────────────────────────────────────────
// 单跳拖拽（一次 pointermove 走完 100px）：把「每事件放大」与「时间漂移」分开
{
  const a = await cam();
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(cx + 100, cy);
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(1500);
  const b = await cam();
  report.orbitJump = {
    expectDeg: +(360 * 100 * a.rotateSpeed / a.clientH).toFixed(2),
    actualDeg: +signed(azimOf(b) - azimOf(a)).toFixed(2),
  };
  console.log('ORBIT-JUMP', JSON.stringify(report.orbitJump));
}

const dragPx = 100;
const s0 = await cam();
await drag(dragPx, 0, 300);
const t1 = await cam();
await page.waitForTimeout(1200);       // 阻尼尾巴
const t2 = await cam();
const expectDeg = 360 * dragPx * s0.rotateSpeed / s0.clientH;
report.orbit = {
  expectDeg: +expectDeg.toFixed(2),
  officialDeg: +(dragPx * 0.3).toFixed(2),
  midDragDeg: +signed(azimOf(t1) - azimOf(s0)).toFixed(2),
  settledDeg: +signed(azimOf(t2) - azimOf(s0)).toFixed(2),
  targetMoved: +(Math.hypot(...t2.target.map((v, i) => v - s0.target[i]))).toFixed(4),
  distRatio: +(t2.dist / s0.dist).toFixed(5),
};
console.log('ORBIT ', JSON.stringify(report.orbit));

await wheel(-120);
await page.waitForTimeout(1200);
const t3 = await cam();
report.orbitZoom = {
  expectRatio: +Math.pow(0.95, t3.zoomSpeed * 1.2).toFixed(4),
  officialRatio: 0.904,
  actualRatio: +(t3.dist / t2.dist).toFixed(4),
};
console.log('ZOOM  ', JSON.stringify(report.orbitZoom));

// ── 飞行 ────────────────────────────────────────────────────────────────────
await page.getByRole('button', { name: /^飞行$/ }).click({ timeout: 10000 });
await page.waitForTimeout(800);
const f0 = await cam();
report.flyEnter = { pos: f0.pos.map((v) => +v.toFixed(2)) };

await drag(dragPx, 0, 300);
await page.waitForTimeout(500);
const f1 = await cam();
report.flyLook = {
  officialDeg: +(dragPx * 0.3).toFixed(2),
  yawDeg: +signed(R(f1.fwd) - R(f0.fwd)).toFixed(2),
  pitchDeg: +(E(f1.fwd) - E(f0.fwd)).toFixed(2),
  posMoved: +dist2(f0, f1).toFixed(4),
};
console.log('FLY-LOOK', JSON.stringify(report.flyLook));

// ── 轨迹采样：紧跟 look 拖拽，正是「上一版把相机弹射到 ±2000 兜底角」的那条复现路径 ──
// 逐帧记录 cam.position.set 的实参：区分「每帧 3 单位 × 正常帧数」与「循环被复制
// N 份 / 每帧步长异常」——只看首末差值这两种病因长得一模一样。
{
  await page.evaluate(() => {
    const p = window.__editorCam.position;
    window.__posLog = [];
    window.__keyCount = 0;
    // flyStep 每帧自检计数（源码里 import.meta.env.DEV 才读）：把「按了键镜头不动」拆成
    // 三种长相 —— ticks=0 ⇒ rAF 链已死；noCam>0 ⇒ 拿不到相机；ticks>0 且 path=0 ⇒ 按键没进 flyMoveVector
    window.__flyDbg = { ticks: 0, noCam: 0, path: 0, keys: '', speed: 0 };
    window.addEventListener('keydown', () => { window.__keyCount += 1; }, true);
    // ★ 对照组：探针自己的 rAF 链（与 App 代码无关）。App 的 flyStep 计数为 0 时，
    //   只有靠它才能分清「浏览器没发帧（headless 探针环境）」与「我们的循环真的死了」。
    window.__rafProbe = { count: 0, last: performance.now(), gaps: [] };
    const tick = () => {
      const now = performance.now();
      if (window.__rafProbe.gaps.length < 50) {
        window.__rafProbe.gaps.push(+(now - window.__rafProbe.last).toFixed(1));
      }
      window.__rafProbe.last = now;
      window.__rafProbe.count += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const orig = p.set.bind(p);
    p.set = (x, y, z) => {
      if (window.__posLog.length < 500) window.__posLog.push([performance.now(), x, y, z]);
      return orig(x, y, z);
    };
  });
  await page.keyboard.down('w');
  await page.waitForTimeout(500);
  await page.keyboard.up('w');
  await page.waitForTimeout(200);
  const log = await page.evaluate(() => window.__posLog);
  const steps = [];
  for (let i = 1; i < log.length; i += 1) {
    steps.push({
      dtMs: +(log[i][0] - log[i - 1][0]).toFixed(1),
      d: +Math.hypot(log[i][1] - log[i - 1][1], log[i][2] - log[i - 1][2], log[i][3] - log[i - 1][3]).toFixed(2),
    });
  }
  report.flyTrace = {
    calls: log.length,
    first: log[0] ? log[0].slice(1).map((v) => +v.toFixed(2)) : null,
    last: log.length ? log[log.length - 1].slice(1).map((v) => +v.toFixed(2)) : null,
    sampleSteps: steps.slice(0, 12),
    maxStep: steps.length ? Math.max(...steps.map((s) => s.d)) : null,
    meanFps: steps.length ? +(1000 / (steps.reduce((a, s) => a + s.dtMs, 0) / steps.length)).toFixed(1) : null,
  };
  console.log('FLY-TRACE', JSON.stringify(report.flyTrace));
}


const holdMs = 400;
// ★ 静置 rAF 采样：飞行中不按任何键（相机不动 ⇒ 画布无新内容）。
//   若探针自己的 rAF 链也掉帧，后续「按键镜头不动」就是 headless 环境而非代码 bug。
await page.evaluate(() => {
  const rp = window.__rafProbe;
  rp.count = 0;
  rp.gaps = [];
  rp.last = performance.now();
});
await page.waitForTimeout(700);
report.idleRaf = await page.evaluate(() => {
  const rp = window.__rafProbe;
  return { count: rp.count, maxGap: Math.max(...rp.gaps, 0), visibility: document.visibilityState };
});
console.log('IDLE-RAF', JSON.stringify(report.idleRaf));

// 逐帧轨迹摘要：区分「根本没动」与「动了又被别的写入者拽回原位」——净位移 0 的两种病因
const traceOf = () => page.evaluate(() => {
  const log = window.__posLog;
  let path = 0;
  for (let i = 1; i < log.length; i += 1) {
    path += Math.hypot(log[i][1] - log[i - 1][1], log[i][2] - log[i - 1][2], log[i][3] - log[i - 1][3]);
  }
  const out = {
    sets: log.length,
    path: +path.toFixed(3),
    first: log[0] ? log[0].slice(1).map((v) => +v.toFixed(2)) : null,
    last: log.length ? log[log.length - 1].slice(1).map((v) => +v.toFixed(2)) : null,
  };
  window.__posLog = [];
  return out;
});
// backKey：测完按反向键回位，避免上一项把相机带离后污染下一项
// keys：本帧窗口真收到的 keydown 数 —— 用来区分「App 没接住键」与「浏览器把键吃了」
//       （Windows Chrome 按住 Alt 会把焦点交给菜单条，其后的键不再进页面，属探针环境而非代码 bug）
const MIN_TICKS = 20; // 660ms 窗口 @60fps ≈ 40 帧；低于 20 判「本窗测量作废」（浏览器停发帧）
const measureFlyDist = async (key, mods, backKey) => {
  await page.evaluate(() => {
    window.__keyCount = 0;
    window.__posLog = [];
    window.__flyDbg = { ticks: 0, noCam: 0, path: 0, keys: '', speed: 0 };
    const rp = window.__rafProbe;
    rp.count = 0;
    rp.gaps = [];
    rp.last = performance.now();
  });
  const a = await cam();
  let midKeys = '';
  let midTicksMax = 0;
  await keyHold(key, mods, holdMs, async () => {
    const s = await page.evaluate(() => ({ t: window.__flyDbg.ticks, k: window.__flyDbg.keys }));
    if (s.t > midTicksMax) midTicksMax = s.t;
    if (s.k && s.k !== midKeys) midKeys = s.k;
  });
  const keys = await page.evaluate(() => window.__keyCount);
  await page.waitForTimeout(260);
  const trace = await traceOf();
  const { dbg, raf } = await page.evaluate(() => {
    const rp = window.__rafProbe;
    return { dbg: window.__flyDbg, raf: { count: rp.count, maxGap: Math.max(...rp.gaps, 0), gaps: rp.gaps.slice(0, 12) } };
  });
  const b = await cam();
  if (backKey) {
    await keyHold(backKey, mods, holdMs);
    await page.waitForTimeout(260);
  }
  // 松开 Alt 后把焦点还给画布，否则后续按键全被菜单条吃掉，测出来一律是 0
  if (mods?.includes('Alt')) await page.locator('canvas').first().click({ position: { x: 5, y: 5 } });
  return {
    d: +dist2(a, b).toFixed(3),
    dy: +(b.pos[1] - a.pos[1]).toFixed(3),
    keys,
    trace,
    dbg,
    raf,
    midKeys,
    midTicksMax,
    a,
    b,
  };
};
// 作废重测：浏览器整段不发帧时读数一律是 0，重试（帧泵 + 新窗口）能把环境噪声与代码 bug 分开
const flyDist = async (key, mods, backKey) => {
  let res = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    res = await measureFlyDist(key, mods, backKey);
    res.attempts = attempt;
    if (res.dbg.ticks >= MIN_TICKS && res.raf.count >= MIN_TICKS) break;
  }
  return res;
};
const w = await flyDist('w', null, 's');
const fwdFlat = [w.a.fwd[0], 0, w.a.fwd[2]].map((v) => v);
const flen = Math.hypot(fwdFlat[0], fwdFlat[2]);
const moved = [w.b.pos[0] - w.a.pos[0], w.b.pos[1] - w.a.pos[1], w.b.pos[2] - w.a.pos[2]];
const along = (moved[0] * fwdFlat[0] + moved[2] * fwdFlat[2]) / (flen || 1);
report.flyW = {
  dist: w.d,
  lateralDrift: +Math.sqrt(Math.max(0, w.d * w.d - along * along)).toFixed(3),
  forwardSign: Math.sign(along),
  dy: w.dy,
  keysSeen: w.keys,
  traceW: w.trace,
  dbgW: w.dbg,
  rafW: w.raf,
  midKeysW: w.midKeys,
  attemptsW: w.attempts,
};
const ws = await flyDist('w', ['Shift'], 's');
const q = await flyDist('q', null, 'e');
const e = await flyDist('e', null, 'q');
report.flyQE = { qDy: q.dy, qHorizDrift: +Math.hypot(q.b.pos[0] - q.a.pos[0], q.b.pos[2] - q.a.pos[2]).toFixed(3), eDy: e.dy, eHorizDrift: +Math.hypot(e.b.pos[0] - e.a.pos[0], e.b.pos[2] - e.a.pos[2]).toFixed(3), expectDy: +((e.dbg.speed || w.dbg.speed || 4) * (holdMs / 1000)).toFixed(2), keysQ: q.keys, keysE: e.keys, traceQ: q.trace, traceE: e.trace, dbgQ: q.dbg, dbgE: e.dbg, rafQ: q.raf, rafE: e.raf, midKeysQ: q.midKeys, midKeysE: e.midKeys, attemptsQ: q.attempts, attemptsE: e.attempts, qPos: [q.a.pos, q.b.pos], ePos: [e.a.pos, e.b.pos] };
const g0 = await cam();
await wheel(-120);
await page.waitForTimeout(700);
const g1 = await cam();
report.flyWheel = {
  moved: +dist2(g0, g1).toFixed(3),
  forwardSign: Math.sign((g1.pos[0] - g0.pos[0]) * g0.fwd[0] + (g1.pos[2] - g0.pos[2]) * g0.fwd[2]),
  yawDriftDeg: +signed(R(g1.fwd) - R(g0.fwd)).toFixed(3),
  expectOfficial: +(4 * 120 * 0.01).toFixed(2),
};
// Alt 减速档放最后：Windows Chrome 按住 Alt 会把键盘焦点交给菜单条，会污染后面所有按键项
const wa = await flyDist('w', ['Alt']);
report.flyMods = {
  base: report.flyW.dist,
  shift: ws.d, shiftRatio: +(ws.d / (report.flyW.dist || 1)).toFixed(2),
  alt: wa.d, altRatio: +(wa.d / (report.flyW.dist || 1)).toFixed(3),
  keysShift: ws.keys, keysAlt: wa.keys,
  traceShift: ws.trace, traceAlt: wa.trace,
  dbgShift: ws.dbg, dbgAlt: wa.dbg,
  rafShift: ws.raf, rafAlt: wa.raf,
  midKeysShift: ws.midKeys, midKeysAlt: wa.midKeys,
  attempts: { shift: ws.attempts, alt: wa.attempts, q: q.attempts, e: e.attempts },
};
console.log('FLY-W   ', JSON.stringify(report.flyW));
console.log('FLY-MOD ', JSON.stringify(report.flyMods));
console.log('FLY-QE  ', JSON.stringify(report.flyQE));
console.log('FLY-WHL ', JSON.stringify(report.flyWheel));

await page.getByRole('button', { name: /^环绕$/ }).click({ timeout: 10000 }).catch(() => {});
await page.waitForTimeout(600);
const back = await cam();
await keyHold('w', null, 400);
await page.waitForTimeout(400);
const afterEsc = await cam();
report.exitFly = { flyMovedAfterExit: +dist2(afterEsc, back).toFixed(3) };
console.log('EXIT-FLY', JSON.stringify(report.exitFly));

await page.locator('canvas').first().screenshot({ path: `${OUT}/final.png`, timeout: 20000 }).catch(() => {});
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await browser.close();
console.log('WROTE', `${OUT}/report.json`);
