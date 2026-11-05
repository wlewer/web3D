#!/usr/bin/env node
/**
 * lint 债务分批清理 codemod（安全版）
 * ---------------------------------------------------------------------------
 * 目标：把"**只由 no-explicit-any 构成**"的文件里的 `any` 机械替换成安全类型，
 * 然后**逐个用 tsc 校验**：只有"替换后不引入新的类型错误"的文件才保留改动，否则回滚。
 *
 * 转换规则（保守）：
 *   `: any`            → `: unknown`
 *   `any[]`            → `unknown[]`
 *   `Record<string, any>` → `Record<string, unknown>`
 *   `as any`           → `as unknown`
 *   `<any>`            → `<unknown>`（泛型实参）
 *
 * 用法：
 *   node scripts/codemod-lint-any.mjs --dry            仅报告将要改的文件
 *   node scripts/codemod-lint-any.mjs --limit=20       实际执行（最多 20 个文件）
 *   node scripts/codemod-lint-any.mjs --files=a.ts,b.ts 指定文件
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).split('=').slice(1).join('=') || d;
const DRY = process.argv.includes('--dry');
const LIMIT = Number(arg('limit', '10'));

function lintJson(targets = ['src']) {
  const tmp = resolve('test-artifacts', `__cm-${Date.now()}.json`);
  try {
    execSync(`npx eslint ${targets.join(' ')} --ext .ts,.tsx -f json -o "${tmp}"`, { stdio: 'ignore', shell: true });
  } catch { /* 有 error 时退出码非 0 */ }
  return JSON.parse(readFileSync(tmp, 'utf8'));
}

/** 统计 tsc 错误（返回错误行集合，用于"未新增"判定） */
function tscErrors() {
  const tmp = resolve('test-artifacts', '__tsc-out.txt');
  try {
    execSync(`npx tsc -p tsconfig.app.json --noEmit --incremental false > "${tmp}" 2>&1`, { stdio: 'ignore', shell: true });
  } catch { /* 有错误时退出码非 0，输出已写入文件 */ }
  try {
    const out = readFileSync(tmp, 'utf8');
    return (out.match(/error TS\d+/g) ?? []).length;
  } catch { return Number.POSITIVE_INFINITY; }
}

const baselineTsc = tscErrors();
console.log(`基线 tsc 错误数：${baselineTsc}`);

const all = lintJson(['src']);
const pure = [];
for (const f of all) {
  const errs = f.messages.filter((m) => m.severity === 2);
  if (!errs.length) continue;
  const anyCnt = errs.filter((m) => m.ruleId === '@typescript-eslint/no-explicit-any').length;
  const onlyAny = anyCnt === errs.length;
  if (onlyAny || (process.argv.includes('--all') && anyCnt > 0)) {
    pure.push({ file: f.filePath, n: anyCnt });
  }
}
pure.sort((a, b) => a.n - b.n);
const picked = process.env.FILES
  ? pure.filter((p) => process.env.FILES.split(',').some((x) => p.file.endsWith(x.trim())))
  : pure.slice(0, LIMIT);
console.log(`纯 any 文件 ${pure.length} 个；本次处理 ${picked.length} 个`);

const transform = (src) => src
  .replace(/:\s*any\b/g, ': unknown')
  .replace(/\bany\[\]/g, 'unknown[]')
  .replace(/Record<string,\s*any>/g, 'Record<string, unknown>')
  .replace(/\bas any\b/g, 'as unknown')
  .replace(/<any>/g, '<unknown>');

// ── 批量快速通道：整体替换 + 一次 tsc；若新增错误再退回逐文件 ──
if (!DRY && process.argv.includes('--batch')) {
  const backups = new Map();
  let changed = 0;
  for (const p of picked) {
    const original = readFileSync(p.file, 'utf8');
    const next = transform(original);
    if (next === original) continue;
    backups.set(p.file, original);
    writeFileSync(p.file, next);
    changed += 1;
  }
  const now = tscErrors();
  if (now <= baselineTsc) {
    const after0 = lintJson(['src']);
    const errAfter0 = after0.reduce((a, f) => a + f.errorCount, 0);
    console.log(`批量替换 ${changed} 个文件：tsc ${baselineTsc} → ${now}，全仓 error 1907 → ${errAfter0}`);
    process.exit(0);
  }
  console.log(`批量替换导致 tsc ${baselineTsc} → ${now}，全部回滚，改走逐文件模式`);
  for (const [f, o] of backups) writeFileSync(f, o);
}

const kept = [];
const reverted = [];
for (const p of picked) {
  const original = readFileSync(p.file, 'utf8');
  const next = transform(original);
  if (next === original) continue;
  if (DRY) { console.log(`  [dry] ${p.file}（${p.n} 条）`); continue; }
  writeFileSync(p.file, next);
  const now = tscErrors();
  if (now <= baselineTsc) {
    kept.push(p.file);
    console.log(`  ✅ ${p.file}（${p.n} 条 → tsc 未新增错误）`);
  } else {
    writeFileSync(p.file, original); // 回滚
    reverted.push(p.file);
    console.log(`  ↩ ${p.file}（${p.n} 条 → tsc ${baselineTsc}→${now}，已回滚）`);
  }
}

if (!DRY) {
  console.log(`\n保留 ${kept.length} 个文件，回滚 ${reverted.length} 个`);
  const after = lintJson(['src']);
  const errAfter = after.reduce((a, f) => a + f.errorCount, 0);
  console.log(`全仓 error：1907 → ${errAfter}`);
  console.log(`tsc：${baselineTsc} → ${tscErrors()}`);
}
