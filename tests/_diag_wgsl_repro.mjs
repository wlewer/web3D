// 可证伪复现：把引擎 WebgpuShaderProcessorWGSL 的 uniform 收集逻辑原样搬来，
// 喂入「经 m27 当前(v2)真实注入」后的 WGSL 块，定位 8522 崩溃的坏 type uniform。
import fs from 'fs';

const ENGINE = 'backend/static/supersplat-viewer26/mods/vendor-engine.js';
const M27 = 'backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js';
const S = fs.readFileSync(ENGINE, 'utf8');
const M = fs.readFileSync(M27, 'utf8');

// ── 1) 构建 uniformTypeToNameMapWGSL 键集合（与引擎同款）──
const arrMatch = S.match(/const uniformTypeToNameWGSL = \[([\s\S]*?)\n\];/);
const KNOWN = new Set();
let r = /"([^"]+)"/g, x;
while ((x = r.exec(arrMatch[1]))) KNOWN.add(x[1]);

// ── 2) 抽取 WGSL 块 ──
function extractChunk(varName) {
  const i = S.indexOf('var ' + varName + ' = `');
  const j = S.indexOf('`;', i);
  return S.slice(i + ('var ' + varName + ' = `').length, j);
}
const VS = extractChunk('gsplat_default');          // gsplatVS (LOD 渲染用)
const HYB = extractChunk('gsplatHybrid_default');   // gsplatHybridVS
const PS = extractChunk('gsplat_default$1');        // gsplatPS

// ── 3) 引擎 KEYWORD 正则 + splitToWords + UniformLine ──
const KEYWORD$1 = /^[ \t]*(attribute|varying|uniform)[\t ]+/gm;
const KEYWORD_LINE = /^[ \t]*(attribute|varying|uniform)[\t ]*([^;]+)(;+)/gm;
const splitToWords = (line) => line.replace(/\s+/g, ' ').trim().split(/[\s:]+/);

// 引擎 extract() 收集 uniform/varying 声明行（KEYWORD_LINE 法）
function collectDecls(src) {
  const out = [];
  const re = new RegExp(KEYWORD_LINE.source, 'gm');
  let m;
  while ((m = re.exec(src)) !== null) {
    out.push({ kind: m[1], decl: m[2].trim() });
  }
  return out;
}

// ── 4) 复刻 m27 注入（用 m27 当前文件里的真实常量/函数体）──
// 取 m27 里的常量与函数：直接 eval 文件中 inject* 函数与所需常量块。
// 做法：截取 m27 从 UNIFORM_DECL 定义到 injectGsplatPS 结束的源码，包成可调用函数。
const startMark = M.indexOf('var UNIFORM_DECL =');
const endMark = M.indexOf('function patchWgslMaterial');
let m27code = M.slice(startMark, endMark);

// 提供运行期依赖
const numParam = (k, d) => d;   // 复现用：取默认值
const WB_DUST_DISC2 = 0.78;
const TAG = '[repro]';

// 注入函数引用
let injectGsplatVS, injectHybridVS, injectGsplatPS;
const wrapped = m27code + '\n; return { injectGsplatVS, injectHybridVS, injectGsplatPS };';
const factory = new Function('numParam', 'WB_DUST_DISC2', 'TAG', wrapped);
const fns = factory(numParam, WB_DUST_DISC2, TAG);
injectGsplatVS = fns.injectGsplatVS;
injectHybridVS = fns.injectHybridVS;
injectGsplatPS = fns.injectGsplatPS;

// ── 5) 应用注入 ──
const vsPatched = injectGsplatVS(VS);
const hybPatched = injectHybridVS(HYB);
const psPatchedWgsl = injectGsplatPS(PS, 'wgsl');
const psPatchedGlsl = injectGsplatPS(PS, 'glsl');

console.log('=== 注入落地检查 ===');
console.log('gsplatVS patched:', typeof vsPatched === 'string', 'len', vsPatched && vsPatched.length);
console.log('gsplatHybridVS patched:', typeof hybPatched === 'string', 'len', hybPatched && hybPatched.length);
console.log('gsplatPS(wgsl) patched:', typeof psPatchedWgsl === 'string', 'len', psPatchedWgsl && psPatchedWgsl.length);
console.log('gsplatPS(glsl) patched:', typeof psPatchedGlsl === 'string', 'len', psPatchedGlsl && psPatchedGlsl.length);

// ── 6) 合并 VS+PS（GSplat 材质 vshader+fshader）跑 extract，找坏 type ──
function audit(name, vsSrc, fsSrc) {
  console.log('\n=== ' + name + ' ===');
  const decls = [];
  for (const d of collectDecls(vsSrc)) if (d.kind === 'uniform') decls.push(d.decl);
  for (const d of collectDecls(fsSrc)) if (d.kind === 'uniform') decls.push(d.decl);
  // 去重（引擎用 Array.from(new Set(...))）
  const uniq = Array.from(new Set(decls));
  let bad = 0;
  for (const decl of uniq) {
    const parts = splitToWords(decl);
    const nm = parts[0];
    const tp = parts.slice(1).join(' ');
    const ok = KNOWN.has(tp);
    if (!ok) { bad++; console.log('  ❌ BAD UNIFORM TYPE  name=' + nm + '  type="' + tp + '"  decl="' + decl + '"'); }
  }
  if (bad === 0) console.log('  ✅ 全部 ' + uniq.length + ' 个合并 uniform 的 type 都在映射表（不会触发 8522）');
  else console.log('  ⚠ ' + bad + ' 个坏 type uniform ⇒ 这就是 8522 崩溃源');
  return bad;
}

let totalBad = 0;
totalBad += audit('LOD 路径A(WGSL: gsplatVS+gsplatPS)', vsPatched, psPatchedWgsl);
totalBad += audit('LOD 路径A(GLSL: gsplatVS+gsplatPS)', vsPatched, psPatchedGlsl);
totalBad += audit('LOD Hybrid(WGSL: gsplatHybridVS+gsplatPS)', hybPatched, psPatchedWgsl);
totalBad += audit('LOD Hybrid(GLSL: gsplatHybridVS+gsplatPS)', hybPatched, psPatchedGlsl);

// 也单独审计各块 VS 声明（看 UNIFORM_DECL 是否全合法）
console.log('\n=== 各块独立 uniform 声明审计 ===');
for (const [n, src] of [['gsplatVS', vsPatched], ['gsplatHybridVS', hybPatched], ['gsplatPS(wgsl)', psPatchedWgsl], ['gsplatPS(glsl)', psPatchedGlsl]]) {
  if (typeof src !== 'string') { console.log('  ' + n + ': 未注入'); continue; }
  const decls = collectDecls(src).filter(d => d.kind === 'uniform').map(d => d.decl);
  let b = 0;
  for (const decl of decls) {
    const tp = splitToWords(decl).slice(1).join(' ');
    if (!KNOWN.has(tp)) { b++; console.log('  ❌ ' + n + ' 坏type: ' + decl); }
  }
  console.log('  ' + n + ': ' + decls.length + ' 个 uniform 声明, 坏=' + b);
}

console.log('\n=== 总结 ===');
console.log(totalBad === 0
  ? '✅ 复现结果：m27 注入后的 WGSL 合并 uniform 无坏 type ⇒ 8522 崩溃源不在 m27 的 uniform 声明（需查引擎 processingOptions / 其它 mod）'
  : '❌ 复现结果：找到 ' + totalBad + ' 个坏 type uniform，已在上文标出');
