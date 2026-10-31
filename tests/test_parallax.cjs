/*
 * 平移视差检测单元验证：区分「轨道绕拍（好素材）」与「原地转圈（纯旋转，无基线，SfM 必败）」。
 * SSIM 与陀螺仪都无法区分两者（画面都在变、相机都在转），唯一判据是块匹配视差的空间一致性。
 * 本测试用合成帧构造四种真实场景，断言引擎判定与计分行为正确。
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

// 非周期确定性纹理（32 位哈希，避免周期纹理导致块匹配锁错周期峰）
function h32(x, y, seed) {
  let n = (x * 374761393 + y * 668265263 + seed * 974711) | 0;
  n = ((n ^ (n >>> 13)) * 1274126177) | 0;
  return ((n ^ (n >>> 16)) >>> 0);
}
// 全景扫帧：整幅纹理水平循环移 shift（模拟原地转圈——全画面等速平移）
function panoFrame(shift, seed) {
  const f = new Float32Array(AW * AH);
  for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++) {
    const xs = ((x - shift) % AW + AW) % AW;
    f[y * AW + x] = 30 + h32(xs, y, seed) % 200;
  }
  return f;
}
// 轨道帧：背景纹理水平移 shift（背景滑过），中心 56×56 物体区保持不动（相机对准物体）
function orbitFrame(shift, seed) {
  const f = panoFrame(shift, seed);
  const r = 28, cx0 = 80, cy0 = 60;
  for (let y = cy0 - r; y < cy0 + r; y++) for (let x = cx0 - r; x < cx0 + r; x++) {
    f[y * AW + x] = 190 + h32(x, y, seed + 7) % 80;   // 物体：高纹理(方差≈533>confTh)但不随背景移位
  }
  return f;
}
// 弱纹理帧（低对比噪声，块方差 < confTh → 匹配不可靠）
function flatFrame(seed) {
  const f = new Float32Array(AW * AH);
  for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++) f[y * AW + x] = 128 + h32(x, y, seed) % 11 - 5;
  return f;
}
function step(e, alpha, frame) { e.onOrientation({ alpha: alpha, beta: 45 }); return e.processGray(frame); }

console.log('=== A) 原地转圈：全画面等速扫过(纹理整体移10px) + 陀螺仪10°/帧 ===');
{
  const e = new CoverageEngine(); e.onOrientation({ alpha: 0, beta: 45 });
  step(e, 0, panoFrame(0, 1));
  const r = step(e, 10, panoFrame(10, 1));
  console.log('     ssim=' + r.ssim.toFixed(3) + ' divergence=' + r.parallaxDivergence + ' pureRot=' + r.pureRot);
  ok('画面在变(visualStill=false)', r.visualStill === false);
  ok('视差发散度≈0（全画面等速）', r.parallaxDivergence !== null && r.parallaxDivergence < STD.parallaxDivTh, 'div=' + r.parallaxDivergence);
  ok('判为原地转圈(pureRot)', r.pureRot === true);
  ok('不计覆盖分（纯旋转无基线）', e.cellScore[0 * STD.elBins + 1] === 0);
  ok('原地转圈计数 +1', e.pureRotCount_ === 1);
}

console.log('=== B) 轨道绕拍：背景滑过12px、中心物体锁定(位移0) + 陀螺仪10°/帧 ===');
{
  const e = new CoverageEngine(); e.onOrientation({ alpha: 0, beta: 45 });
  step(e, 0, orbitFrame(0, 1));
  const r = step(e, 10, orbitFrame(12, 1));
  console.log('     divergence=' + r.parallaxDivergence + ' pureRot=' + r.pureRot);
  ok('视差发散度大（中心0 vs 边缘12）', r.parallaxDivergence !== null && r.parallaxDivergence >= STD.parallaxDivTh, 'div=' + r.parallaxDivergence);
  ok('不判为原地转圈', r.pureRot === false);
  ok('正常计分（有平移视差）', e.cellScore[0 * STD.elBins + 1] >= 1);
  ok('有效帧计数 +1', e.validFrames === 1);
}

console.log('=== C) 低纹理场：块方差过低 → 匹配不可靠 → 不拦截（陀螺仪兜底计半分）===');
{
  const e = new CoverageEngine(); e.onOrientation({ alpha: 0, beta: 45 });
  step(e, 0, flatFrame(1));
  const r = step(e, 10, flatFrame(1));
  console.log('     divergence=' + r.parallaxDivergence + ' weakMoved=' + r.weakMoved);
  ok('视差未判定(divergence=null)', r.parallaxDivergence === null);
  ok('不判为原地转圈（宁可漏拦）', r.pureRot === false);
  ok('按陀螺仪兜底计半分', Math.abs(e.cellScore[0 * STD.elBins + 1] - 0.5) < 1e-6);
}

console.log('=== D) 物体转/镜头未绕行：相机静止(0°)但画面在变 → turntable，不计分 ===');
{
  const e = new CoverageEngine(); e.onOrientation({ alpha: 0, beta: 45 });
  step(e, 0, orbitFrame(0, 1));
  const r = e.processGray(orbitFrame(0, 2));   // 相机没动（同 alpha），中心物体换了内容（模拟物体旋转）
  console.log('     ssim=' + r.ssim.toFixed(3) + ' turntable=' + r.turntable + ' gyroDelta=' + r.gyroDelta);
  ok('相机静止但画面在变 → turntable', r.turntable === true);
  ok('不计覆盖分（方位分箱失义）', e.cellScore[0 * STD.elBins + 1] === 0);
  ok('物体转计数 +1', e.turntableCount_ === 1);
}

console.log('=== E) 回归：平地静止 + 同帧 → 仍不受影响 ===');
{
  const e = new CoverageEngine(); e.onOrientation({ alpha: 0, beta: 45 });
  const f = orbitFrame(0, 1);
  e.processGray(f);
  const r = e.processGray(f);   // 无陀螺仪变化、同帧
  ok('真静止不计分', r.moved === false && e.cellScore[0 * STD.elBins + 1] === 0);
  ok('不误判 pureRot/turntable', r.pureRot === false && r.turntable === false);
}

console.log('=== G) 垂直纯旋转：全画面等速垂直扫(纹理整体移10px行) + 陀螺仪10°/帧 ===');
{
  function vpano(shift, seed) {
    const f = new Float32Array(AW * AH);
    for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++) {
      const ys = ((y - shift) % AH + AH) % AH;
      f[y * AW + x] = 30 + h32(x, ys, seed) % 200;
    }
    return f;
  }
  const e = new CoverageEngine(); e.onOrientation({ alpha: 0, beta: 45 });
  step(e, 0, vpano(0, 1));
  const r = step(e, 10, vpano(10, 1));
  console.log('     divergence=' + r.parallaxDivergence + ' pureRot=' + r.pureRot);
  ok('垂直匹配正确（divergence≈0，验证 prow 修复）', r.parallaxDivergence === 0, 'div=' + r.parallaxDivergence);
  ok('判为原地转圈（垂直纯旋转同样无基线）', r.pureRot === true);
  ok('不计覆盖分', e.cellScore[0 * STD.elBins + 1] === 0);
}

console.log('=== H) 俯仰绕拍（垂直视差）：背景垂直移12px、中心物体锁定 → 应计分 ===');
{
  function vorbit(shift, seed) {
    const f = vpanoLocal(shift, seed);
    const r = 28, cx0 = 80, cy0 = 60;
    for (let y = cy0 - r; y < cy0 + r; y++) for (let x = cx0 - r; x < cx0 + r; x++) {
      f[y * AW + x] = 190 + h32(x, y, seed + 7) % 80;
    }
    return f;
    function vpanoLocal(sh, sd) {
      const f = new Float32Array(AW * AH);
      for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++) {
        const ys = ((y - sh) % AH + AH) % AH;
        f[y * AW + x] = 30 + h32(x, ys, sd) % 200;
      }
      return f;
    }
  }
  const e = new CoverageEngine(); e.onOrientation({ alpha: 0, beta: 45 });
  step(e, 0, vorbit(0, 1));
  const r = step(e, 10, vorbit(12, 1));
  console.log('     divergence=' + r.parallaxDivergence + ' pureRot=' + r.pureRot);
  ok('垂直视差被检测（divergence=12）', r.parallaxDivergence === 12, 'div=' + r.parallaxDivergence);
  ok('正常计分（俯仰绕拍不误拦）', e.cellScore[0 * STD.elBins + 1] >= 1);
}

console.log('=== I) 无陀螺仪守卫：无传感器数据 + 画面在变 → 不误标 turntable ===');
{
  const e = new CoverageEngine();          // 从不调用 onOrientation → hasOrientation()=false
  const f0 = orbitFrame(0, 1), f1 = orbitFrame(0, 2);
  e.processGray(f0);
  const r = e.processGray(f1);             // 相机数据缺失但画面变了
  console.log('     turntable=' + r.turntable + ' gyroDelta=' + r.gyroDelta);
  ok('不误标 turntable（无陀螺仪不能断言相机静止）', r.turntable === false);
}

console.log('=== F) reset 清零新计数器 ===');
{
  const e = new CoverageEngine(); e.onOrientation({ alpha: 0, beta: 45 });
  step(e, 0, panoFrame(0, 1)); step(e, 10, panoFrame(10, 1));   // 一次原地转圈
  e.reset();
  ok('pureRotCount_/turntableCount_ 归零', e.pureRotCount_ === 0 && e.turntableCount_ === 0);
}

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
