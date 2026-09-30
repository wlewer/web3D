/**
 * 离线校验：m14-wb-reveal 的 injectSource 能否命中 vendor-engine.js 的真实 GLSL。
 *
 * ★ 为什么要有这个脚本：本项目反复踩「注入静默失败且连告警都没有」——
 *    wrong: ShaderChunks.get() 再取 .glsl、wrong: 用不存在的 uniform 名做幂等判定……
 *    ⇒ 注入成功与否必须用**真实源码文本**验证，不能靠肉眼读正则。
 *
 * 用法：node src/web-frontend/scripts/_check-inject.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
// HERE = <root>/src/web-frontend/scripts ⇒ 上三级到工程根
const ROOT = join(HERE, '../../..');
const VENDOR = join(ROOT, 'backend/static/supersplat-viewer26/mods/vendor-engine.js');
const REVEAL = join(ROOT, 'backend/static/supersplat-viewer26/mods/m14-wb-reveal.js');

const vendor = readFileSync(VENDOR, 'utf8');
const revealSrc = readFileSync(REVEAL, 'utf8');

// ---------- 1. 从 vendor-engine.js 里抠出真实的 gsplat chunk（★ 用真实文本，别猜） ----------
function extractChunk(src, varName) {
  const m = new RegExp('var\\s+' + varName + '\\s*=\\s*`([\\s\\S]*?)`\\s*;').exec(src);
  return m ? m[1] : null;
}
const glslSource = extractChunk(vendor, 'gsplatSource_default\\$1');   // 显形闸门所在
const glslMain = extractChunk(vendor, 'gsplat_default\\$2');           // 主 VS（色调所在）
console.log('chunk `gsplatSourceVS`(GLSL):', glslSource ? `${glslSource.length} 字符` : '❌ 未找到');
console.log('chunk `gsplatVS`(GLSL 主 VS):', glslMain ? `${glslMain.length} 字符` : '❌ 未找到');

// ---------- 2. 抠出注入函数并在隔离环境里 eval ----------
function extractFn(src, fnName) {
  const start = src.indexOf('function ' + fnName + '(');
  if (start < 0) return null;
  let i = src.indexOf('{', start), depth = 0, j = i;
  for (; j < src.length; j += 1) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') { depth -= 1; if (depth === 0) break; }
  }
  return src.slice(start, j + 1);
}

// ---------- 3. 断言 ----------
let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail += 1;
};

console.log('\n── ① 显形闸门：对真实 `gsplatSourceVS` 执行注入 ──');
const srcFn = extractFn(revealSrc, 'injectSource');
if (!srcFn) { console.error('❌ 未能提取 injectSource'); process.exit(1); }
const injectSource = new Function(srcFn + '; return injectSource;')();
const out = injectSource(glslSource);
check('返回注入后的源码（非 null）', !!out && out !== glslSource);
check('显形闸门 `splatId >= uRevealK → return false` 已注入',
  /if\s*\(\s*float\(splatId\)\s*>=\s*uRevealK\s*\)\s*\{[\s\S]{0,80}return false;/.test(out || ''));
check('`uRevealK` 已声明', /uniform\s+float\s+uRevealK\s*;/.test(out || ''));
check('未改动的部分保持原样（no-order 路径不受影响）',
  (out || '').includes('source.order = uint(gl_InstanceID)')
  && (out || '').includes('source.cornerUV = vertex_position.xy;'));
check('★ 幂等：对已注入源码再跑一次应返回 null', injectSource(out || '') === null);

console.log('\n── ② 骨架色调：对真实 `gsplatVS`（主 VS）执行注入 ──');
const mainFn = extractFn(revealSrc, 'injectMainVS');
if (!mainFn) { console.error('❌ 未能提取 injectMainVS'); process.exit(1); }
const injectMainVS = new Function(mainFn + '; return injectMainVS;')();
const mOut = injectMainVS(glslMain);
check('返回注入后的源码（非 null）', !!mOut && mOut !== glslMain);
check('(a) uniform 声明已插入（且只声明一次）',
  (mOut || '').split('uniform float uWbSkelK;').length === 2
  && (mOut || '').split('uniform float uWbTone;').length === 2);
// ★ 2026-09-30 修正：旧断言要求 `if (splat.index < uWbSkelK) { ... }` 包裹，
//   但当前实现已简化为**无条件调制**（色调由 m15 下发 uWbTone 值控制强度），
//   ⇒ 旧断言恒为红（假失败），失去守卫价值。改为「位置序」判据：
//   只要调制语句存在且在 gaussianColor 赋值之后即可（顺序正确才不会被覆盖）。
const posOf = (s, needle) => (s || '').indexOf(needle);
check('(b) 色调调制挂在 gaussianColor 赋值**之后**', (() => {
  const s = mOut || '';
  const iAssign = posOf(s, 'gaussianColor = vec4(prepareOutputFromGamma');
  const iTone = posOf(s, 'gaussianColor.rgb *= uWbTone');
  return iAssign >= 0 && iTone > iAssign;
})());
// ★ alpha 调制（半透明成膜，demo DUST_OPACITY=0.5 对应项）：同位置序判据
check('(b-2) alpha 调制（半透明成膜）已注入且在赋值**之后**', (() => {
  const s = mOut || '';
  const iAssign = posOf(s, 'gaussianColor = vec4(prepareOutputFromGamma');
  const iAlpha = posOf(s, 'gaussianColor.a *= mix(');
  return iAssign >= 0 && iAlpha > iAssign;
})());
check('★ 幂等：对已注入源码再跑一次应返回 null', injectMainVS(mOut || '') === null);

console.log('\n── ③ 跨 chunk 一致性（★ 历史坑：同名 uniform 重复声明 ⇒ GLSL 编译失败）──');
const declCount = (s, name) => (s || '').split(new RegExp('uniform\\s+float\\s+' + name + '\\s*;')).length - 1;
const totalSkel = declCount(out, 'uWbSkelK') + declCount(mOut, 'uWbSkelK');
const totalTone = declCount(out, 'uWbTone') + declCount(mOut, 'uWbTone');
check('`uWbSkelK` 全局只声明 1 次', totalSkel === 1, `实际 ${totalSkel} 次`);
check('`uWbTone` 全局只声明 1 次', totalTone === 1, `实际 ${totalTone} 次`);

// ---------- 4. 运行期依赖体检（这些是历史踩过的坑）----------
console.log('\n── 运行期依赖体检 ──');
check('`Splat splat` 全局变量存在（main() 里能读 splat.index）', /Splat splat\s*;/.test(vendor)
  || /struct Splat\s*\{[\s\S]{0,120}Splat splat/.test(vendor));
check('setSplat 把 idx 写入 splat.index', /splat\.index\s*=\s*idx\s*;/.test(vendor));
// ★ 2026-09-30 修正：旧断言要求 `setSplat(splatId);` 后**紧跟** `if (float(splatId) >= uRevealK)`。
//   但新增 SOG 哈希闸门后，判据变成双模式分支：
//     setSplat(splatId);
//     if (uWbHash > 0.5) { ...哈希 >= uRevealP... } else if (float(splatId) >= uRevealK) { ... }
//   ⇒ 原正则恒不匹配（假红）。改为校验「双模式两条判据都存在且挂在 setSplat 之后」。
check('显形判据（双模式：SOG 哈希 uRevealP / 索引水位 uRevealK）挂在 setSplat 之后', (() => {
  const s = out || '';
  const iSet = s.indexOf('setSplat(splatId);');
  const iHash = s.indexOf('if (uWbHash > 0.5)');
  const iP = s.indexOf('>= uRevealP');
  const iK = s.indexOf('>= uRevealK');
  return iSet >= 0 && iHash > iSet && iP > iHash && iK > iHash;
})());
check('gsplatChunk 表键名 `gsplatSourceVS` 存在于 vendor', /gsplatSourceVS:\s*gsplatSource_default/.test(vendor));
check('ShaderChunks.get 是**静态**方法（不是 getter）', /static get\s*\(\s*device/.test(vendor));

console.log(fail === 0 ? '\n✅ 注入校验全部通过' : `\n❌ ${fail} 项未通过`);
process.exit(fail === 0 ? 0 : 1);
