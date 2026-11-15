/**
 * ★★ 「图案图标 ⇄ 模型/镜头中心」是否真的对上 —— 真机取证（2026-10-05）
 *
 * ── 用户之问 ────────────────────────────────────────────────────────────────
 *   点右侧面板的五角星图标，模型里**看不出五角星**。「假的图标？还是算法错？」
 *   ⇒ 本脚本把它变成一个**可断言的数字**：观众看得见的是**屏幕**，所以判据必须建在
 *     **屏幕系**（镜头 right/up 基向量张成的平面）上，而不是策略内部那个世界 XY 平面。
 *
 * ── 判据（自带双向阴性对照，缺一即假绿）─────────────────────────────────────
 *   指标：选中点集（显形序前 12%）到**理想星形曲线**的平均相对偏差
 *         `fit = mean |ρ − r(θ)| / r(θ)`（r 为 Gielis 超公式，m=5，θ=0 处 r=1）
 *         `gain = 全体基线 fit / 选中集 fit`   ⇒ **gain≈1 就是「与随机取样无差别＝看不出星」**
 *
 *   | 用例 | 屏幕系 fit/gain | 世界XY fit/gain | 说明 |
 *   | A `?wbfx=shape:star`（本次修复）       | 低 / **≫1** | 高 / ≈1 | 屏幕上真的是星 |
 *   | B `…&wbfxscreen=0`（**阴性对照＝旧口径**）| 高 / ≈1     | 低 / **≫1** | 星画在世界XY⇒屏幕上被压扁斜切 |
 *   | C `?wbfx=random`（**基线对照**）        | 高 / ≈1     | 高 / ≈1 | 判据本身不恒真 |
 *   | D 默认加载后**真点面板五角星按钮**      | 低 / **≫1** | —       | 证明「点图标」这条路径也生效 |
 *
 * ── 反假绿的三道闸 ──────────────────────────────────────────────────────────
 *   ① **真调函数体**：键由 `window.__wbStrategies['shape:star']`（产品真身）逐点算，
 *      不是探针里复刻的公式；ctx 取 `window.__wbStrategiesProbeCtx()`（模块自己算的那份），
 *      绝不另拼 center/radius/frame（第二份事实源 = 测探针而不是产品）。
 *   ② **副本必须校验**：`r(θ)` 只有 7 行但仍是副本 ⇒ 用真身函数在**受控 (u,v)** 上求值，
 *      与副本预测值逐一比对，worstErr > 1e-6 ⇒ 该用例判**不合格**（不静默放行）。
 *   ③ **相机基向量独立取**：探针自己 `findComponents('camera')` 取 right/up，
 *      **不复用 ctx.frame** ⇒ 策略若写错平面，探针不会跟着一起错（否则就是自证）。
 *
 * ── 为什么看 ASCII 密度图 ───────────────────────────────────────────────────
 *   headless 是 SwiftShader 软渲染（~0.1~0.2 FPS），像素级截图既慢又不稳定；
 *   而「前 12% 点在屏幕系里的 (u,v) 散点」就是**观众将看到的图案**的直接投影
 *   ⇒ 直接在终端打印密度图，肉眼可判，且不受渲染进度/亮度影响。
 *
 * 用法：node scripts/_verify-star-screen.mjs
 *   可覆盖：BASE_URL=... CONTENT=/static-models/xxx.spz
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let pw;
try {
  pw = require(process.env.PLAYWRIGHT_CORE
    || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
} catch {
  console.error('✗ 未找到 playwright-core：设 PLAYWRIGHT_CORE=<路径>/playwright-core');
  process.exit(2);
}

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const CONTENT = process.env.CONTENT || '/static-models/butterfly.spz';
const SHAPE_SIZE = 0.55;              // 与 m23 SHAPE_SIZE 同值（仅用于探针自己的屏幕坐标单位）
const VIEWER = `${BASE}/app/supersplat-viewer26/index.html`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail += 1;
};

/* ────────────────────────── 页面内度量（只回传小聚合量） ───────────────────── */
function measureFn(SHAPE_SIZE) {
  const st = window.__wbStrategiesState ? window.__wbStrategiesState() : null;
  if (!st) return { err: 'no-__wbStrategiesState' };
  const ctx = window.__wbStrategiesProbeCtx ? window.__wbStrategiesProbeCtx() : null;
  if (!ctx || !ctx.positions) return { err: 'no-probe-ctx' };
  const star = window.__wbStrategies && window.__wbStrategies['shape:star'];
  if (!star) return { err: 'no-shape:star-fn' };

  const p = ctx.positions;
  const n = ctx.count;
  const cx = ctx.center[0], cy = ctx.center[1], cz = ctx.center[2];
  const R = ctx.radius > 0 ? ctx.radius : 1;

  /* —— ③ 独立取相机基向量（不复用 ctx.frame） —— */
  let basis = null, fovDeg = null, hFov = null;
  try {
    const gaf = (typeof getApplication === 'function') ? getApplication : window.getApplication;
    const app = gaf && gaf();
    const cams = (app && app.root) ? (app.root.findComponents('camera') || []) : [];
    let cam = null;
    for (let i = 0; i < cams.length; i += 1) {
      if (cams[i].enabled !== false && cams[i].entity && cams[i].entity.enabled !== false) { cam = cams[i]; break; }
    }
    if (cam && cam.entity && cam.entity.getWorldTransform) {
      const m = cam.entity.getWorldTransform().data;
      const un = (x, y, z) => { const L = Math.sqrt(x * x + y * y + z * z); return L > 1e-9 ? [x / L, y / L, z / L] : null; };
      const right = un(m[0], m[1], m[2]);
      const up = un(m[4], m[5], m[6]);
      const cp = cam.entity.getPosition();
      if (right && up) {
        basis = { right, up, camPos: [cp.x, cp.y, cp.z] };
        fovDeg = cam.fov; hFov = !!cam.horizontalFov;
      }
    }
  } catch (e) { /* 取不到 ⇒ 屏幕系度量不可用，如实汇报 */ }

  const dist = basis
    ? Math.sqrt((cx - basis.camPos[0]) ** 2 + (cy - basis.camPos[1]) ** 2 + (cz - basis.camPos[2]) ** 2)
    : (ctx.frame ? ctx.frame.dist : R);
  const sc = SHAPE_SIZE * (dist > 1e-6 ? dist : 1);

  /* —— ② r(θ) 副本 + 用真身函数校验 —— */
  const M = 5;
  const starR = (th) => {
    const t = M * th * 0.25;
    const a = Math.abs(Math.cos(t)), b = Math.abs(Math.sin(t));
    const ss = Math.pow(a, 0.9) + Math.pow(b, 0.9);
    const rr = Math.pow(ss < 1e-12 ? 1e-12 : ss, -1 / 0.45);
    return rr > 1e-6 ? rr : 1e-6;
  };
  const pr = ctx.params || {};
  const ssKnob = (typeof pr.ss === 'number' && isFinite(pr.ss)) ? Math.max(0.1, Math.min(1.4, pr.ss)) : SHAPE_SIZE;
  let worstErr = 0, validated = 0;
  const probes = [[0.8, 0.1], [-0.4, 0.6], [0.2, -0.9], [1.3, 0.3], [-1.1, -0.5]];
  for (const [u0, v0] of probes) {
    const fake = Object.assign({}, ctx, { count: 1, positions: new Float32Array(3) });
    if (ctx.frame) {
      const fr = ctx.frame;
      const scF = ssKnob * (fr.dist > 1e-6 ? fr.dist : 1);
      fake.positions[0] = fr.center[0] + fr.right[0] * u0 * scF + fr.up[0] * v0 * scF;
      fake.positions[1] = fr.center[1] + fr.right[1] * u0 * scF + fr.up[1] * v0 * scF;
      fake.positions[2] = fr.center[2] + fr.right[2] * u0 * scF + fr.up[2] * v0 * scF;
    } else {
      fake.positions[0] = cx + u0 * R;
      fake.positions[1] = cy + v0 * R;
      fake.positions[2] = cz;
    }
    const key = star(0, fake);
    const rho = Math.sqrt(u0 * u0 + v0 * v0), th = Math.atan2(v0, u0), rr = starR(th);
    const pred = Math.abs(rho - rr) / rr;
    if (isFinite(key) && isFinite(pred)) { worstErr = Math.max(worstErr, Math.abs(key - pred)); validated += 1; }
  }

  /* —— ① 真身策略逐点求键，取前 12% —— */
  const fn = window.__wbStrategies[st.strategy];
  if (!fn) return { err: 'current-strategy-missing:' + st.strategy };
  const keys = new Float64Array(n);
  for (let i = 0; i < n; i += 1) keys[i] = fn(i, ctx);
  const idx = new Int32Array(n);
  for (let i = 0; i < n; i += 1) idx[i] = i;
  const ord = Array.prototype.slice.call(idx).sort((a, b) => keys[a] - keys[b]);
  const kPick = Math.max(1, Math.round(n * 0.12));
  const sel = ord.slice(0, kPick);
  const base = [];
  let seed = 12345;
  for (let t = 0; t < 6000; t += 1) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; base.push(seed % n); }

  /* —— frame 新鲜度诊断：策略用的平面 vs 探针此刻看到的镜头 —— */
  let fresh = null;
  if (ctx.frame && basis) {
    const fr = ctx.frame;
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const dCenter = Math.hypot(fr.center[0] - cx, fr.center[1] - cy, fr.center[2] - cz);
    const dCam = Math.hypot(fr.camPos[0] - basis.camPos[0], fr.camPos[1] - basis.camPos[1], fr.camPos[2] - basis.camPos[2]);
    fresh = {
      frameDist: fr.dist, liveDist: dist, dCenter, dCam,
      frameCamPos: fr.camPos.slice(), liveCamPos: basis.camPos.slice(),
      dotRight: dot(fr.right, basis.right), dotUp: dot(fr.up, basis.up),
      dotFwd: dot(fr.fwd, [-(fr.right[1] * fr.up[2] - fr.right[2] * fr.up[1]),
                           -(fr.right[2] * fr.up[0] - fr.right[0] * fr.up[2]),
                           -(fr.right[0] * fr.up[1] - fr.right[1] * fr.up[0])])
    };
  }

  const proj = (i, space) => {
    const dx = p[3 * i] - cx, dy = p[3 * i + 1] - cy, dz = p[3 * i + 2] - cz;
    if (space === 'world') return [(dx) / R, (dy) / R];
    if (space === 'frame') {
      const fr = ctx.frame;
      if (!fr) return [NaN, NaN];
      const scF = ssKnob * (fr.dist > 1e-6 ? fr.dist : 1);
      return [(dx * fr.right[0] + dy * fr.right[1] + dz * fr.right[2]) / scF,
              (dx * fr.up[0] + dy * fr.up[1] + dz * fr.up[2]) / scF];
    }
    if (!basis) return [NaN, NaN];
    return [(dx * basis.right[0] + dy * basis.right[1] + dz * basis.right[2]) / sc,
            (dx * basis.up[0] + dy * basis.up[1] + dz * basis.up[2]) / sc];
  };
  const fitOf = (arr, space) => {
    let s = 0, c = 0;
    for (let t = 0; t < arr.length; t += 1) {
      const q = proj(arr[t], space);
      if (!isFinite(q[0]) || !isFinite(q[1])) continue;
      const rho = Math.sqrt(q[0] * q[0] + q[1] * q[1]);
      if (!(rho > 1e-9)) continue;
      const rr = starR(Math.atan2(q[1], q[0]));
      if (!(rr > 1e-9)) continue;
      s += Math.abs(rho - rr) / rr; c += 1;
    }
    return c ? s / c : NaN;
  };

  const fitSelScreen = fitOf(sel, 'screen');
  const fitBaseScreen = fitOf(base, 'screen');
  const fitSelWorld = fitOf(sel, 'world');
  const fitBaseWorld = fitOf(base, 'world');
  // ★ 自洽性对照：用**策略自己那个 frame** 的基向量投影。
  //   · 若这里高、而 liveBasis 低 ⇒ 算法对，但 frame 是**旧镜头**的（新鲜度问题）；
  //   · 若这里也低 ⇒ 算法/键本身有问题。两者缺一，结论就是猜的。
  const fitSelFrame = fitOf(sel, 'frame');
  const fitBaseFrame = fitOf(base, 'frame');

  /* —— 屏幕系散点密度图（前 12%） —— */
  const GW = 62, GH = 31, EXT = 1.6;
  const grid = new Array(GW * GH).fill(0);
  let gmax = 0, inside = 0;
  for (let t = 0; t < sel.length; t += 1) {
    const q = proj(sel[t], 'screen');
    if (!isFinite(q[0]) || !isFinite(q[1])) continue;
    if (Math.abs(q[0]) <= EXT && Math.abs(q[1]) <= EXT) inside += 1;
    const gx = Math.floor((q[0] + EXT) / (2 * EXT) * GW);
    const gy = Math.floor((EXT - q[1]) / (2 * EXT) * GH);
    if (gx >= 0 && gx < GW && gy >= 0 && gy < GH) { grid[gy * GW + gx] += 1; if (grid[gy * GW + gx] > gmax) gmax = grid[gy * GW + gx]; }
  }
  const CH = ' .:-=+*#%@';
  let art = '';
  for (let y = 0; y < GH; y += 1) {
    let line = '';
    for (let x = 0; x < GW; x += 1) {
      const v = gmax ? grid[y * GW + x] / gmax : 0;
      line += CH[Math.min(CH.length - 1, Math.floor(Math.pow(v, 0.45) * CH.length))];
    }
    art += line + '\n';
  }

  return {
    strategy: st.strategy, count: n, radius: R, center: [cx, cy, cz],
    frame: !!st.frame, frameDist: st.frameDist || 0, frameErr: st.frameErr || '',
    hasBasis: !!basis, dist, sc, fovDeg, hFov,
    validated, worstErr,
    fitSelScreen, fitBaseScreen, gainScreen: fitBaseScreen / fitSelScreen,
    fitSelWorld, fitBaseWorld, gainWorld: fitBaseWorld / fitSelWorld,
    fitSelFrame, fitBaseFrame, gainFrame: fitBaseFrame / fitSelFrame,
    fresh,
    insideFrac: inside / Math.max(1, sel.length),
    art
  };
}

/**
 * ★★ 等相机停稳再度量（2026-10-05，消除假红的**探针**修复，不是放宽判据）：
 *   首版 D 用例 gain_screen 只有 2.12 —— 查 `frame 新鲜度` 发现
 *   `相机位移=0.247 / dot(right)=0.9986` ⇒ **方向没变、只是距离变了**。
 *   即：点击时相机**还在漂移**（初帧后仍有收敛），策略按"重建时刻"冻结了 frame（设计如此），
 *   2.5s 后探针再取相机 ⇒ 量到的是"星比期望小 15%"的**尺度**偏差，不是对不齐。
 *   ⇒ 判据本身没错，是**探针在相机没停稳时取的数**。等它停稳再取，D 就与 E 同口径。
 */
async function waitCameraStable(page, ms = 30000) {
  const t0 = Date.now();
  let prev = null;
  while (Date.now() - t0 < ms) {
    const cp = await page.evaluate(() => {
      try {
        const gaf = (typeof getApplication === 'function') ? getApplication : window.getApplication;
        const app = gaf && gaf();
        const cams = (app && app.root) ? (app.root.findComponents('camera') || []) : [];
        for (const c of cams) {
          if (c.enabled !== false && c.entity && c.entity.enabled !== false) {
            const p = c.entity.getPosition();
            return [p.x, p.y, p.z];
          }
        }
      } catch (e) { /* ignore */ }
      return null;
    }).catch(() => null);
    if (cp && prev && Math.hypot(cp[0] - prev[0], cp[1] - prev[1], cp[2] - prev[2]) < 1e-4) return true;
    prev = cp;
    await sleep(700);
  }
  return false;
}

/* ────────────────────────── 装载等待 ──────────────────────────────────────── */
async function waitReady(page, ms = 150000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const s = await page.evaluate(() => {
      const st = window.__wbStrategiesState ? window.__wbStrategiesState() : null;
      const ctx = window.__wbStrategiesProbeCtx ? window.__wbStrategiesProbeCtx() : null;
      return { ok: !!(st && st.installed && st.positions > 0 && ctx && ctx.positions), st };
    }).catch(() => ({ ok: false }));
    if (s.ok) return s.st;
    await sleep(1000);
  }
  throw new Error('等待 __wbStrategies 就绪超时');
}

async function runCase(browser, name, extra, opts = {}) {
  const url = `${VIEWER}?wb=1&webgl=1&content=${encodeURIComponent(CONTENT)}&noanim=1${extra ? '&' + extra : ''}`;
  console.log(`\n━━━ 用例 ${name} ─ ${url.replace(BASE, '')}`);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});
  const st = await waitReady(page);

  const camTrace = [];
  const snapCam = async (tag) => {
    const p = await page.evaluate(() => {
      try {
        const gaf = (typeof getApplication === 'function') ? getApplication : window.getApplication;
        const app = gaf && gaf();
        const cams = (app && app.root) ? (app.root.findComponents('camera') || []) : [];
        for (const c of cams) {
          if (c.enabled !== false && c.entity && c.entity.enabled !== false) {
            const q = c.entity.getPosition();
            return [q.x, q.y, q.z];
          }
        }
      } catch (e) { /* ignore */ }
      return null;
    }).catch(() => null);
    if (p) camTrace.push({ tag, p });
  };

  const stable = await waitCameraStable(page);
  console.log(`  · 相机已停稳=${stable}`);
  await snapCam('停稳后');

  if (opts.dragFirst) await opts.dragFirst(page);

  if (opts.clickStar) {
    await page.evaluate(() => { window.__ctxBefore = window.__wbStrategiesProbeCtx(); });
    const opened = await page.evaluate(() => {
      const b = document.getElementById('wb-fx-btn');
      if (!b) return false;
      b.click();
      return true;
    });
    await sleep(600);
    const popped = await page.evaluate(() => {
      const pop = document.getElementById('wb-fx-pop');
      return !!(pop && pop.classList.contains('wb-fx-open'));
    });
    check(`${name} 面板可点开（#wb-fx-btn → #wb-fx-pop.wb-fx-open）`, opened && popped, `opened=${opened} popOpen=${popped}`);
    const clicked = await page.evaluate(() => {
      const b = document.querySelector('button[data-fx="shape:star"]');
      if (!b) return false;
      b.click();
      return true;
    });
    check(`${name} 五角星按钮真身点击`, clicked);
    await sleep(250);
    await snapCam('点击后0.25s');
    await sleep(2250);
    await snapCam('度量前');
    // ★ 决定性：generate 到底有没有重跑？ctx 每次 generate 都新建 ⇒ 引用相同 = 一次都没重跑。
    const ctxChanged = await page.evaluate(() => window.__wbStrategiesProbeCtx() !== window.__ctxBefore);
    check(`${name} 点击后 generate 真的重跑了（ctx 引用已更换）`, ctxChanged,
      ctxChanged ? '' : '⇒ frame/center 仍是**加载时**冻结的旧值');
    if (opts.beforeClick) await opts.beforeClick(page);
  }

  const m = await page.evaluate(measureFn, SHAPE_SIZE);
  if (m.err) { check(`${name} 度量可用`, false, m.err); await ctx.close(); return null; }
  console.log(`  · strategy=${m.strategy} count=${m.count} 盒半径=${m.radius.toFixed(3)}`);
  console.log(`  · frame=${m.frame} frameDist=${m.frameDist} frameErr=${m.frameErr || '(无)'} 探针相机基向量=${m.hasBasis} dist=${m.dist.toFixed(3)} sc=${m.sc.toFixed(3)}`);
  console.log(`  · r(θ)副本校验：${m.validated} 点，worstErr=${m.worstErr.toExponential(2)}`);
  console.log(`  · 屏幕系(当前镜头) fit 选中=${m.fitSelScreen.toFixed(4)} 基线=${m.fitBaseScreen.toFixed(4)} ⇒ gain=${m.gainScreen.toFixed(2)}`);
  console.log(`  · 屏幕系(策略自带frame) fit 选中=${m.fitSelFrame.toFixed(4)} ⇒ gain=${m.gainFrame.toFixed(2)}`);
  console.log(`  · 世界XY fit 选中=${m.fitSelWorld.toFixed(4)} 基线=${m.fitBaseWorld.toFixed(4)} ⇒ gain=${m.gainWorld.toFixed(2)}`);
  if (m.fresh) {
    console.log(`  · frame 新鲜度：frame.dist=${m.fresh.frameDist.toFixed(3)} 当前=${m.fresh.liveDist.toFixed(3)}`
      + ` 相机位移=${m.fresh.dCam.toFixed(3)} 中心位移=${m.fresh.dCenter.toFixed(3)}`
      + ` 基向量 dot(right)=${m.fresh.dotRight.toFixed(4)} dot(up)=${m.fresh.dotUp.toFixed(4)}`);
    console.log(`  · frame.camPos=[${m.fresh.frameCamPos.map((v) => v.toFixed(3)).join(', ')}]`
      + ` 当前 camPos=[${m.fresh.liveCamPos.map((v) => v.toFixed(3)).join(', ')}]`);
  }
  if (camTrace.length) {
    console.log(`  · 相机轨迹：${camTrace.map((t) => `${t.tag}=[${t.p.map((v) => v.toFixed(3)).join(',')}]`).join('  →  ')}`);
  }
  console.log(`  · 前12%点落在 ±1.6 视野单位内的比例 = ${(m.insideFrac * 100).toFixed(1)}%`);
  console.log('  · 前 12% 点在**屏幕系**的密度图（观众真正看到的图案）：');
  console.log(m.art.split('\n').map((l) => '    |' + l + '|').join('\n'));
  if (errs.length) console.log('  ⚠ pageerror: ' + errs.slice(0, 3).join(' | '));
  await ctx.close();
  return m;
}

/* ────────────────────────── 主流程 ────────────────────────────────────────── */
// ★ 与既有验收脚本同口径（verify-wb-strategies.mjs）：用系统 Chrome + ANGLE/SwiftShader。
//   别用 chromium_headless_shell —— 本机没装该 revision（实测 launch 直接报 executable 不存在）。
const browser = await pw.chromium.launch({
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
});

/**
 * ★ 用例 E：最贴近用户真实操作 —— **先把镜头转走**，再点五角星。
 *   这正是用户抱怨的场景（他看到的模型是转过视角的）。若 generate 在点击时重跑，
 *   frame 会按**当前镜头**重算 ⇒ gain_screen 应仍然很高；若 frame 是加载时冻结的旧值，
 *   gain_screen 会掉到 ≈1 ⇒ 那就是「图标与镜头不对应」的真凶。
 */
const dragCamera = async (page) => {
  const box = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!box) { console.log('  ⚠ 找不到 canvas，跳过拖拽'); return; }
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i += 1) { await page.mouse.move(box.x + i * 22, box.y + i * 6); await sleep(120); }
  await page.mouse.up();
  await sleep(2000);
};

const ONLY = process.env.ONLY || '';
const A = (!ONLY || ONLY.includes('A')) ? await runCase(browser, 'A', 'wbfx=shape:star') : null;
const B = (!ONLY || ONLY.includes('B')) ? await runCase(browser, 'B', 'wbfx=shape:star&wbfxscreen=0') : null;
const C = (!ONLY || ONLY.includes('C')) ? await runCase(browser, 'C', 'wbfx=random') : null;
const D = (!ONLY || ONLY.includes('D')) ? await runCase(browser, 'D', '', { clickStar: true }) : null;
const E = (!ONLY || ONLY.includes('E')) ? await runCase(browser, 'E', '', { clickStar: true, dragFirst: dragCamera }) : null;

console.log('\n══════════ 断言 ══════════');
if (A) {
  check('A 副本校验通过（r(θ) 与真身函数一致）', A.validated >= 5 && A.worstErr < 1e-6, `worstErr=${A.worstErr.toExponential(2)}`);
  check('A 镜头平面生效（st.frame=true 且 frameDist>0）', A.frame === true && A.frameDist > 0, `frameDist=${A.frameDist}`);
  check('A 屏幕上确实是五角星（gain_screen ≥ 3）', A.gainScreen >= 3, `gain=${A.gainScreen.toFixed(2)}`);
  check('A 前12%点大部分落在视野内（≥70%）', A.insideFrac >= 0.7, `${(A.insideFrac * 100).toFixed(1)}%`);
}
if (B) {
  check('B 阴性对照：屏幕系**看不出**星（gain_screen < 1.5）', B.gainScreen < 1.5, `gain=${B.gainScreen.toFixed(2)}`);
  check('B 阴性对照：世界XY 仍是星（gain_world ≥ 3）⇒ 证明是「平面错了」不是「坏了」', B.gainWorld >= 3, `gain=${B.gainWorld.toFixed(2)}`);
  check('B 逃生口生效（frame=false）', B.frame === false);
}
if (C) {
  check('C 基线对照：random 在两个平面都 ≈1（判据不恒真）',
    C.gainScreen < 1.5 && C.gainWorld < 1.5, `screen=${C.gainScreen.toFixed(2)} world=${C.gainWorld.toFixed(2)}`);
}
if (D) {
  check('D 点面板五角星 ⇒ 镜头平面生效', D.frame === true && D.frameDist > 0, `frameDist=${D.frameDist}`);
  check('D 点面板五角星 ⇒ 屏幕上成星（gain_screen ≥ 3）', D.gainScreen >= 3, `gain=${D.gainScreen.toFixed(2)}`);
  check('D 自洽性：用策略自带 frame 投影必定成星（gain_frame ≥ 3）⇒ 算法没错',
    D.gainFrame >= 3, `gain=${D.gainFrame.toFixed(2)}`);
}
if (E) {
  check('E 转过镜头再点五角星 ⇒ 屏幕上仍成星（gain_screen ≥ 3）', E.gainScreen >= 3, `gain=${E.gainScreen.toFixed(2)}`);
  if (E.fresh) {
    check('E frame 与当前镜头同帧（相机位移 < 1e-3 且基向量 dot ≈ 1）',
      E.fresh.dCam < 1e-3 && Math.abs(E.fresh.dotRight - 1) < 1e-3 && Math.abs(E.fresh.dotUp - 1) < 1e-3,
      `dCam=${E.fresh.dCam.toFixed(4)} dotR=${E.fresh.dotRight.toFixed(4)} dotU=${E.fresh.dotUp.toFixed(4)}`);
  }
}

console.log(`\n${fail === 0 ? '✅ 全部通过' : `❌ ${fail} 项未通过`}`);
await browser.close();
process.exit(fail === 0 ? 0 : 1);
