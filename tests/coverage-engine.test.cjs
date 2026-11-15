/*
 * coverage-engine.test.cjs — 前端算法 vs 后端 cv2/skimage 数值对照验证
 * 运行：node tests/coverage-engine.test.cjs
 * 前置：tests/ssim_reference.py 已生成 fixtures/
 */
const path = require('path');
const fs = require('fs');

// 项目根 package.json 为 type:module，.js 在 node 下被当作 ESM，module.exports 不生效。
// 用沙箱以 CJS 方式加载（浏览器侧仍是经典 <script>，不受影响）。
function loadEngine(p) {
  const code = fs.readFileSync(p, 'utf8');
  const m = { exports: {} };
  const w = {};
  // 注意：不要把 document 作为形参传入，否则会遮蔽全局 document，
  // 导致回归探针（模拟 canvas）注入的 global.document 不生效。
  const f = new Function('module', 'window',
    code + '\nreturn (typeof module!=="undefined"&&module.exports)?module.exports:null;');
  return f(m, w) || m.exports;
}
const { CoverageEngine, laplacianVarOf, ssimGaussian, AW, AH } =
  loadEngine(path.resolve(__dirname, '../mobile-apps/capacitor-app/www/coverage-engine.js'));

const fx = path.join(__dirname, 'fixtures');
const frames = JSON.parse(fs.readFileSync(path.join(fx, 'ssim_frames.json'), 'utf8'));
const ref = JSON.parse(fs.readFileSync(path.join(fx, 'ssim_ref.json'), 'utf8'));

const toF = (arr) => {
  const flat = Array.isArray(arr[0]) ? arr.flat(2) : arr;  // 兼容 120x160 嵌套
  const g = new Float32Array(AW * AH);
  for (let i = 0; i < g.length; i++) g[i] = flat[i];
  return g;
};

let fails = 0;
function check(name, got, exp, tol) {
  const ok = Math.abs(got - exp) <= tol;
  if (!ok) fails++;
  console.log((ok ? 'PASS' : 'FAIL'), name, 'got=', got.toFixed(4), 'exp=', exp.toFixed(4), 'tol=', tol);
}

// ── 拉普拉斯方差（对齐 cv2）──
const orbit = frames.orbit.map(toF);
ref.orbit.forEach((r, k) => check('lap orbit#' + k, laplacianVarOf(orbit[k], AW, AH), r.lap, Math.max(5, r.lap * 0.06)));
check('lap orbit0', laplacianVarOf(orbit[0], AW, AH), ref.orbit0Lap, Math.max(5, ref.orbit0Lap * 0.06));
check('lap blurred', laplacianVarOf(toF(frames.blurred), AW, AH), ref.blurredLap, Math.max(5, ref.blurredLap * 0.06));

// ── 高斯窗 SSIM（对齐 skimage）──
ref.orbit.forEach((r, k) => check('ssim orbit#' + k, ssimGaussian(orbit[k], orbit[k + 1], AW, AH), r.ssim, 0.03));
const sym = frames.sym.map(toF);
ref.sym.forEach((r, k) => check('ssim sym#' + k, ssimGaussian(sym[k], sym[k + 1], AW, AH), r.ssim, 0.02));

// ── 功能性：纯旋转(sym 连续相同) → moved=false（对齐后端 ssim<0.92）──
const e1 = new CoverageEngine(); e1.processGray(sym[0]);
check('pure-rotation moved=false', e1.processGray(sym[1]).moved ? 1 : 0, 0, 0);
// 位移(pan 大色块平移) → moved=true
const pan = frames.pan.map(toF);
const e2 = new CoverageEngine(); e2.processGray(pan[0]);
check('pan moved=true', e2.processGray(pan[1]).moved ? 1 : 0, 1, 0);
ref.pan.forEach((r, k) => check('ssim pan#' + k, ssimGaussian(pan[k], pan[k + 1], AW, AH), r.ssim, 0.03));

// ── 覆盖度逻辑 ──
// 覆盖度语义：只给方向 = 仅"走过"，合格覆盖必须由有效帧驱动（规范 §5.2.4）
const e3 = new CoverageEngine();
for (let a = 0; a < 360; a += 30) e3.onOrientation({ alpha: a, beta: 45, gamma: 0 });
check('走过 12 方位(azimuthSeenCount)', e3.azimuthSeenCount(), 12, 0);
check('未处理帧则合格为 0(azimuthCount)', e3.azimuthCount(), 0, 0);
check('azimuthSeenPct=100', e3.azimuthSeenPct(), 100, 0);

// ── 规范 §5.2.4：只有「清晰 且 有位移」的帧才计入有效覆盖 ──
// 若陀螺仪一到方位就记覆盖，糊着走完一圈也会"达标"，后端却把模糊帧全剔除 → 击穿唯一 KPI
(function () {
  const mk = () => { const e = new CoverageEngine(); return e; };

  // 场景 A：走过 12 个方位，但每帧都"模糊且没位移" → 合格角度必须为 0
  const eA = mk();
  const blurStill = new Float32Array(AW * AH); blurStill.fill(128);   // 纯色 → 方差 0（模糊）且 SSIM=1（无位移）
  for (let a = 0; a < 360; a += 30) { eA.onOrientation({ alpha: a, beta: 45, gamma: 0 }); eA.processGray(blurStill); }
  check('走过不计合格(azimuthCount=0)', eA.azimuthCount(), 0, 0);
  check('走过仍记方位(azimuthSeenCount=12)', eA.azimuthSeenCount(), 12, 0);

  // 场景 B：走过 12 个方位，每帧"清晰且有位移"（交替 pan 帧）→ 合格角度应累计
  const eB = mk();
  const f0 = toF(frames.pan[0]), f1 = toF(frames.pan[1]);
  for (let a = 0; a < 360; a += 30) {
    eB.onOrientation({ alpha: a, beta: 45, gamma: 0 });
    eB.processGray(a % 60 === 0 ? f0 : f1);   // 交替 → 相邻帧有位移；pan 帧清晰
  }
  check('合格帧计入(azimuthCount>0)', eB.azimuthCount() > 0 ? 1 : 0, 1, 0);
  check('有效帧计数>0', eB.validFrameCount() > 0 ? 1 : 0, 1, 0);
  check('missingAzimuths=未合格方位', eB.missingAzimuths().length, 12 - eB.azimuthCount(), 0);
})();

// ── 回归探针：图像源路径下 prev 缓冲不得被复用缓冲覆写 ──
// （若 prev 直接指向复用的 this.gray，下一帧原地覆写 → SSIM 恒为 1 → 防纯旋转失效）
(function () {
  let tick = 0;
  global.document = {
    createElement() {
      return { width: 0, height: 0, getContext() {
        return { drawImage() {}, getImageData() {
          tick++;
          const d = new Uint8ClampedArray(AW * AH * 4);
          const v = tick % 2 ? 255 : 0;              // 交替全白/全黑，模拟画面剧变
          for (let i = 0; i < d.length; i += 4) { d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255; }
          return { data: d };
        } };
      } };
    }
  };
  const e = new CoverageEngine();
  e.processFrame({});            // 第 1 帧（白）
  const r = e.processFrame({});  // 第 2 帧（黑）
  check('图像源路径 prev 未被覆写(moved=true)', r.moved ? 1 : 0, 1, 0);
  delete global.document;
})();

// ── 优化② 分级覆盖 + 优化④ 视觉融合 + 优化③ 轨迹：新增字段与累积语义 ──
(function () {
  // 轨迹记录：按走过格子（去重）入队，回到已访问格也算"又访问过"，仍入队
  const eP = new CoverageEngine();
  eP.onOrientation({ alpha: 0, beta: 45, gamma: 0 });
  eP.onOrientation({ alpha: 30, beta: 45, gamma: 0 });
  eP.onOrientation({ alpha: 0, beta: 45, gamma: 0 });
  check('trajectory path 记录访问序列(0→30→0)', eP.path.length, 3, 0);

  // 视觉融合：帧间陀螺仪角差大（>8°）→ gyroMoved=true（纯色帧视觉无位移，用于区分低纹理/纯旋转）
  const eG = new CoverageEngine();
  eG.onOrientation({ alpha: 0, beta: 45, gamma: 0 });
  eG.onOrientation({ alpha: 40, beta: 45, gamma: 0 });   // 40° 角差
  const flat = new Float32Array(AW * AH); flat.fill(128);
  const rg = eG.processGray(flat);
  check('gyroMoved 触发(大角差)', rg.gyroMoved ? 1 : 0, 1, 0);
  check('gyroMoved 字段为布尔', typeof rg.gyroMoved === 'boolean' ? 1 : 0, 1, 0);

  // 分级覆盖不变量：任意有位移帧靠累积(≥1)才计覆盖；软位移(+0.4)需 ≥3 帧
  const eW = new CoverageEngine();
  eW.onOrientation({ alpha: 0, beta: 45, gamma: 0 });
  const base = new Float32Array(AW * AH);
  for (let i = 0; i < base.length; i++) base[i] = (i % 160) * 1.2;          // 横向渐变
  eW.processGray(base);
  const weak = new Float32Array(AW * AH);
  for (let i = 0; i < weak.length; i++) weak[i] = ((i + 12) % 160) * 1.2;     // 平移 12px → 软位移
  let lastWeak = null;
  for (let n = 0; n < 3 && eW.azimuthCount() === 0; n++) lastWeak = eW.processGray(weak);
  check('软位移需累积才覆盖(≤3帧内达标)', eW.azimuthCount() > 0 ? 1 : 0, 1, 0);
  check('weakMoved 字段为布尔', typeof (lastWeak && lastWeak.weakMoved) === 'boolean' ? 1 : 0, 1, 0);
})();

console.log(fails === 0 ? '\n✅ ALL PASS — 前端算法与后端 cv2/skimage 数值一致' : '\n❌ ' + fails + ' FAIL');
process.exit(fails === 0 ? 0 : 1);
