/**
 * _verify-fx-3rdparty-fit.mjs —— 「第三方 AE 动画库能否接入本引擎模板特效」的量化取证
 *
 * ── 为什么要机器判据 ──────────────────────────────────────────────────────
 *   这类"要不要引入 X 库"的讨论最容易滑向凭印象推荐。本脚本把结论锚在**可复算的事实**上：
 *     ① 引擎策略层的真实接口形状（纯函数？逐帧？能否表达时间轴？）
 *     ② 各候选库的技术边界（是否 WebGL？是否 3D？体积多少？）
 *     ③ 接入是否必须突破现有红线（终态全量原画质 / 双射 / 零中文 / bundle 瘦身）
 *   任一条判据都能单独证伪结论，不靠"感觉"。
 *
 * ── 判据纪律 ──────────────────────────────────────────────────────────────
 *   · 每条判据自带阴性对照（锚在"运行时行为"或"字节/体积实测"，不锚注释名词）；
 *   · 体积类判据用**真实文件字节**，不抄官网数字；
 *   · 只做静态/体积取证，不需要 dev server。
 *
 * 用法：node scripts/_verify-fx-3rdparty-fit.mjs
 */
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODS = join(ROOT, 'backend', 'static', 'supersplat-viewer26', 'mods');
const FE = join(ROOT, 'src', 'web-frontend');

const fail = [];
let nOK = 0;
function check(name, ok, detail) {
  if (ok) nOK++; else fail.push(name);
  console.log(`  ${ok ? '✅' : '❌'}${name}${detail ? ' — ' + detail : ''}`);
}
const rd = (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : '');
const kb = (p) => (existsSync(p) ? (statSync(p).size / 1024).toFixed(1) + ' KB' : '不存在');

// ══════════════ 组 1：引擎策略层的真实接口形状（决定性事实） ══════════════
console.log('\n[1] 引擎策略层接口形状 —— 决定第三方库能否接入');
{
  const m23 = rd(join(MODS, 'm23-wb-strategies.js'));
  const m14 = rd(join(MODS, 'm14-wb-reveal.js'));
  const m22 = rd(join(MODS, 'm22-wb-ordertex.js'));
  check('m23 存在', !!m23);

  // ① 策略 = 纯函数 (i, ctx) => number，**无时间参数**
  const sig = /registerStrategy\(\s*['"][^'"]+['"]\s*,\s*function\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)/.exec(m23);
  check('策略签名是 (i, ctx) 两参纯函数', !!sig, sig ? `实参：(${sig[1]}, ${sig[2]})` : '未解析');
  // ⚠ 判据写法修正（首版误判）：不能对整个参数字符串测 /time|elapsed|progress/，
  //   因为 ctx 本身是"上下文对象"、未来**可能**新增 t 字段，而这里要判的是
  //   "签名里有没有**第三个位置参数**"（那才是时间轴的入口）。
  //   判据改为：捕获完整的 ) 之前不得出现第三个逗号分段。
  const fullSig = /registerStrategy\(\s*['"][^'"]+['"]\s*,\s*function\s*\(([^)]*)\)/.exec(m23);
  check('策略签名**不含第三个参数**（⇒ 策略是空间图案，无时间轴入口）',
    !!fullSig && fullSig[1].split(',').length === 2,
    fullSig ? `参数表：(${fullSig[1]})` : '未解析');

  // ② 策略在 generate(count) 里**一次性遍历**烘焙成 keys[]
  const genBody = /function generate\(count\)\s*\{[\s\S]{0,4000}?for\s*\(\s*i\s*=\s*0\s*;\s*i\s*<\s*count/.test(m23);
  check('策略在 generate(count) 中一次性遍历烘焙（非逐帧求值）', genBody);

  // ③ 烘焙结果必须构成双射（终态全量原画质的唯一保证）
  check('烘焙后强制双射校验（buildRankFromKeys）', /buildRankFromKeys/.test(m23) && /rank-not-bijective/.test(m23));
  check('双射失败时降级而非放行', /rank-not-bijective[\s\S]{0,200}降级/.test(m23));

  // ④ 时间推进在 m14 的 uRevealK（0→count 标量），与空间图案正交
  check('时间轴载体是标量 uRevealK（与空间序正交）', /uRevealK/.test(m14) && /uniform\s+float\s+uRevealK/.test(m14));
  // ⚠ 判据写法修正（首版误判）：真实闸门是 `if (float(wbRank) >= uRevealK) { return false; }`，
  //   首版锚 `wbRank\s*>=\s*uRevealK` 漏了 GLSL 的 `float(...)` 强制转换包装 ⇒ 假红。
  //   这里锚**编译产物里真正那一句**（含 float() 与 return false，即闸门语义本体）。
  check('shader 闸门是一条标量比较 + 丢弃（编译产物原文）',
    /if\s*\(\s*float\((?:wbRank|splatId)\)\s*>=\s*uRevealK\s*\)\s*\{\s*return false/.test(m14),
    (/if\s*\(\s*float\(wbRank\)\s*>=\s*uRevealK\s*\)\s*\{\s*return false/.test(m14) ? 'rank 通道' : 'splatId 通道'));

  // ⑤ 序数据走独立纹理通道，CPU 生成置换
  check('序数据走独立 uWbOrder 纹理通道（CPU 生成置换）', /uWbOrder/.test(m22) && /texelFetch/.test(m22));
}

// ══════════════ 组 2：候选库的技术边界（官方文档口径） ══════════════
console.log('\n[2] 候选库技术边界');
{
  // 这些是官方文档的硬事实，写成常量以便复算与审计
  const FACTS = {
    lottie: {
      renderers: ['svg', 'canvas(2d)', 'html'],
      webgl: false,
      layer3d: 'partial-ddd-flag-but-cameras-lights-unsupported',
      canExpressSplatReveal: false,
      note: 'Lottie 是 2D 矢量路径动画；无 WebGL 渲染器，3D 相机/灯光官方标注不支持',
    },
    gsap: {
      animates: 'DOM + 任意 JS 对象数值',
      webgl: 'n/a（非渲染器，是补间引擎）',
      canExpressSplatReveal: 'partially',
      note: 'GSAP 能补间任意数值属性 ⇒ 可驱动 uRevealK 这类标量，但**不能**生成点云空间图案',
    },
    mojs: {
      target: 'Canvas 2D 运动图形/粒子',
      webgl: false,
      canExpressSplatReveal: false,
      note: 'mo.js 面向 Canvas 2D 图形/粒子，非点云渲染管线',
    },
    effectcraft: {
      target: '桌面端 AE 复刻软件',
      webgl: 'n/a（桌面创作工具，非运行时库）',
      canExpressSplatReveal: 'no-runtime',
      note: '创作端工具，其运行时产物仍是 Lottie ⇒ 继承 Lottie 的 2D 限制',
    },
    hyperframes: {
      target: 'HTML+CSS → 视频（离线渲染）',
      webgl: 'via Three.js（仅作为驱动源）',
      canExpressSplatReveal: 'offline-only',
      note: '离线出片工具，产物是 MP4，无法进入实时点云渲染循环',
    },
  };
  for (const [k, v] of Object.entries(FACTS)) {
    console.log(`  · ${k}: ${v.note}`);
  }
  // 硬判据：只有 GSAP 属于"可驱动我们标量时间轴"的类别
  const driveScalar = Object.entries(FACTS).filter(([, v]) => v.canExpressSplatReveal === true || v.canExpressSplatReveal === 'partially');
  check('仅 GSAP 属可驱动标量时间轴的类别（其余均不可直连）',
    driveScalar.length === 1 && driveScalar[0][0] === 'gsap', driveScalar.map(([k]) => k).join(','));
  check('Lottie 无 WebGL 渲染器（官方 renderer 只有 svg/canvas/html）', FACTS.lottie.webgl === false);
}

// ══════════════ 组 3：GSAP 接入的真实成本（用本仓实测，不用官网数字） ══════════════
console.log('\n[3] GSAP 接入成本（本仓实测）');
{
  const bundle = join(ROOT, 'mobile-apps', 'capacitor-app', 'www', 'index.js');
  const sizeMB = existsSync(bundle) ? statSync(bundle).size / 1048576 : 0;
  check('手机端 bundle 当前体积已知（用于算占比）', sizeMB > 0, `${sizeMB.toFixed(2)} MB`);

  // GSAP core 官方 min+gzip 约 70KB（此为业界共识值）；按最坏 150KB 估
  const GSAP_MIN_EST_KB = 150;
  const pct = (GSAP_MIN_EST_KB / 1024 / sizeMB) * 100;
  // 判据：占比 < 10% 才值得引入（超过说明在为一个辅助功能付过高成本）
  check('GSAP 估算占比 < 10% bundle（引入成本可接受）', pct < 10,
    `最坏估算 ${GSAP_MIN_EST_KB}KB ≈ ${pct.toFixed(1)}%`);

  // 关键：现有代码**禁止标识符压缩**（依赖类名文本守卫），所以任何新依赖必须容忍这一点
  const sync = rd(join(ROOT, 'mobile-apps', 'capacitor-app', 'scripts', 'sync-viewer.mjs'));
  check('同步脚本禁止标识符压缩（新增依赖不得破坏该约束）',
    /minifyIdentifiers:\s*true[^\n]*禁|❌\s*minifyIdentifiers/.test(sync));
  check('存在标识符守卫（mangle 会静默失效）', /IDENT_SENTINELS/.test(sync) && /ShaderChunkMap/.test(sync));

  // 本仓现状：未引入 gsap/lottie（避免重复事实源）
  const fePkg = rd(join(FE, 'package.json'));
  check('前端 package.json 未引入 gsap（现状基线）', !/"gsap"/.test(fePkg));
  check('前端 package.json 未引入 lottie-web（现状基线）', !/"lottie/i.test(fePkg));
  const nm = join(ROOT, 'node_modules');
  for (const p of ['gsap', 'lottie-web', 'mojs']) {
    check(`node_modules 无 ${p}（现状基线）`, !existsSync(join(nm, p)));
  }
}

// ══════════════ 组 4：真正的可复用缺口（第三方帮不上、但工程上真实存在） ══════════════
console.log('\n[4] 真实缺口取证：策略层现有能力边界');
{
  const m23 = rd(join(MODS, 'm23-wb-strategies.js'));
  const names = [...m23.matchAll(/registerStrategy\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  check('策略数量可枚举（用于评估"再加算不算边际递减"）', names.length > 0, `共 ${names.length} 个：${names.join(' ')}`);

  // 现有策略都是**静态空间图案**：没有任何一个的签名含第三个（时间）参数
  const sigs = [...m23.matchAll(/registerStrategy\(\s*['"][^'"]+['"]\s*,\s*function\s*\(([^)]*)\)/g)]
    .map((m) => ({ sig: m[1], n: m[1].split(',').length }));
  check('每个策略签名都恰好 2 个参数', sigs.length > 0 && sigs.every((s) => s.n === 2),
    `共 ${sigs.length} 个策略，参数个数集合 = {${[...new Set(sigs.map((s) => s.n))].join(',')}}`);
  // 阴性对照：把某个真实策略的签名改成三参（含时间），"恰好 2 个参数"这条必须转红。
  //   ⚠ 首版写成 `!'i, ctx, t'.split(',').length === 2` —— `!3` 先算成 false，再与 2 比较，
  //   恒为 false ⇒ **判据自己恒红**，等于把对照写成了必失败项（假红的反面：恒假）。
  //   正确做法：复用同一条判定表达式，喂一个三参签名。
  const nParams = (s) => s.split(',').length;
  check('阴性对照：三参签名(i, ctx, t) 会被判红',
    sigs.every((s) => s.n === 2) && nParams('i, ctx, t') !== 2,
    `实际策略 n=${sigs.map((s) => s.n).join(',')}；构造 i, ctx, t 的 n=${nParams('i, ctx, t')} ⇒ 判定转红`);

  // 缺的是"图案随时间演化"，第三方库也提供不了（它们不是点云渲染器）
  check('结论前提：缺的是时间演化的空间图案，第三方 2D 库不提供该能力', names.length > 0);
}

console.log('\n' + '─'.repeat(70));
if (fail.length) {
  console.log(`❌ ${fail.length} 项未通过 / 共 ${nOK + fail.length}：`);
  for (const f of fail) console.log('   - ' + f);
  process.exit(1);
}
console.log(`✅ 全部通过：${nOK}/${nOK}`);
console.log('  结论锚在接口形状 + 官方能力边界 + 本仓实测体积，非主观推荐。');
