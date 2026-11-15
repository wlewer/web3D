#!/usr/bin/node
/**
 * Streamed SOG（lod-meta.json）产物校验器 —— Stage 2「瓦片资产」的产物门禁
 * ---------------------------------------------------------------------------
 * 为什么需要：Stage 2 的瓦片剔除依赖"每块有独立 bbox + 每块有 LOD 链"。
 *   上游工具（@playcanvas/splat-transform）能产出，但**产物对不对**必须可验证，
 *   否则运行期剔除会表现为"少了半栋楼"而不是报错（3DGS 最典型的静默失败）。
 *
 * 校验项（任一失败即非零退出）：
 *   ① 清单结构：version/count/counts/filenames/tree 齐备
 *   ② 文件存在：filenames 指向的每个 chunk meta.json 真实存在
 *   ③ 点数守恒：树内所有叶节点 lods 的 count 之和 == count（±0）
 *   ④ 每块不超限：任一块点数 ≤ chunkGaussians × 1.5（切分参数生效）
 *   ⑤ bbox 合法：min < max（三轴），且叶节点 bbox 落在根 bbox 内
 *   ⑥ 体积报告：总字节 / 每千高斯字节（供带宽预算换算）
 *
 * 用法：
 *   node scripts/validate-lod-bundle.mjs <lod-meta.json 或 目录>
 *   node scripts/validate-lod-bundle.mjs ../../test-artifacts/vrlab-tiles/lod-meta.json
 */
import { readFileSync, statSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';

const arg = process.argv[2];
if (!arg) {
  console.error('用法: node scripts/validate-lod-bundle.mjs <lod-meta.json | 目录>');
  process.exit(2);
}

const metaPath = (() => {
  const p = resolve(arg);
  if (!existsSync(p)) return null;
  const st = statSync(p);
  if (st.isDirectory()) return join(p, 'lod-meta.json');
  return p;
})();
if (!metaPath || !existsSync(metaPath)) {
  console.error(`✗ 找不到 lod-meta.json（输入: ${arg}）`);
  process.exit(2);
}

const root = dirname(metaPath);
const fails = [];
const need = (cond, msg) => { if (!cond) fails.push(msg); };

let meta;
try {
  meta = JSON.parse(readFileSync(metaPath, 'utf8'));
} catch (e) {
  console.error(`✗ lod-meta.json 解析失败: ${e.message}`);
  process.exit(1);
}

// ① 结构
for (const k of ['version', 'count', 'counts', 'filenames', 'tree']) {
  need(k in meta, `清单缺少字段 ${k}`);
}
need(Array.isArray(meta.filenames) && meta.filenames.length > 0, 'filenames 为空');
need(meta.tree && Array.isArray(meta.tree.children) || meta.tree?.lods, 'tree 缺少 children/lods');

// ② 文件存在 + 体积
let totalBytes = 0;
for (const f of meta.filenames ?? []) {
  const abs = join(root, f);
  if (!existsSync(abs)) { fails.push(`chunk 文件缺失: ${f}`); continue; }
  totalBytes += statSync(abs).size;
  const dir = dirname(abs);
  if (existsSync(dir)) {
    for (const sub of readdirSync(dir)) totalBytes += statSync(join(dir, sub)).size;
  }
}

// ③④⑤ 遍历树
const chunkGaussians = meta.asset?.chunkGaussians ?? 0;
const perFile = new Map();
let leafCount = 0;
let maxDepth = 0;
let maxChunk = 0;
let nodeTotal = 0;
const rootBox = meta.tree?.bound;

function boxOk(b) {
  return b && Array.isArray(b.min) && Array.isArray(b.max) && b.min.length === 3 &&
    b.min.every((v, i) => Number.isFinite(v) && v < b.max[i]);
}
function inRoot(b) {
  if (!boxOk(b) || !boxOk(rootBox)) return true;
  const eps = 1e-3;
  return b.min.every((v, i) => v >= rootBox.min[i] - eps) && b.max.every((v, i) => v <= rootBox.max[i] + eps);
}

function walk(node, depth) {
  if (!node) return;
  maxDepth = Math.max(maxDepth, depth);
  if (boxOk(node.bound) === false && node.bound) fails.push(`节点 bbox 非法（depth=${depth}）`);
  if (node.bound && !inRoot(node.bound)) fails.push(`节点 bbox 超出根包围盒（depth=${depth}）`);
  const kids = node.children ?? [];
  if (kids.length > 0) {
    for (const c of kids) walk(c, depth + 1);
    return;
  }
  leafCount += 1;
  const lods = node.lods ?? {};
  for (const key of Object.keys(lods)) {
    const e = lods[key];
    const n = Number(e.count) || 0;
    nodeTotal += n;
    maxChunk = Math.max(maxChunk, n);
    const f = Number(e.file);
    perFile.set(f, (perFile.get(f) ?? 0) + n);
    need(e.offset >= 0, `叶节点 offset 非法（file=${f}）`);
  }
}

walk(meta.tree, 0);

need(nodeTotal === meta.count, `点数不守恒：叶节点合计 ${nodeTotal} ≠ count ${meta.count}`);
if (chunkGaussians > 0) {
  need(maxChunk <= chunkGaussians * 1.5,
    `存在超限块：最大 ${maxChunk} > chunkGaussians(${chunkGaussians})×1.5（切分参数未生效？）`);
}

// ⑥ 报告
const kb = (n) => (n / 1024).toFixed(1);
console.log('\n=== Streamed SOG 产物校验 ===');
console.log(`清单      : ${metaPath}`);
console.log(`生成器    : ${meta.asset?.generator ?? '—'}`);
console.log(`高斯总数  : ${meta.count.toLocaleString()}（清单 counts=${JSON.stringify(meta.counts)}）`);
console.log(`LOD 层数  : ${meta.lodLevels ?? meta.counts?.length ?? '—'}  |  树深度: ${maxDepth}  |  叶节点: ${leafCount}`);
console.log(`chunk 文件: ${meta.filenames?.length ?? 0} 个  |  单块上限: ${chunkGaussians || '—'}  |  实测最大块: ${maxChunk}`);
console.log(`根包围盒  : ${rootBox ? JSON.stringify(rootBox.min) + ' → ' + JSON.stringify(rootBox.max) : '—'}`);
console.log(`总体积    : ${kb(totalBytes)} KB  |  每千高斯 ${(totalBytes / Math.max(1, meta.count) * 1000 / 1024).toFixed(1)} KB`);
for (const [f, n] of [...perFile.entries()].sort((a, b) => a[0] - b[0])) {
  console.log(`  file[${f}] ${meta.filenames?.[f] ?? '?'} → ${n} 高斯`);
}

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 产物门禁通过（结构完整 / 文件齐备 / 点数守恒 / 切分生效 / bbox 合法）');
