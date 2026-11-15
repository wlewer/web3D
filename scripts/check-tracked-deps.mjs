/**
 * 提交前依赖完整性检查（pre-commit）
 * ------------------------------------------------------------------
 * 问题：已入库的源码 import 了一个本地文件，但那个文件没 `git add`
 *       → 本机正常，另一台电脑 clone 后 `npm run dev/build` 直接失败
 *       （2026-11-13 vite-plugin-devlog、11-14 ui-architecture 三次真实事故）。
 *
 * 判据：以 **git 索引** 为已跟踪集合，扫索引内源码的相对 import / import() / require() /
 *       Python `app.*` 导入；目标文件存在但不在索引 ⇒ 失败并列出（含"谁引用了它"）。
 *
 * 用法：
 *   node scripts/check-tracked-deps.mjs            # 检查（CI/手动）
 *   git config core.hooksPath .githooks            # 一次性启用仓库钩子（推荐，团队共享）
 * 说明：只读检查，不自动 git add。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SCAN_ROOTS = [
  'src/web-frontend/vite.config.ts', 'src/web-frontend/src', 'src/web-frontend/scripts',
  'backend/app', 'scripts', 'mobile-apps/capacitor-app/scripts', 'mobile-apps/harmonyos',
];
const SRC_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py']);
const RESOLVE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.css', '.scss', '.vue'];
const SKIP_DIRS = new Set(['node_modules', '__pycache__', '.git', 'dist', 'out', 'test-artifacts',
  '.work', '.vite-cache', 'build', 'coverage', '.pytest_cache']);

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });
const tracked = new Set(git(['ls-files']).split(/\r?\n/).filter(Boolean));

const underRoots = (rel) => SCAN_ROOTS.some((r) => rel === r || rel.startsWith(r + '/'));
const resolveLocal = (base, spec) => {
  const p = path.join(base, spec);
  const cands = path.extname(p) ? [p] : [...RESOLVE_EXT.map((e) => p + e),
    ...['index.ts', 'index.tsx', 'index.js', 'index.mjs'].map((f) => path.join(p, f))];
  return cands.find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } });
};

const hits = [];
for (const rel of tracked) {
  if (!underRoots(rel) || !SRC_EXT.has(path.extname(rel).toLowerCase())) continue;
  let txt = '';
  try {
    if (fs.statSync(path.join(ROOT, rel)).size > 2 * 1024 * 1024) continue;
    txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  } catch { continue; }
  const importRe = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](\.[^'"]+)['"]/g;
  for (const m of txt.matchAll(importRe)) {
    const abs = resolveLocal(path.dirname(path.join(ROOT, rel)), m[1]);
    if (!abs) continue;
    const tRel = path.relative(ROOT, abs).replace(/\\/g, '/');
    if (!tracked.has(tRel)) hits.push({ src: rel, target: tRel, how: '相对导入' });
  }
  if (rel.endsWith('.py')) {
    for (const m of txt.matchAll(/^from\s+(app\.[\w.]+)\s+import/gm)) {
      const mod = m[1].replace(/\./g, '/');
      for (const cand of [`backend/${mod}.py`, `backend/${mod}/__init__.py`]) {
        if (fs.existsSync(path.join(ROOT, cand)) && !tracked.has(cand)) {
          hits.push({ src: rel, target: cand, how: 'Python 包导入' });
        }
      }
    }
  }
}

const uniq = new Map();
for (const h of hits) if (!uniq.has(h.target)) uniq.set(h.target, h);

if (uniq.size) {
  console.error('❌ 提交被拦截：以下文件被已入库代码引用，但自己没进 git 索引（换机 clone 会构建失败）\n');
  for (const h of uniq.values()) console.error(`  - ${h.target}\n      被 ${h.src} ${h.how} 引用`);
  console.error('\n修复：git add 上述文件后重新提交。');
  process.exit(1);
}
console.log(`✅ 提交依赖完整性通过（已跟踪 ${tracked.size} 个文件，引用目标全部在库）`);
