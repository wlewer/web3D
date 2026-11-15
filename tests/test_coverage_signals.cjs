/*
 * 真实单元验证（非理论）：直接加载 coverage-engine，用合成帧 + 模拟陀螺仪旋转喂 processGray，
 * 断言三个新增信号（tooFast / expJump / lowCenterTex）与「陀螺仪为主、SSIM 兜底」的位移融合逻辑
 * 在正确条件下触发、且计分权重正确。引擎无 DOM 依赖（Node 下跳过画布，processGray(Float32Array)
 * 可直接调用）。
 * 注：本仓库有自定义模块加载器会改写 module.exports，故用 Module._compile 直接编译取真实导出。
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const code = fs.readFileSync(path.resolve(__dirname, '../mobile-apps/capacitor-app/www/coverage-engine.js'), 'utf8');
const mod = new Module('cov');
mod.filename = path.resolve(__dirname, '../mobile-apps/capacitor-app/www/coverage-engine.js');
mod.paths = Module._nodeModulePaths(path.resolve(__dirname, '../mobile-apps/capacitor-app/www'));
mod._compile(code, mod.filename);
const { CoverageEngine, AW, AH, STD } = mod.exports;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✔ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  ' + extra : '')); }
}

// 合成帧：AW×AH 灰度。checker=高通纹理背景(平移不变，SSIM 不降)；obj=物体(可带纹理)；
// flatCenter=把中心 50% 区域压成常数(模拟物体不在中央/中心无纹理)；add=整体亮度偏移(曝光突变)。
function makeFrame(opts) {
  opts = opts || {};
  const f = new Float32Array(AW * AH);
  if (opts.bg === 'checker') {
    for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++)
      f[y * AW + x] = ((Math.floor(x / 3) + Math.floor(y / 3)) % 2) ? 210 : 50;
  } else {
    f.fill(opts.bgVal == null ? 128 : opts.bgVal);
  }
  if (opts.obj) {
    const o = opts.obj, tex = (x, y) => (((x * 7 + y * 13) % 37) - 18);
    for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++) {
      const d = Math.hypot(x - o.cx, y - o.cy);
      if (d < o.r) f[y * AW + x] = o.tex ? (235 + tex(x, y)) : 235;
    }
  }
  if (opts.flatCenter) {
    for (let y = Math.floor(AH * 0.25); y < Math.floor(AH * 0.75); y++)
      for (let x = Math.floor(AW * 0.25); x < Math.floor(AW * 0.75); x++) f[y * AW + x] = 128;
  }
  if (opts.add) for (let i = 0; i < f.length; i++) f[i] = Math.min(255, f[i] + opts.add);
  return f;
}

// 模拟一帧：先喂陀螺仪(模拟旋转 alpha°)，再喂图像帧
function step(e, alpha, frame) {
  e.onOrientation({ alpha: alpha, beta: 45 });
  return e.processGray(frame);
}

console.log('=== 1) 健康绕拍(10°/帧 + 小幅平移)：应判 moved、非过快、计满分 ===');
{
  const e = new CoverageEngine();
  e.onOrientation({ alpha: 0, beta: 45 });
  const before = e.cellScore[0 * STD.elBins + 1];
  let r;
  r = step(e, 0, makeFrame({ bg: 'checker', obj: { cx: 80, cy: 60, r: 22, tex: true } }));
  r = step(e, 10, makeFrame({ bg: 'checker', obj: { cx: 95, cy: 60, r: 22, tex: true } })); // 平移 15px + 转 10°
  console.log('     ssim=' + r.ssim.toFixed(3) + ' gyroDelta=' + r.gyroDelta + ' moved=' + r.moved + ' tooFast=' + r.tooFast + ' fullMoved=' + r.fullMoved);
  ok('帧间有真实位移(moved)', r.moved === true);
  ok('未触发 tooFast（健康节奏）', r.tooFast === false);
  ok('判为有效位移(满或弱)', r.fullMoved === true || r.weakMoved === true);
  ok('计入覆盖分(≥0.5)', (e.cellScore[0 * STD.elBins + 1] - before) >= 0.5);
  ok('有效帧计数 +1', e.validFrames === 1);
}

console.log('=== 2) 过快绕拍(40°/帧)：陀螺仪判过快、不计覆盖分 ===');
{
  const e = new CoverageEngine();
  e.onOrientation({ alpha: 0, beta: 45 });
  const before = e.cellScore[0 * STD.elBins + 1];
  const r = step(e, 40, makeFrame({ bg: 'checker', obj: { cx: 120, cy: 60, r: 22, tex: true } })); // 转 40°
  console.log('     gyroDelta=' + r.gyroDelta + ' tooFast=' + r.tooFast + ' moved=' + r.moved);
  ok('陀螺仪角差 > gyroFastStep 触发 tooFast', r.tooFast === true, 'delta=' + r.gyroDelta);
  ok('过快帧不计覆盖分', Math.abs(e.cellScore[0 * STD.elBins + 1] - before) < 1e-6);
  ok('过快计数 +1', e.tooFastCount_ === 1);
}

console.log('=== 3) 关键修复：纹理墙/无特征场景(SSIM 平移不变)但真实旋转 ===');
console.log('    （旧逻辑：SSIM 恒高→判静止→0 有效帧；新逻辑：陀螺仪确认位移→计入）');
{
  const e = new CoverageEngine();
  e.onOrientation({ alpha: 0, beta: 45 });
  const r0 = step(e, 0, makeFrame({ bg: 'checker' }));                 // 纯棋盘背景(无物体)
  const r1 = step(e, 10, makeFrame({ bg: 'checker' }));                // 旋转 10°，内容 SSIM 几乎不变
  console.log('     ssim=' + r1.ssim.toFixed(3) + ' visualStill=' + r1.visualStill + ' gyroMoved=' + r1.gyroMoved + ' moved=' + r1.moved + ' weakMoved=' + r1.weakMoved);
  ok('SSIM 仍高(平移不变场景，验证旧逻辑会失效)', r1.ssim > STD.ssimThreshold, 'ssim=' + r1.ssim.toFixed(3));
  ok('但陀螺仪确认位移→moved=true（修复生效）', r1.moved === true);
  ok('判为弱位移(仅陀螺仪确认、视觉不变)→ 半分', r1.weakMoved === true);
  ok('仍计入覆盖分(半分 0.5)', Math.abs(e.cellScore[0 * STD.elBins + 1] - 0.5) < 1e-6);
}

console.log('=== 4) 真静止：无旋转 + 同帧 → moved=false、trulyStill=true ===');
{
  const e = new CoverageEngine();
  e.onOrientation({ alpha: 0, beta: 45 });
  const r0 = e.processGray(makeFrame({ bg: 'checker', obj: { cx: 80, cy: 60, r: 22 } }));
  const r1 = e.processGray(makeFrame({ bg: 'checker', obj: { cx: 80, cy: 60, r: 22 } })); // 同帧、无陀螺仪变化
  console.log('     ssim=' + r1.ssim.toFixed(3) + ' moved=' + r1.moved + ' trulyStill=' + r1.trulyStill);
  ok('无位移(moved=false)', r1.moved === false);
  ok('判为真静止(trulyStill)', r1.trulyStill === true);
  ok('无效帧、覆盖分不变', e.validFrames === 0 && e.cellScore[0 * STD.elBins + 1] === 0);
}

console.log('=== 5) 曝光突变：同构图整体亮度跳变应触发 expJump ===');
{
  const e = new CoverageEngine();
  e.onOrientation({ alpha: 0, beta: 45 });
  e.processGray(makeFrame({ bg: 'checker', obj: { cx: 80, cy: 60, r: 22 } }));   // 建立亮度基线
  const r = step(e, 10, makeFrame({ bg: 'checker', obj: { cx: 95, cy: 60, r: 22 }, add: 70 })); // +70 亮度
  console.log('     lum=' + r.lum.toFixed(0) + ' expJump=' + r.expJump);
  ok('触发 expJump（亮度跳变 > ' + STD.expJumpTh + '）', r.expJump === true);
  ok('曝光突变计数 +1', e.expJumpCount_ === 1);
}

console.log('=== 6) 中心缺纹理：四周清晰但中心压平 → lowCenterTex ===');
{
  const eN = new CoverageEngine(); eN.onOrientation({ alpha: 0, beta: 45 });
  const rN = eN.processGray(makeFrame({ bg: 'checker', obj: { cx: 80, cy: 60, r: 22, tex: true } }));
  ok('正常帧(中心有带纹物体)不触发 lowCenterTex', rN.lowCenterTex === false, 'centerLap=' + Math.round(rN.centerLaplacian));
  const eF = new CoverageEngine(); eF.onOrientation({ alpha: 0, beta: 45 });
  const rF = eF.processGray(makeFrame({ bg: 'checker', flatCenter: true })); // 四周纹理、中心常数
  console.log('     centerLap=' + Math.round(rF.centerLaplacian) + ' lap=' + Math.round(rF.laplacian) + ' sharp=' + rF.sharp + ' lowCenterTex=' + rF.lowCenterTex);
  ok('整体仍清晰(sharp)', rF.sharp === true);
  ok('触发 lowCenterTex（中心缺纹理）', rF.lowCenterTex === true);
  ok('中心缺纹理计数 +1', eF.lowCenterCount_ === 1);
}

console.log('=== 7) reset 后计数器与覆盖分归零 ===');
{
  const e = new CoverageEngine(); e.onOrientation({ alpha: 0, beta: 45 });
  step(e, 10, makeFrame({ bg: 'checker', obj: { cx: 95, cy: 60, r: 22, tex: true } }));      // 过快? 否
  const e2 = new CoverageEngine(); e2.onOrientation({ alpha: 0, beta: 45 });
  e2.processGray(makeFrame({ bg: 'checker', flatCenter: true }));                               // 中心缺纹理
  e.reset();
  ok('reset 后 tooFastCount_=0', e.tooFastCount_ === 0);
  ok('reset 后 lowCenterCount_=0', e.lowCenterCount_ === 0);
  ok('reset 后 expJumpCount_=0', e.expJumpCount_ === 0);
  ok('reset 后 cellScore 归零', e.cellScore[0 * STD.elBins + 1] === 0 && e.validFrames === 0);
}

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
