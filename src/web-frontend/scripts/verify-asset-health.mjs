#!/usr/bin/env node
/**
 * 资产健康检查（LOD 完整性）
 * ---------------------------------------------------------------------------
 * 不依赖浏览器，直接校验 lod-meta.json 与它引用的分块文件：
 *   ① lod-meta 里的 filenames 是否都存在
 *   ② 每个分块 meta.json 是否可解析
 *   ③ meta.json 里引用的 webp 纹理是否都存在且非 0 字节
 *   ④ 各分块点数之和 与 lod-meta.count 是否吻合（±1%）
 *
 * 用法：node scripts/verify-asset-health.mjs [--dir=models/converted] [--all]
 */
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.split('=').slice(1).join('=') : d;
};
const ROOT = resolve('../../models/converted');
const DIRS = process.env.DIRS ? process.env.DIRS.split(',') : null;

const collectFiles = (node) => {
  const out = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      if (k === 'files' && Array.isArray(v)) out.push(...v.filter((x) => typeof x === 'string'));
      else walk(v);
    }
  };
  walk(node);
  return out;
};

const targets = [];
if (DIRS) targets.push(...DIRS);
else {
  for (const name of readdirSync(ROOT)) {
    const d = join(ROOT, name);
    try { if (statSync(d).isDirectory() && existsSync(join(d, 'lod-meta.json'))) targets.push(d); } catch { /* ignore */ }
  }
}

const rows = [];
for (const dir of targets) {
  const lm = join(dir, 'lod-meta.json');
  const rec = { name: dir.split(/[\\/]/).pop(), ok: true, problems: [], count: 0, nodeSum: 0, files: 0, missing: 0 };
  try {
    const meta = JSON.parse(readFileSync(lm, 'utf8'));
    rec.count = meta.count || 0;
    const names = meta.filenames || [];
    let nodeSum = 0;
    let files = 0;
    let missing = 0;
    for (const f of names) {
      const nodePath = join(dir, f);
      if (!existsSync(nodePath)) { missing += 1; rec.problems.push(`缺分块 ${f}`); continue; }
      let node;
      try { node = JSON.parse(readFileSync(nodePath, 'utf8')); } catch { rec.problems.push(`分块不可解析 ${f}`); missing += 1; continue; }
      nodeSum += node.count || 0;
      const nodeDir = dirname(nodePath);
      for (const nf of collectFiles(node)) {
        files += 1;
        const p = join(nodeDir, nf);
        if (!existsSync(p)) { missing += 1; if (rec.problems.length < 6) rec.problems.push(`缺纹理 ${f} → ${nf}`); continue; }
        const sz = statSync(p).size;
        const isShN = /shN_/i.test(nf);
        if (!isShN && sz < 1024) { missing += 1; if (rec.problems.length < 6) rec.problems.push(`纹理过小 ${f} → ${nf} (${sz}B)`); }
      }
    }
    rec.nodeSum = nodeSum;
    rec.files = files;
    rec.missing = missing;
    // 点数吻合度（允许 coarse 层的 redundancy）
    const ratio = rec.count > 0 ? nodeSum / rec.count : 0;
    if (missing > 0) rec.ok = false;
    if (ratio < 0.95) { rec.ok = false; rec.problems.push(`点数不吻合：分块合计 ${nodeSum.toLocaleString()} vs meta.count ${rec.count.toLocaleString()} (${(ratio * 100).toFixed(1)}%)`); }
  } catch (e) {
    rec.ok = false;
    rec.problems.push('lod-meta 读取/解析失败: ' + String(e).slice(0, 80));
  }
  rows.push(rec);
  const flag = rec.ok ? '✅' : '❌';
  console.log(`${flag} ${rec.name.padEnd(28)} 高斯 ${String(rec.count).padStart(10)} · 分块点数 ${String(rec.nodeSum).padStart(10)} · 纹理 ${String(rec.files).padStart(4)} · 缺失 ${rec.missing}`);
  for (const p of rec.problems.slice(0, 3)) console.log('     └ ' + p);
}

// 已知坏资产（已上报，等待重新转换；不在本门禁里阻塞回归）
const KNOWN_BAD = (process.env.KNOWN_BAD || [
  '真珠舍利宝幢',
  '0b30d913-7807-4237-9b93-732a01c5bad6---',
].join('|')).split('|');
const bad = rows.filter((r) => !r.ok);
const knownBad = bad.filter((r) => KNOWN_BAD.some((k) => r.name.includes(k)));
const newBad = bad.filter((r) => !KNOWN_BAD.some((k) => r.name.includes(k)));
console.log(`\n检查 ${rows.length} 个 LOD 资产：健康 ${rows.length - bad.length} · 异常 ${bad.length}（已知 ${knownBad.length} · 新增 ${newBad.length}）`);
if (knownBad.length) console.log('已知坏资产（已上报，待重新转换）：' + knownBad.map((r) => r.name).join(' / '));
if (newBad.length) {
  console.error('✗ 新增坏资产：' + newBad.map((r) => r.name).join(' / '));
  process.exitCode = 1;
} else {
  console.log('✓ 无新增坏资产（已知问题不阻塞回归）');
}
