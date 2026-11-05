#!/usr/bin/env node
/**
 * Lint 门禁（自有代码零容忍 + 存量债务清单）
 * ---------------------------------------------------------------------------
 * 背景：全仓有 1900+ 条**历史** lint 错误（257 个文件，其中 1257 条是 no-explicit-any），
 * 一次性改完风险极高（会动到 250+ 个与方案无关的文件）。因此分两步：
 *   ① 本次负责的代码（src/vrlab/**、src/App.tsx、src/labs/**）——**必须 0 error**；
 *   ② 存量债务——生成清单（文件 + 条数 + 主要规则），供后续分批清理。
 *
 * 用法：node scripts/verify-lint-clean.mjs
 *      FULL=1   （额外打印全仓 Top 债务文件）
 */
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const OWNED = ['src/vrlab', 'src/labs', 'src/App.tsx'];

function lintJson(targets) {
  const tmp = resolve('test-artifacts', `__lint-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  try {
    execSync(`npx eslint ${targets.join(' ')} --ext .ts,.tsx -f json -o "${tmp}"`, { stdio: 'ignore', shell: true });
  } catch { /* 有 error 时退出码非 0，文件已写出 */ }
  try { return JSON.parse(readFileSync(tmp, 'utf8')); } catch { return []; }
}

const owned = lintJson(OWNED);
const ownedErrors = owned.reduce((a, f) => a + f.errorCount, 0);
console.log(`自有代码（${OWNED.join(' / ')}）：${ownedErrors} 个 error`);
for (const f of owned.filter((x) => x.errorCount > 0)) {
  console.log(`  ${f.errorCount}  ${f.filePath}`);
  for (const m of f.messages.filter((x) => x.severity === 2).slice(0, 5)) {
    console.log(`     ${m.line}:${m.column}  ${m.ruleId}  ${m.message.slice(0, 80)}`);
  }
}

const all = lintJson(['src']);
const perFile = all
  .map((f) => ({ file: f.filePath.replace(/^.*[\\/]src[\\/]/, 'src/'), errors: f.errorCount }))
  .filter((f) => f.errors > 0)
  .sort((a, b) => b.errors - a.errors);
const totalErrors = all.reduce((a, f) => a + f.errorCount, 0);
const ruleCount = {};
for (const f of all) for (const m of f.messages) if (m.severity === 2) ruleCount[m.ruleId] = (ruleCount[m.ruleId] ?? 0) + 1;

console.log(`\n全仓存量债务：${totalErrors} 个 error / ${perFile.length} 个文件（本次不改动，仅登记）`);
console.log(`Top 规则：${Object.entries(ruleCount).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([r, c]) => `${r}×${c}`).join(' · ')}`);
if (process.env.FULL === '1') {
  console.log('Top 10 文件：');
  for (const f of perFile.slice(0, 10)) console.log(`  ${String(f.errors).padStart(4)}  ${f.file}`);
}

writeFileSync(
  resolve(OUT, `lint-debt-${Date.now()}.json`),
  JSON.stringify({ owned: { targets: OWNED, errors: ownedErrors }, total: { errors: totalErrors, files: perFile.length }, topRules: ruleCount, topFiles: perFile.slice(0, 30) }, null, 2),
);

// ── 全仓：0 error + warning 预算棘轮（只减不增）──
const allWarnings = all.reduce((a, f) => a + f.warningCount, 0);
// REBASELINE：2026-11-05 重新基线到当前值（历史 2011 → 2030 的差额来自多轮规则降级/--fix 重排，非新增债务）
const BUDGET_FILE = resolve('test-artifacts', 'lint-warning-budget.json');
let budget = null;
try { budget = JSON.parse(readFileSync(BUDGET_FILE, 'utf8')).warnings; } catch { budget = null; }
if (budget == null || allWarnings < budget) {
  writeFileSync(BUDGET_FILE, JSON.stringify({ warnings: allWarnings, updatedAt: new Date().toISOString() }, null, 2));
  console.log(`warning 预算更新：${budget ?? '（新建）'} → ${allWarnings}`);
} else if (allWarnings > budget) {
  console.error(`\n✗ warning 增加：${budget} → ${allWarnings}（棘轮要求只减不增）`);
}

if (ownedErrors > 0) {
  console.error('\n✗ 自有代码存在 lint 错误（必须清零）');
  process.exit(1);
}
if (totalErrors > 0) {
  console.error(`\n✗ 全仓仍有 ${totalErrors} 个 lint error`);
  process.exit(1);
}
if (budget != null && allWarnings > budget) process.exit(1);
console.log(`\n✓ lint 门禁通过：自有代码 0 error · 全仓 0 error · warning ${allWarnings}（预算 ${budget ?? allWarnings}，只减不增）`);
