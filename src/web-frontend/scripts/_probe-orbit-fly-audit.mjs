// 环绕/飞行 行为审计（官方基线 vs 我们的 viewer26）
// 用法：node scripts/_probe-orbit-fly-audit.mjs ["卡片关键字"]
//
// 不变量：LMB 拖拽（非平移）后
//   · 真轨道：相机沿以枢轴为球心的球面移动 ⇒ 收敛半径 R ≈ 相机到枢轴距离，
//     且 R = 位移/(2·sin(转头/2)) 自洽；多次拖拽枢轴几乎不动。
//   · 飞行：拖拽只转头 ⇒ 位移≈0、R≈0。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY = process.argv[2] || '';
const BASE = 'http://127.0.0.1:5173';

// 位姿取样：依次尝试 getCameraState(?debug) / window.app / getApplication（官方模块作用域三态）
const POSE = `(() => {
  const pack = (pos, fwd, extra) => Object.assign({ pos, fwd: fwd.map((v) => v) }, extra || {});
  const srcs = [];
  const g = typeof window.getCameraState === 'function' ? window.getCameraState() : null;
  if (g) {
    const [px, py, pz] = g.position, [pitch, yaw] = g.angles;
    const cp = Math.cos(pitch * Math.PI / 180), sp = Math.sin(pitch * Math.PI / 180);
    const cy = Math.cos(yaw * Math.PI / 180), sy = Math.sin(yaw * Math.PI / 180);
    const out = pack([px, py, pz], [-sy * cp, sp, -cy * cp], { dist: g.distance, mode: g.mode, fov: g.fov });
    srcs.push('getCameraState');
    window.__lastPose = out;
    return { out, srcs };
  }
  const app = window.app || (typeof getApplication === 'function' ? getApplication() : null);
  if (app) {
    const cc = app.root.findComponents('camera')[0];
    const e = cc.entity, p = e.getPosition(), f = e.forward;
    const extra = { fov: cc.fov };
    const cm = window.__wbCamMgr && window.__wbCamMgr();
    if (cm && cm.camera) {
      extra.dist = cm.camera.distance;
      const gg = window.__wbGlobal;
      if (gg && gg.state) {
        extra.mode = gg.state.cameraMode;
        extra.gaming = gg.state.gamingControls;
        extra.walkAllowed = gg.state.walkAllowed;
      }
    }
    srcs.push('app');
    return { out: pack([p.x, p.y, p.z], [f.x, f.y, f.z], extra), srcs };
  }
  return { out: null, srcs: ['none'] };
})()`;

const getPose = async (ctx) => {
  const r = await ctx.ev(POSE).catch(() => null);
  const p = r && r.out;
  if (p && ctx.modeFn) p.mode = await ctx.modeFn();
  if (p && typeof p.dist === 'number') p.focus = p.pos.map((v, i) => v + p.fwd[i] * p.dist);
  return p;
};

// 两条视线射线的公垂线中点＝视线的「收敛点」（真轨道时＝枢轴）
const converge = (a, b) => {
  const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const w = b.pos.map((v, i) => v - a.pos[i]);
  const C = dot(a.fwd, a.fwd), D = dot(a.fwd, b.fwd), E = dot(b.fwd, b.fwd);
  const A = dot(a.fwd, w), B = dot(b.fwd, w);
  const den = C * E - D * D;
  if (Math.abs(den) < 1e-9) return null;
  const s = (A * E - B * D) / den, t = (C * B - A * D) / den;
  const pa = a.pos.map((v, i) => v + a.fwd[i] * s);
  const pb = b.pos.map((v, i) => v + b.fwd[i] * t);
  return pa.map((v, i) => (v + pb[i]) / 2);
};
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const turnDeg = (a, b) => {
  const dot = a.fwd.map((v, i) => v * b.fwd[i]).reduce((x, y) => x + y, 0);
  return Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
};

// 拖两下（右上下 / 左下上），每次等阻尼收敛
async function dragProbe(ctx, cx, cy, label) {
  const s0 = await getPose(ctx);
  await ctx.page.mouse.move(cx, cy);
  await ctx.page.mouse.down();
  await ctx.page.mouse.move(cx + 60, cy, { steps: 6 });
  await ctx.page.mouse.move(cx + 60, cy + 45, { steps: 6 });
  await ctx.page.mouse.up();
  await sleep(1500);
  const s1 = await getPose(ctx);
  await ctx.page.mouse.move(cx, cy);
  await ctx.page.mouse.down();
  await ctx.page.mouse.move(cx - 60, cy, { steps: 6 });
  await ctx.page.mouse.move(cx - 60, cy - 45, { steps: 6 });
  await ctx.page.mouse.up();
  await sleep(1500);
  const s2 = await getPose(ctx);
  const P0 = converge(s0, s1), P1 = converge(s1, s2);
  const R0 = P0 ? d3(P0, s0.pos) : NaN, R1 = P1 ? d3(P1, s1.pos) : NaN;
  const t01 = turnDeg(s0, s1), t12 = turnDeg(s1, s2);
  // 轨道几何自洽性：位移应＝2·distance·sin(转头/2)
  const theo0 = 2 * (s0.dist ?? R0) * Math.sin(t01 * Math.PI / 360);
  const drift = P0 && P1 ? d3(P0, P1) : NaN;
  console.log(`  [${label}] mode=${s0.mode} 位移=${d3(s0.pos, s1.pos).toFixed(2)}/${d3(s1.pos, s2.pos).toFixed(2)}`
    + ` 转头=${t01.toFixed(1)}°/${t12.toFixed(1)}°`
    + ` 收敛半径=${R0.toFixed(1)}/${R1.toFixed(1)} 枢轴漂移=${drift.toFixed(1)}`
    + ` distance=${(s0.dist ?? NaN).toFixed(1)}(→${(s2.dist ?? NaN).toFixed(1)})`
    + ` 理论位移(orbit自洽)=${theo0.toFixed(1)}`);
  return { mode: s0.mode, R0, drift, dPos: d3(s0.pos, s1.pos), turn: t01, dist: s0.dist, theo: theo0 };
}

async function wheelProbe(ctx, cx, cy, label) {
  const s0 = await getPose(ctx);
  await ctx.page.mouse.move(cx, cy);
  await ctx.page.mouse.wheel(0, -300);
  await sleep(1500);
  const s1 = await getPose(ctx);
  const moved = d3(s0.pos, s1.pos);
  const along = moved > 1e-6 ? s0.fwd.map((v, i) => v * (s1.pos[i] - s0.pos[i])).reduce((a, b) => a + b, 0) / moved : 0;
  const focusMoved = (s0.focus && s1.focus) ? d3(s0.focus, s1.focus) : NaN;
  console.log(`  [${label}] 滚轮-300：位移=${moved.toFixed(2)} 沿视线=${along.toFixed(2)} `
    + `distance ${(s0.dist ?? NaN).toFixed(1)}→${(s1.dist ?? NaN).toFixed(1)} 转头=${turnDeg(s0, s1).toFixed(2)}° `
    + `枢轴移动=${focusMoved.toFixed(2)} mode=${s1.mode}`);
  return { moved, along, dist0: s0.dist, dist1: s1.dist, focusMoved };
}

// 单击 / 双击语义（官方：orbit 下二者都只「对焦」，相机位置不动、模式不变）
async function clickProbe(ctx, cx, cy, label) {
  const s0 = await getPose(ctx);
  await ctx.page.mouse.click(cx, cy);
  await sleep(2200);
  const s1 = await getPose(ctx);
  console.log(`  [${label}·单击] mode ${s0.mode}→${s1.mode} 位移=${d3(s0.pos, s1.pos).toFixed(2)} `
    + `distance ${(s0.dist ?? NaN).toFixed(1)}→${(s1.dist ?? NaN).toFixed(1)}`);
  await ctx.page.mouse.click(cx, cy, { clickCount: 2, delay: 40 });
  await sleep(2600);
  const s2 = await getPose(ctx);
  console.log(`  [${label}·双击] mode ${s1.mode}→${s2.mode} 位移=${d3(s1.pos, s2.pos).toFixed(2)} `
    + `distance ${(s1.dist ?? NaN).toFixed(1)}→${(s2.dist ?? NaN).toFixed(1)}`);
  return { s0, s1, s2 };
}

async function keyProbe(ctx, cx, cy, label) {
  const s0 = await getPose(ctx);
  await ctx.page.mouse.move(cx, cy);
  await ctx.page.keyboard.press('KeyW');
  await sleep(1200);
  const s1 = await getPose(ctx);
  console.log(`  [${label}·orbit 里按一次 W] mode ${s0.mode}→${s1.mode} gaming=${s0.gaming}→${s1.gaming} `
    + `位移=${d3(s0.pos, s1.pos).toFixed(2)}`);
  return s1.mode;
}

const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

// ============ B) 我们的 showcase ============
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript(() => { try { localStorage.setItem('wb:fxdur', '30'); } catch (e) { /* noop */ } });
await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
const card = KEY ? page.locator('.showcase-card', { hasText: KEY }).first() : page.locator('.showcase-card').first();
const cardTitle = (await card.textContent()).replace(/\s+/g, ' ').trim().slice(0, 30);
await card.click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const frame = await iframeEl.contentFrame();
for (let i = 0; i < 120; i += 1) {
  const s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(2000);
const fr = await iframeEl.boundingBox();
const CX = fr.x + fr.width * 0.4;
const CY = fr.y + fr.height * 0.5;
const ours = { page, ev: (src) => frame.evaluate(src) };
// 用消息桥拿权威 cameraMode（__wbGlobal 未必挂到 window）
const bridgeMode = () => page.evaluate(() => new Promise((res) => {
  const f = document.querySelector('iframe');
  const h = (e) => {
    if (e.data && e.data.type === 'wb:camera-mode') { window.removeEventListener('message', h); res(e.data.mode); }
  };
  window.addEventListener('message', h);
  f.contentWindow.postMessage({ type: 'wb:get-camera-mode' }, '*');
  setTimeout(() => { window.removeEventListener('message', h); res('timeout'); }, 2500);
}));
ours.modeFn = bridgeMode;

console.log(`\n===== B) 我们的 showcase（卡片=${cardTitle}） =====`);
const init = await getPose(ours);
console.log(`  进场：cameraMode=${init.mode} distance=${(init.dist ?? NaN).toFixed(1)} gaming=${init.gaming} walkAllowed=${init.walkAllowed}`);
await page.locator('button[aria-label^="环绕"]').first().click(); await sleep(500);
console.log(`  点「环绕」⇒ cameraMode=${await bridgeMode()}`);
const bOrbitDrag = await dragProbe(ours, CX, CY, '我方·环绕');
const bOrbitWheel = await wheelProbe(ours, CX, CY, '我方·环绕');
await page.locator('button[aria-label^="飞行"]').first().click(); await sleep(500);
console.log(`  点「飞行」⇒ cameraMode=${await bridgeMode()}`);
const bFlyDrag = await dragProbe(ours, CX, CY, '我方·飞行');
const bFlyWheel = await wheelProbe(ours, CX, CY, '我方·飞行');
await page.locator('button[aria-label^="环绕"]').first().click(); await sleep(500);
console.log(`  飞行→点「环绕」⇒ cameraMode=${await bridgeMode()}`);
const bBack = await dragProbe(ours, CX, CY, '我方·飞行后回环绕');
await clickProbe(ours, CX, CY, '我方·环绕');
await page.locator('button[aria-label^="环绕"]').first().click(); await sleep(400);
const afterW = await keyProbe(ours, CX, CY, '我方');
console.log(`  按 W 之后 cameraMode=${afterW}`);
const contentUrl = await frame.evaluate(() => new URL(location.href).searchParams.get('content'));
await page.close();

// ============ A) 纯净官方基线（?debug 暴露 getCameraState） ============
console.log(`\n===== A) 官方基线 /app/supersplat-viewer（无自研补丁） =====`);
const p2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await p2.goto(`${BASE}/app/supersplat-viewer/index.html?content=${encodeURIComponent(contentUrl)}&noanim&debug`, { waitUntil: 'domcontentloaded' });
let ready = false;
for (let i = 0; i < 90; i += 1) {
  ready = await p2.evaluate(() => typeof window.getCameraState === 'function' || !!window.app).catch(() => false);
  if (ready) break;
  await sleep(1000);
}
console.log(`  globals: getCameraState=${await p2.evaluate(() => typeof window.getCameraState)} app=${await p2.evaluate(() => typeof window.app)}`);
await sleep(12000);
const box = await p2.locator('canvas').first().boundingBox();
const OX = box.x + box.width * 0.45;
const OY = box.y + box.height * 0.5;
const official = { page: p2, ev: (src) => p2.evaluate(src) };
const oInit = await getPose(official);
console.log(`  进场：cameraMode=${oInit && oInit.mode} distance=${oInit && (oInit.dist ?? NaN).toFixed(1)}`);
await p2.keyboard.press('Digit1'); await sleep(600);
const aOrbitDrag = await dragProbe(official, OX, OY, '官方·按1(orbit)');
const aOrbitWheel = await wheelProbe(official, OX, OY, '官方·orbit');
await p2.keyboard.press('Digit2'); await sleep(600);
const aFlyDrag = await dragProbe(official, OX, OY, '官方·按2(fly)');
const aFlyWheel = await wheelProbe(official, OX, OY, '官方·fly');
await p2.keyboard.press('Digit1'); await sleep(600);
const aBack = await dragProbe(official, OX, OY, '官方·fly后回orbit');
await clickProbe(official, OX, OY, '官方·orbit');
await p2.keyboard.press('Digit1'); await sleep(400);
await keyProbe(official, OX, OY, '官方');
await p2.close();
await browser.close();

// ============ 判读 ============
const classify = (r) => {
  if (!r || !Number.isFinite(r.R0)) return '不可判';
  if (r.dPos < r.turn * 0.02 && r.turn > 1) return '飞行感（拖拽＝纯转头）';
  const selfConsistent = Math.abs(r.dPos - r.theo) < Math.max(0.35 * r.theo, 0.5);
  return selfConsistent ? `真轨道（绕固定枢轴，R=${r.R0.toFixed(1)}）` : `疑似平移/拖枢轴（R=${r.R0.toFixed(1)} 与 distance 不自洽）`;
};
const row = (name, r) => console.log(`  ${name.padEnd(22)} 位移/转头=${(r.dPos / Math.max(r.turn, 0.001)).toFixed(2)} ⇒ ${classify(r)}`);
console.log('\n===== 判读（拖拽语义） =====');
row('官方 orbit', aOrbitDrag);
row('我方 环绕', bOrbitDrag);
row('官方 fly', aFlyDrag);
row('我方 飞行', bFlyDrag);
row('官方 fly→orbit', aBack);
row('我方 飞行→环绕', bBack);
console.log('\n===== 判读（滚轮语义） =====');
console.log(`  官方 orbit：位移=${aOrbitWheel.moved.toFixed(2)} 枢轴移动=${aOrbitWheel.focusMoved.toFixed(2)} distance ${aOrbitWheel.dist0}→${aOrbitWheel.dist1}`);
console.log(`  我方 环绕：位移=${bOrbitWheel.moved.toFixed(2)} 枢轴移动=${bOrbitWheel.focusMoved.toFixed(2)} distance ${bOrbitWheel.dist0}→${bOrbitWheel.dist1}`);
console.log(`  官方 fly ：位移=${aFlyWheel.moved.toFixed(2)}（沿视线=${aFlyWheel.along.toFixed(2)}）distance ${aFlyWheel.dist0}→${aFlyWheel.dist1}`);
console.log(`  我方 飞行：位移=${bFlyWheel.moved.toFixed(2)}（沿视线=${bFlyWheel.along.toFixed(2)}）distance ${bFlyWheel.dist0}→${bFlyWheel.dist1}`);
