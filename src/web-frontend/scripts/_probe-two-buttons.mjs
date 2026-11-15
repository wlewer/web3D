// 「环绕 / 飞行」两个按钮的实证对照：我方按钮 vs 官方 1/2 键
// 用法：node scripts/_probe-two-buttons.mjs ["卡片关键字"]
//
// 判据（与官方源码逻辑一一对应）：
//   1. 切模式零跳变：position / forward / distance 在切换前后不动（m06 startTransition+onEnter 语义）
//   2. fly 拖拽＝纯转头（位移≈0）
//   3. orbit 拖拽＝真轨道（位移 = 2·distance·sin(转头/2)，误差 <5%）
//   4. 重复点当前模式＝无操作（observe 只在值变化时触发）
//   5. 5 次往返回归：distance 不漂移，每次 orbit 拖拽仍自洽
//   6. 过渡中连点：最终模式正确、位姿有限无 NaN
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY = process.argv[2] || '赛博蛇女';
const BASE = 'http://127.0.0.1:5173';

const POSE = `(() => {
  const fwd = (pitchDeg, yawDeg) => {
    const cp = Math.cos(pitchDeg * Math.PI / 180), sp = Math.sin(pitchDeg * Math.PI / 180);
    const cy = Math.cos(yawDeg * Math.PI / 180), sy = Math.sin(yawDeg * Math.PI / 180);
    return [-sy * cp, sp, -cy * cp];
  };
  // 我方 viewer26 的只读位姿探针（m12 注册）
  if (typeof window.__wbCam === 'function') {
    const c = window.__wbCam();
    if (c) return { pos: c.p, fwd: fwd(c.a[0], c.a[1]), dist: c.d, mode: c.mode };
  }
  const g = typeof window.getCameraState === 'function' ? window.getCameraState() : null;
  if (g) {
    return { pos: g.position, fwd: fwd(g.angles[0], g.angles[1]), dist: g.distance, mode: g.mode };
  }
  // 官方后端构建暴露 window.__viewer（等价于 debug-panel 的 captureCameraState）
  const v = window.__viewer;
  if (v && v.cameraManager && v.cameraManager.camera) {
    const cam = v.cameraManager.camera;
    return {
      pos: [cam.position.x, cam.position.y, cam.position.z],
      fwd: fwd(cam.angles.x, cam.angles.y),
      dist: cam.distance,
      mode: v.global && v.global.state ? v.global.state.cameraMode : '?',
    };
  }
  const app = window.app;
  if (!app) return null;
  const cc = app.root.findComponents('camera')[0];
  const p = cc.entity.getPosition(), f = cc.entity.forward;
  return { pos: [p.x, p.y, p.z], fwd: [f.x, f.y, f.z], dist: NaN, mode: '?' };
})()`;

const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const angDeg = (a, b) => Math.acos(Math.max(-1, Math.min(1, a.fwd.reduce((s, v, i) => s + v * b.fwd[i], 0)))) * 180 / Math.PI;
const finite = (p) => !!p && p.pos.every(Number.isFinite) && p.fwd.every(Number.isFinite) && Number.isFinite(p.dist);

const results = [];
const check = (side, name, ok, detail) => {
  results.push({ side, name, ok, detail });
  console.log(`  ${ok ? '✅' : '❌'} [${side}] ${name} — ${detail}`);
};

const drift = (a, b) => Math.max(d3(a.pos, b.pos), angDeg(a, b) * 10, Math.abs(a.dist - b.dist));
// 零跳变判据（与场景尺度挂钩）：位移 < 1%·distance、转角 < 1°、distance < 0.01
//   （真「跳变」＝瞬移到新焦点，位移与 distance 同量级；官方切换过渡本身有阻尼收敛残差）
const noJump = (a, b) => {
  const dp = d3(a.pos, b.pos), da = angDeg(a, b), dd = Math.abs(a.dist - b.dist);
  const ok = dp < Math.max(0.02, a.dist * 0.01) && da < 1 && dd < 0.01;
  return { ok, text: `Δpos=${dp.toFixed(4)} Δang=${da.toFixed(3)}° Δdist=${dd.toFixed(4)} distance ${a.dist.toFixed(2)}→${b.dist.toFixed(2)}` };
};

async function drag(page, cx, cy) {
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy, { steps: 6 });
  await page.mouse.move(cx + 60, cy + 45, { steps: 6 });
  await page.mouse.up();
  await sleep(1400);
}

// 等阻尼收敛再取基准：拖拽后 orbit 有惯性，紧跟采样会把残余阻尼误记成「按钮扰动」
// 判据要求**连续 5 帧（0.5s）静止**：单帧速率低于阈值时慢漂移仍可能累积
// （实测过一次假阳性 Δ=0.0666，同条件下的空闲组与点击组均为 0.0004 ⇒ 是收敛判定过早，不是按钮扰动）
const settle = async (poseFn) => {
  let prev = await poseFn();
  let still = 0;
  for (let i = 0; i < 60; i += 1) {
    await sleep(100);
    const cur = await poseFn();
    const quiet = d3(prev.pos, cur.pos) < 1e-5 && angDeg(prev, cur) < 1e-4 && Math.abs(prev.dist - cur.dist) < 1e-5;
    still = quiet ? still + 1 : 0;
    prev = cur;
    if (still >= 5) return cur;
  }
  console.log('  ⚠ settle 6s 内未完全静止，按当前位姿继续');
  return prev;
};


// ★ 卡片查找加固（2026-11-04）：列表会分页/排序变动，不能假设目标卡在首屏。
//   先按名字找，找不到就滚动加载，最多 12 屏；再不行才抛错（并提示用参数换模型）。
async function openShowcaseCard(page, key) {
  for (let i = 0; i < 12; i += 1) {
    const loc = page.locator('.showcase-card', { hasText: key });
    if (await loc.count() > 0) {
      await loc.first().click();
      return true;
    }
    await page.mouse.wheel(0, 1200);
    await sleep(700);
  }
  return false;
}

const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

// ---------- B) 我们的两个按钮 ----------
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
if (!(await openShowcaseCard(page, KEY))) {
  const avail = await page.evaluate(() => Array.from(document.querySelectorAll('.showcase-card'))
    .map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 26)));
  throw new Error(`showcase 里找不到卡片「${KEY}」。当前可用（共${avail.length}）: ${avail.join(' ｜ ')}`);
}
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const frame = await iframeEl.contentFrame();
for (let i = 0; i < 120; i += 1) {
  const s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(1500);
const fr = await iframeEl.boundingBox();
const cx = fr.x + fr.width * 0.42, cy = fr.y + fr.height * 0.5;
const poseOurs = () => frame.evaluate(POSE);
const clickMode = async (label) => {
  await page.locator(`button[aria-label^="${label}"]`).first().click();
  await sleep(1300);
};

console.log(`\n===== B) 我们的按钮（卡片=${KEY}） =====`);
let p0 = await poseOurs();
const dist0 = p0.dist;

// 1) 环绕 → 飞行：零跳变
await clickMode('飞行');
let p1 = await poseOurs();
check('我方', '点「飞行」模式生效', p1.mode === 'fly', `mode=${p1.mode}`);
{ const nj = noJump(p0, p1); check('我方', '环绕→飞行零跳变', nj.ok, nj.text); }

// 2) fly 拖拽 = 纯转头
let a = await poseOurs();
await drag(page, cx, cy);
let b = await poseOurs();
check('我方', '飞行拖拽=纯转头', d3(a.pos, b.pos) < 0.02 && angDeg(a, b) > 2,
  `位移=${d3(a.pos, b.pos).toFixed(3)} 转头=${angDeg(a, b).toFixed(1)}°`);

// 3) 飞行 → 环绕：零跳变 + 真轨道
a = await poseOurs();
await clickMode('环绕');
b = await poseOurs();
check('我方', '点「环绕」模式生效', b.mode === 'orbit', `mode=${b.mode}`);
{ const nj = noJump(a, b); check('我方', '飞行→环绕零跳变', nj.ok, nj.text); }
a = await poseOurs();
await drag(page, cx, cy);
b = await poseOurs();
const theo = 2 * a.dist * Math.sin(angDeg(a, b) * Math.PI / 360);
check('我方', '环绕拖拽=真轨道', Math.abs(d3(a.pos, b.pos) - theo) < Math.max(0.05 * theo, 0.05),
  `位移=${d3(a.pos, b.pos).toFixed(2)} 理论=${theo.toFixed(2)} 转头=${angDeg(a, b).toFixed(1)}°`);

// 4) 重复点当前模式 = 无操作
//   两端都取「阻尼收敛后」的位姿再比：拖拽残余惯性是连续衰减，不是按钮扰动
//   （先前只 settle 基准端、比较端立即采样 ⇒ 把残余阻尼尾巴记成 0.067 的假阳性）
// ★ 2026-11-04 判据改造（实测校准）：阻尼尾巴各模型不同（公园展会空闲 4s 仍漂 0.067），
//   绝对阈值必然误报。改为**同模型自校准**：
//     空闲 4s 记 Δidle → 再点 3 次环绕记 Δclick → 断言 Δclick 不超过 max(0.005, Δidle)。
//   实证（scripts/_probe-repeat-click-baseline.mjs）：空闲 0.067 / 点击 0.0004 / 静止后点击 0.0000
//   ⇒ 按钮本身零扰动，旧判据量的是惯性。
a = await settle(poseOurs);
await sleep(4000);
const bIdle = await poseOurs();
const driftIdle = drift(a, bIdle);
for (let i = 0; i < 3; i += 1) await clickMode('环绕');
const bClick = await poseOurs();
const driftClick = drift(bIdle, bClick);
check('我方', '重复点「环绕」无扰动（对照空闲基线）', driftClick <= Math.max(0.005, driftIdle),
  `点后Δ=${driftClick.toFixed(5)} ≤ 空闲Δ=${driftIdle.toFixed(5)} (Δang=${angDeg(bIdle, bClick).toFixed(5)}°)`);

// 5) 5 次往返：distance 不漂移，每次 orbit 仍自洽
let orbitOk = 0;
for (let i = 0; i < 5; i += 1) {
  await clickMode('飞行');
  await clickMode('环绕');
  const s = await poseOurs();
  const t = await drag(page, cx, cy).then(() => poseOurs());
  const th = 2 * s.dist * Math.sin(angDeg(s, t) * Math.PI / 360);
  if (Math.abs(d3(s.pos, t.pos) - th) < Math.max(0.05 * th, 0.05)) orbitOk += 1;
}
const pEnd = await poseOurs();
check('我方', '5 次往返 distance 不漂移', Math.abs(pEnd.dist - dist0) < 0.01, `${dist0.toFixed(2)}→${pEnd.dist.toFixed(2)}`);
check('我方', '5 次往返 orbit 均自洽', orbitOk === 5, `${orbitOk}/5`);

// 6) 过渡中连点
for (let i = 0; i < 4; i += 1) {
  await page.locator('button[aria-label^="飞行"]').first().click();
  await sleep(90);
  await page.locator('button[aria-label^="环绕"]').first().click();
  await sleep(90);
  await page.locator('button[aria-label^="飞行"]').first().click();
  await sleep(90);
}
await sleep(1400);
const pRapid = await poseOurs();
check('我方', '过渡中连点最终状态正确', pRapid.mode === 'fly' && finite(pRapid), `mode=${pRapid.mode} finite=${finite(pRapid)}`);
await page.close();

// ---------- A) 官方 1/2 键 ----------
const contentUrl = await (async () => {
  const p2 = await browser.newPage();
  await p2.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
  await p2.waitForSelector('.showcase-card', { timeout: 60000 });
  if (!(await openShowcaseCard(p2, KEY))) throw new Error(`showcase 里找不到卡片「${KEY}」`);
  const f = await p2.waitForSelector('iframe', { timeout: 60000 });
  const c = await f.contentFrame();
  const src = await f.evaluate((el) => el.getAttribute('src'), undefined);
  const u = new URL(src, BASE).searchParams.get('content');
  await p2.close();
  return u;
})();

const p2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const offUrl = new URL('/app/supersplat-viewer/index.html', BASE);
offUrl.searchParams.set('content', contentUrl);
offUrl.searchParams.set('noanim', '1');
console.log(`  官方 content=${contentUrl}`);
await p2.goto(offUrl.href, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 90; i += 1) {
  const ready = await p2.evaluate(() => {
    const v = window.__viewer;
    return !!(v && v.cameraManager && v.cameraManager.camera);
  }).catch(() => false);
  if (ready) break;
  await sleep(1000);
}
console.log(`  globals: __viewer=${await p2.evaluate(() => typeof window.__viewer).catch(() => '?')}`
  + ` getCameraState=${await p2.evaluate(() => typeof window.getCameraState).catch(() => '?')}`);
await sleep(10000);
const box = await p2.locator('canvas').first().boundingBox();
const ox = box.x + box.width * 0.45, oy = box.y + box.height * 0.5;
const poseOff = () => p2.evaluate(POSE);
const press = async (key) => { await p2.keyboard.press(key); await sleep(1300); };

console.log(`\n===== A) 官方按键（1=orbit / 2=fly） =====`);
let q0 = null;
let lastErr = null;
for (let i = 0; i < 60 && !finite(q0); i += 1) {
  await sleep(1000);
  try {
    q0 = await poseOff();
    if (!finite(q0)) { lastErr = `非有限位姿 ${JSON.stringify(q0)}`; q0 = null; }
  } catch (e) {
    lastErr = String(e && e.message || e);
  }
}
if (!finite(q0)) {
  console.log(`  ❌ 官方基线位姿取样失败（最后错误：${lastErr}）`);
  await browser.close();
  process.exit(1);
}
const dist0o = q0.dist;
await press('Digit2');
let q1 = await poseOff();
check('官方', '按 2 进 fly', q1.mode === 'fly', `mode=${q1.mode}`);
{ const nj = noJump(q0, q1); check('官方', 'orbit→fly 零跳变', nj.ok, nj.text); }

a = await poseOff();
await drag(p2, ox, oy);
b = await poseOff();
check('官方', '飞行拖拽=纯转头', d3(a.pos, b.pos) < 0.02 && angDeg(a, b) > 2,
  `位移=${d3(a.pos, b.pos).toFixed(3)} 转头=${angDeg(a, b).toFixed(1)}°`);

a = await poseOff();
await press('Digit1');
b = await poseOff();
check('官方', '按 1 回 orbit', b.mode === 'orbit', `mode=${b.mode}`);
{ const nj = noJump(a, b); check('官方', 'fly→orbit 零跳变', nj.ok, nj.text); }
a = await poseOff();
await drag(p2, ox, oy);
b = await poseOff();
const theoo = 2 * a.dist * Math.sin(angDeg(a, b) * Math.PI / 360);
check('官方', 'orbit 拖拽=真轨道', Math.abs(d3(a.pos, b.pos) - theoo) < Math.max(0.05 * theoo, 0.05),
  `位移=${d3(a.pos, b.pos).toFixed(2)} 理论=${theoo.toFixed(2)}`);

a = await settle(poseOff);
for (let i = 0; i < 3; i += 1) await press('Digit1');
b = await settle(poseOff);
check('官方', '重复按 1 无扰动', drift(a, b) < 0.05, `Δ=${drift(a, b).toFixed(5)}`);

let orbitOkO = 0;
for (let i = 0; i < 5; i += 1) {
  await press('Digit2');
  await press('Digit1');
  const s = await poseOff();
  const t = await drag(p2, ox, oy).then(() => poseOff());
  const th = 2 * s.dist * Math.sin(angDeg(s, t) * Math.PI / 360);
  if (Math.abs(d3(s.pos, t.pos) - th) < Math.max(0.05 * th, 0.05)) orbitOkO += 1;
}
const qEnd = await poseOff();
check('官方', '5 次往返 distance 不漂移', Math.abs(qEnd.dist - dist0o) < 0.01, `${dist0o.toFixed(2)}→${qEnd.dist.toFixed(2)}`);
check('官方', '5 次往返 orbit 均自洽', orbitOkO === 5, `${orbitOkO}/5`);

await browser.close();

// ---------- 汇总 ----------
const mine = results.filter((r) => r.side === '我方');
const off = results.filter((r) => r.side === '官方');
const fails = results.filter((r) => !r.ok);
console.log('\n===== 汇总 =====');
console.log(`  我方：${mine.filter((r) => r.ok).length}/${mine.length} 通过`);
console.log(`  官方：${off.filter((r) => r.ok).length}/${off.length} 通过`);
console.log(fails.length === 0 ? '  结论：两按钮行为与官方 1/2 键逐项一致 ✅' : `  失败项：${fails.map((f) => f.side + '/' + f.name).join('; ')}`);
