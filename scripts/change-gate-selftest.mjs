#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'change-gate.mjs');
const ROOT = path.resolve(HERE, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'web3d-gate-'));

function run(args, expect = 0) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
    windowsHide: true,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.status !== expect) {
    throw new Error(`命令失败（期望 ${expect}，实际 ${r.status}）：node scripts/change-gate.mjs ${args.join(' ')}\n${out}`);
  }
  return { status: r.status, out };
}

function git(args) {
  const r = spawnSync('git', args, { cwd: tmp, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${r.stderr || r.stdout}`);
  return (r.stdout || '').trim();
}

function write(file, text) {
  const full = path.join(tmp, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
}

function main() {
  git(['init']);
  git(['config', 'user.name', 'Gate Selftest']);
  git(['config', 'user.email', 'gate@example.invalid']);
  git(['config', 'commit.gpgsign', 'false']);
  write('config/change-gate.json', JSON.stringify({
    version: 1,
    defaultTier: 'L2',
    tiers: {
      L0: { paths: ['docs/**'] },
      L1: { paths: ['src/**'] },
      L2: { paths: ['src/admin/**'] },
      L3: { paths: ['src/admin/core/**'] },
    },
    gates: {
      'echo-ok': { cmd: 'node -e "process.exit(0)"', cwd: '.', timeoutMs: 30000 },
      'echo-fail': { cmd: 'node -e "process.exit(1)"', cwd: '.', timeoutMs: 30000 },
    },
    tierGates: { L0: [], L1: ['echo-ok'], L2: ['echo-ok'], L3: ['echo-ok'] },
    requireBaseline: ['L1', 'L2', 'L3'],
    requireReview: ['L2', 'L3'],
    reviewerNotOwner: ['L2', 'L3'],
    scopeIgnore: ['**/package-lock.json', '.change-gate/**', 'docs/04-开发文档/change-evidence/**'],
    staleHours: 48,
    openTooLongHours: { L1: 72, L2: 168, L3: 168 },
    scopeDrift: 'fail',
  }, null, 2));
  write('src/admin/demo.txt', 'v1\n');
  write('src/l1.txt', 'l1-v1\n');
  git(['add', '.']);
  git(['commit', '-m', 'init']);

  const start1 = run([ 'start', '--root', tmp, '--title', '自测变更一', '--files', 'src/admin/demo.txt',
    '--goal', '验证 L2 全链路', '--acceptance', '门禁通过且可收尾', '--steps', '建单,基线,验证,收尾' ]);
  const id1 = /CG-\d{8}-[A-Za-z0-9]{6}/.exec(start1.out)?.[0];
  if (!id1) throw new Error(`未解析到变更单 ID：${start1.out}`);
  run([ 'baseline', '--root', tmp, '--id', id1, '--command', 'node -e "process.exit(1)"', '--expected', '基线应为 exit 1' ]);
  write('src/admin/demo.txt', 'v2\n');
  git(['add', '.']);
  git(['commit', '-m', `自测变更一\n\nChange-Gate: ${id1}`]);
  run([ 'verify', '--root', tmp, '--id', id1 ]);
  run([ 'review', '--root', tmp, '--id', id1, '--reviewer', 'reviewer-bot', '--verdict', 'pass' ]);
  run([ 'close', '--root', tmp, '--id', id1 ]);

  // L1：只跑基线+门禁，不要求独立复核
  const startL1 = run([ 'start', '--root', tmp, '--title', '自测 L1', '--files', 'src/l1.txt' ]);
  const idL1 = /CG-\d{8}-[A-Za-z0-9]{6}/.exec(startL1.out)?.[0];
  run([ 'baseline', '--root', tmp, '--id', idL1, '--note', 'L1 基线' ]);
  write('src/l1.txt', 'l1-v2\n');
  git(['add', '.']);
  git(['commit', '-m', `自测 L1\n\nChange-Gate: ${idL1}`]);
  run([ 'verify', '--root', tmp, '--id', idL1 ]);
  run([ 'close', '--root', tmp, '--id', idL1 ]);
  const manifestL1 = JSON.parse(fs.readFileSync(path.join(tmp, '.change-gate', 'changes', idL1, 'manifest.json'), 'utf8'));
  if (manifestL1.tier !== 'L1' || manifestL1.status !== 'closed') throw new Error(`L1 收尾错误：${manifestL1.tier}/${manifestL1.status}`);

  const manifest1 = JSON.parse(fs.readFileSync(path.join(tmp, '.change-gate', 'changes', id1, 'manifest.json'), 'utf8'));
  const evidence1 = JSON.parse(fs.readFileSync(path.join(tmp, '.change-gate', 'evidence', `${id1}.json`), 'utf8'));
  if (manifest1.status !== 'closed') throw new Error(`收尾状态错误：${manifest1.status}`);
  if (!evidence1.commands?.length || evidence1.commands[0].exit !== 0) throw new Error('evidence 命令结果错误');
  if (!evidence1.filesHash?.['src/admin/demo.txt']) throw new Error('evidence 缺少文件哈希');

  // 过期检测：verify 后又提交，close 必须拒绝
  const start2 = run([ 'start', '--root', tmp, '--title', '自测过期', '--files', 'src/demo.txt' ]);
  const id2 = /CG-\d{8}-[A-Za-z0-9]{6}/.exec(start2.out)?.[0];
  run([ 'baseline', '--root', tmp, '--id', id2, '--note', '自测基线' ]);
  write('src/demo.txt', 'v3\n');
  git(['add', '.']);
  git(['commit', '-m', `自测过期\n\nChange-Gate: ${id2}`]);
  run([ 'verify', '--root', tmp, '--id', id2 ]);
  write('src/demo.txt', 'v4\n');
  git(['add', '.']);
  git(['commit', '-m', '后续提交']);
  const closeStale = run([ 'close', '--root', tmp, '--id', id2 ], 4);
  if (!closeStale.out.includes('证据已过期')) throw new Error('未识别 stale evidence');

  // 范围漂移：范围外文件被改，audit 必须报 scope_drift
  const start3 = run([ 'start', '--root', tmp, '--title', '自测漂移', '--files', 'src/a.txt' ]);
  const id3 = /CG-\d{8}-[A-Za-z0-9]{6}/.exec(start3.out)?.[0];
  run([ 'baseline', '--root', tmp, '--id', id3, '--note', '自测基线' ]);
  write('src/a.txt', 'a\n');
  write('src/b.txt', 'b\n');
  git(['add', '.']);
  git(['commit', '-m', `自测漂移\n\nChange-Gate: ${id3}`]);
  run([ 'verify', '--root', tmp, '--id', id3 ]);
  run([ 'review', '--root', tmp, '--id', id3, '--reviewer', 'reviewer-bot', '--verdict', 'pass' ]);
  run([ 'close', '--root', tmp, '--id', id3 ]);
  const audit = run([ 'audit', '--root', tmp, '--json', '--since', '30d' ], 3);
  const report = JSON.parse(audit.out.slice(audit.out.indexOf('{')));
  if (!report.issues?.some((item) => item.code === 'scope_drift')) throw new Error('未识别 scope_drift');
  if (!report.issues?.some((item) => item.code === 'stale_evidence')) throw new Error('未识别 stale_evidence');

  // 越界路径与降级必须拒绝
  run([ 'start', '--root', tmp, '--title', '越界', '--files', '../evil.txt' ], 2);
  run([ 'start', '--root', tmp, '--title', '降级', '--tier', 'L0', '--files', 'src/demo.txt' ], 2);

  const report1 = run([ 'report', '--root', tmp, '--id', id1 ]);
  if (!report1.out.includes('报告已写')) throw new Error('report 未生成');
  if (!fs.existsSync(path.join(tmp, 'docs', '04-开发文档', 'change-evidence'))) throw new Error('报告目录不存在');

  console.log('[gate:selftest] OK');
  console.log(`  gate1=${id1} closed · filesHash=${Object.keys(evidence1.filesHash).length}`);
  console.log(`  L1=${idL1} closed (no review required)`);
  console.log(`  stale=${id2} close=4 · drift=${id3} audit=3`);
  console.log('  path-traversal=2 · tier-downgrade=2 · report=ok');
  fs.rmSync(tmp, { recursive: true, force: true });
}

try {
  main();
} catch (error) {
  console.error(`[gate:selftest] FAIL: ${error.message}`);
  console.error(`临时目录保留：${tmp}`);
  process.exit(1);
}
