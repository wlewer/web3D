/**
 * _static-check-lod-wgsl-inject.mjs —— m27 WGSL 注入「离线彩排」
 * ---------------------------------------------------------------------------------------------
 * 目的：在没有真机/浏览器的情况下，先静态证明 m27 的三处源串补丁能在引擎真实的
 *       `gsplatHybrid_default` 源串上成功落地（锚点存在且唯一），并给出产物体检：
 *         ① 三处标记均出现在产物里（闸门 / 尘埃收细 / 色调）
 *         ② 括号配平（WGSL 编译失败的头号来源）
 *         ③ uniform 声明不重复（重复声明 = 编译失败）
 * 用法：node tests/_static-check-lod-wgsl-inject.mjs
 */
import { readFileSync } from 'node:fs';

const ENGINE = 'backend/static/supersplat-viewer26/mods/vendor-engine.js';
const MOD = 'backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js';

const engineSrc = readFileSync(ENGINE, 'utf8');
const modSrc = readFileSync(MOD, 'utf8');

let fail = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) fail++;
  return ok;
};

/** 从 mod 源里抽出三段注入文本（与运行时同源，避免"改了 mod 忘了改检查"） */
function grabBlock(startMarker, endMarker) {
  const s = modSrc.indexOf(startMarker);
  if (s === -1) return null;
  const e = modSrc.indexOf(endMarker, s);
  if (e === -1) return null;
  return modSrc.slice(s, e);
}

// ── 取出 UNIFORM_DECL / GATE_SRC / DUST_REPL / COLOR_SRC 的模板数组文本 ──
function extractArrayLiteral(varName) {
  const key = 'var ' + varName + ' = [';
  const s = modSrc.indexOf(key);
  if (s === -1) return null;
  const e = modSrc.indexOf("].join(", s);
  if (e === -1) return null;
  const body = modSrc.slice(s + key.length, e);
  // 用 Function 安全求值（内容是我们自己写的字符串字面量数组）
  try {
    // eslint-disable-next-line no-new-func
    return Function('return [' + body + '];')();
  } catch (err) {
    return null;
  }
}

const UNIFORM_DECL = (extractArrayLiteral('UNIFORM_DECL') || []).join('\n');
const GATE_SRC = (extractArrayLiteral('GATE_SRC') || []).join('\n');
const DUST_REPL = (extractArrayLiteral('DUST_REPL') || []).join('\n\t');
const COLOR_SRC = (extractArrayLiteral('COLOR_SRC') || []).join('\n');

/**
 * ★ 从 mod 源码里**原样抽出** COLOR_ANCHOR_RE 字面量再编译成 RegExp。
 *   这样静态检查与运行时用的是同一个模式 ⇒ 杜绝「改了 mod 忘了改检查」的漂移
 *   （本项目已因这类漂移踩过「注入静默跳过」的坑）。
 */
function extractColorAnchorRe() {
  const m = /var COLOR_ANCHOR_RE = (\/.*\/);/.exec(modSrc);
  if (!m) return null;
  try {
    // eslint-disable-next-line no-new-func
    return Function('return ' + m[1] + ';')();
  } catch (e) { return null; }
}
const COLOR_ANCHOR_RE = extractColorAnchorRe();
check('取到 COLOR_ANCHOR_RE（与运行时同源）', COLOR_ANCHOR_RE instanceof RegExp,
  COLOR_ANCHOR_RE ? String(COLOR_ANCHOR_RE) : '-');

check('取到 UNIFORM_DECL', UNIFORM_DECL.indexOf('wbFxOn') !== -1 && UNIFORM_DECL.indexOf('wbSkelScale') !== -1);
check('取到 GATE_SRC', GATE_SRC.indexOf('discardVec') !== -1);
check('取到 DUST_REPL', DUST_REPL.indexOf('wbDustPx') !== -1);
check('取到 COLOR_SRC', COLOR_SRC.indexOf('wbColorMix') !== -1);

// ── 抽出引擎里的 hybrid VS 源串 ──
const START = 'var gsplatHybrid_default = `';
const si = engineSrc.indexOf(START);
check('引擎里存在 gsplatHybrid_default', si !== -1);
const ei = engineSrc.indexOf('`;', si);
const hybridSrc = engineSrc.slice(si + START.length, ei);

const anchorU = 'uniform clipToViewZ: vec4f;';
const anchorG = 'let cornerUV = vec2f(vertex_position.xy);';
const DUST_ANCHOR = 'let cornerClipped = cornerUV * f32(clip);';
const COLOR_ANCHOR_RE = /\n\t#endif\r?\n\t(#ifndef DITHER_NONE)/;

check('锚点 clipToViewZ 唯一', hybridSrc.split(anchorU).length - 1 === 1,
  'n=' + (hybridSrc.split(anchorU).length - 1));
check('锚点 cornerUV 唯一', hybridSrc.split(anchorG).length - 1 === 1,
  'n=' + (hybridSrc.split(anchorG).length - 1));
check('锚点 cornerClipped 唯一', hybridSrc.split(DUST_ANCHOR).length - 1 === 1,
  'n=' + (hybridSrc.split(DUST_ANCHOR).length - 1));
const cm = hybridSrc.match(COLOR_ANCHOR_RE);
check('锚点 #endif/#ifndef DITHER_NONE 存在', !!cm);
check('锚点 #endif/#ifndef DITHER_NONE 唯一',
  !!cm && hybridSrc.split(cm[0]).length - 1 === 1,
  cm ? 'n=' + (hybridSrc.split(cm[0]).length - 1) : '-');

// 彩排：真的替换一遍
let patched = hybridSrc
  .replace(anchorU, anchorU + '\n' + UNIFORM_DECL)
  .replace(anchorG, GATE_SRC + '\n\t' + anchorG)
  .replace(DUST_ANCHOR, DUST_REPL)
  .replace(COLOR_ANCHOR_RE, '\n\t#endif\n' + COLOR_SRC + '\n\t$1');

check('产物含闸门标记 wbFxOn', patched.indexOf('wbFxOn') !== -1);
check('产物含收细标记 wbDustPx', patched.indexOf('wbDustPx') !== -1);
check('产物含色调标记 wbColorMix', patched.indexOf('wbColorMix') !== -1);
check('产物含 uniform 声明', patched.indexOf('uniform wbSkelScale: f32;') !== -1);

// uniform 声明不重复
const decls = (patched.match(/uniform wb(InvVP|FxCenter|FxOn|RevealK|FxRadius|FxSeed|FxCount|FxMode|SkelScale|Tone|ColorMix|DustPx):/g) || []);
const uniq = new Set(decls);
check('uniform 声明无重复', decls.length === uniq.size, `total=${decls.length} uniq=${uniq.size}`);

// 括号配平（只看注入区域，避免引擎模板 {} 干扰）
function balanced(s, open, close) {
  let d = 0;
  for (const ch of s) { if (ch === open) d++; else if (ch === close) d--; if (d < 0) return false; }
  return d === 0;
}
check('GATE_SRC 圆括号配平', balanced(GATE_SRC, '(', ')'));
check('GATE_SRC 花括号配平', balanced(GATE_SRC, '{', '}'));
check('DUST_REPL 圆括号配平', balanced(DUST_REPL, '(', ')'));
check('DUST_REPL 花括号配平', balanced(DUST_REPL, '{', '}'));
check('COLOR_SRC 圆括号配平', balanced(COLOR_SRC, '(', ')'));
check('COLOR_SRC 花括号配平', balanced(COLOR_SRC, '{', '}'));

// 注入标记必须只在期望位置各出现一次（幂等判定靠它）
check('wbFxOn 在产物中出现次数 = 4（声明1 + 闸门3）', patched.split('wbFxOn').length - 1 === 4,
  'n=' + (patched.split('wbFxOn').length - 1));

console.log('\n--- 产物注入片段预览 ---');
const pi = patched.indexOf('#if !defined(SHADOW_PASS)');
console.log(patched.slice(pi, pi + 700));
console.log('...');
const di = patched.indexOf('var cornerClipped');
console.log(patched.slice(di, di + 480));
console.log('...');
const ci = patched.indexOf('let wbGray');
console.log(patched.slice(ci - 120, ci + 420));

console.log(`\n${fail === 0 ? '🎉 静态注入彩排通过' : `⚠️ 静态注入彩排失败（FAIL ×${fail}）`}`);
process.exit(fail === 0 ? 0 : 1);
