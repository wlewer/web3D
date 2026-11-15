/**
 * 从官方 SuperSplat 产物里「原样搬运」PlayCanvas 旋转 gizmo，生成 viewer26 可用的经典脚本。
 *
 * 为什么这么做：
 *   - 后台上传向导需要"直接在模型上的旋转工具"（官方编辑器同款）。自研 SVG 环始终做不到
 *     官方的手感（弧面拾取、hover 高亮、屏幕恒定尺寸、角度参考线）。
 *   - official bundle 自带 index.js.map，里面就是未经压缩的官方源码（ESM）。
 *   - viewer26 是「经典 <script> 顺序加载、共享全局作用域」的结构，所以这里只做机械转换：
 *       ① 去掉 import：PlayCanvas 内核符号（Vec3/Entity/Mesh…）在 viewer26 已是全局；
 *          兄弟模块（Gizmo/Shape/TriData…）改从 __wbGizmoMods 取。
 *       ② 每个模块包一层 IIFE（避免各模块顶层同名的 `const v`/`point` 互相冲突）。
 *       ③ export { X } → return { X }。
 *   - 不改任何算法/常量/交互逻辑；升级 SuperSplat 时重跑本脚本即可。
 *
 * 用法：node backend/scripts/build_official_gizmo.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const MAP = path.join(root, 'static/supersplat/index.js.map');
const OUT = path.join(root, 'static/supersplat-viewer26/mods/m32-wb-official-gizmo.js');

/** 模块 key（= 文件名去 .js）→ 官方 sourcemap 里的源文件路径后缀 */
const MODULES = [
  ['tri', 'playcanvas/src/core/shape/tri.js'],
  ['shaders', 'playcanvas/src/extras/gizmo/shaders.js'],
  ['color', 'playcanvas/src/extras/gizmo/color.js'],
  ['tri-data', 'playcanvas/src/extras/gizmo/tri-data.js'],
  ['mesh-line', 'playcanvas/src/extras/gizmo/mesh-line.js'],
  ['shape', 'playcanvas/src/extras/gizmo/shape/shape.js'],
  ['arc-shape', 'playcanvas/src/extras/gizmo/shape/arc-shape.js'],
  ['sphere-shape', 'playcanvas/src/extras/gizmo/shape/sphere-shape.js'],
  // ★ 移动工具（官方 TransformTool 的移动档）：平面拖柄 + 箭头拖柄
  ['plane-shape', 'playcanvas/src/extras/gizmo/shape/plane-shape.js'],
  ['arrow-shape', 'playcanvas/src/extras/gizmo/shape/arrow-shape.js'],
  ['gizmo', 'playcanvas/src/extras/gizmo/gizmo.js'],
  ['transform-gizmo', 'playcanvas/src/extras/gizmo/transform-gizmo.js'],
  ['rotate-gizmo', 'playcanvas/src/extras/gizmo/rotate-gizmo.js'],
  ['translate-gizmo', 'playcanvas/src/extras/gizmo/translate-gizmo.js'],
];

const KEYS = new Set(MODULES.map(([k]) => k));
const ENGINE_DIRS = ['/core/', '/scene/', '/framework/', '/platform/', '/math/'];

const map = JSON.parse(fs.readFileSync(MAP, 'utf8'));
const idx = new Map(map.sources.map((s, i) => [s, i]));

const getSource = (suffix) => {
  const i = [...idx.keys()].find((s) => s.endsWith(suffix));
  if (i === undefined) throw new Error(`sourcemap 缺少源文件: ${suffix}`);
  const content = (map.sourcesContent || [])[idx.get(i)];
  if (!content) throw new Error(`sourcemap 源内容为空: ${suffix}`);
  return content;
};

const transform = (key, src) => {
  // ① import { A, B } from '...'  →  兄弟模块: const { A, B } = __wbGizmoMods['k'];
  //                                内核模块: 删除（viewer26 全局已有）
  const body = src.replace(/import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?/g, (_m, names, from) => {
    const dep = path.basename(from).replace(/\.js$/, '');
    // ★ viewer26 的内核被 tree-shake 掉了 Tri（gizmo 拾取三角形必需）⇒ 走自带副本
    if (dep === 'tri') return `const {${names}} = __wbGizmoMods['tri'];`;
    const engine = ENGINE_DIRS.some((d) => from.includes(d));
    if (engine) return '';
    if (!KEYS.has(dep)) throw new Error(`${key}: 未知依赖 ${from}`);
    return `const {${names}} = __wbGizmoMods['${dep}'];`;
  });
  if (/^\s*import\s/m.test(body)) throw new Error(`${key}: 仍有未处理的 import`);
  // ② export { A, B }; → return { A, B };
  const out = body.replace(/export\s*\{([\s\S]*?)\};/g, (_m, names) => `return {${names}};`);
  if (/\bexport\b/.test(out)) throw new Error(`${key}: 仍有未处理的 export`);
  if (!/return\s*\{/.test(out)) throw new Error(`${key}: 没有导出`);
  return out;
};

const parts = [];
parts.push('/* ===== 官方 PlayCanvas 旋转 gizmo（原样搬运，机械转换） =====');
parts.push(' * 来源：backend/static/supersplat/index.js.map（官方 SuperSplat v3.7.0 产物自带源码）');
parts.push(' * 源文件：playcanvas/src/extras/gizmo/{gizmo,transform-gizmo,rotate-gizmo,shape/*,mesh-line,tri-data,color,shaders}.js');
parts.push(' *       + playcanvas/src/core/shape/tri.js（viewer26 内核被 tree-shake 掉了，这里补齐）');
parts.push(' * 只做了：去 import / 去 export / 每模块包 IIFE。算法与交互逻辑零改动。');
parts.push(' * 生成器：backend/scripts/build_official_gizmo.mjs —— 请勿手改本文件，改生成器后重跑。');
parts.push(' */');
parts.push(`var __wbGizmoMods = __wbGizmoMods || {};`);
for (const [key, suffix] of MODULES) {
  const code = transform(key, getSource(suffix));
  parts.push('');
  parts.push(`/* ---------- ${suffix} ---------- */`);
  parts.push(`__wbGizmoMods['${key}'] = (function () {`);
  parts.push(code.trim());
  parts.push('})();');
}
parts.push('');
parts.push('window.__wbOfficialGizmo = {');
parts.push(`  Gizmo: __wbGizmoMods['gizmo'].Gizmo,`);
parts.push(`  RotateGizmo: __wbGizmoMods['rotate-gizmo'].RotateGizmo,`);
parts.push(`  TranslateGizmo: __wbGizmoMods['translate-gizmo'].TranslateGizmo`);
parts.push('};');
parts.push('console.log("[wb-gizmo] official PlayCanvas RotateGizmo + TranslateGizmo ready");');
parts.push('');

fs.writeFileSync(OUT, parts.join('\n'), 'utf8');
console.log(`written ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(1)} KB)`);
