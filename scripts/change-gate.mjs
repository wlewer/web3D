#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  GateError, fail, nowIso, parseArgs, resolveOptions, loadConfig, manifestPath,
  evidencePath, loadManifest, saveManifest, loadEvidence, saveEvidence, listManifests,
  makeChangeId, gitInfo, normalizeFiles, filesHash, sha256, suggestTier, tierRank,
  gatesForTier, isIgnored, runCommand, tail, changedFiles, formatDate, printJson, splitList,
} from './change-gate-lib.mjs';

const HELP = `Web3D Change Gate（本地闸门，P1）

用法:
  node scripts/change-gate.mjs <command> [options]

命令:
  start      建立变更单（默认按路径建议分级）
  baseline   记录改前基线（可 --run 执行基线命令）
  verify     按 tierGates 跑白名单门禁，写 evidence
  review     记录独立复核结论（L2+ 必填）
  close      校验证据/HEAD/文件哈希/复核后收尾
  audit      只读审计过期、失败、范围漂移
  report     生成人读证据 Markdown
  list       列出变更单
  status     查看单个变更单与证据摘要

通用:
  --root <dir>        仓库根（默认脚本上一级；测试可用）
  --config <file>     配置文件（默认 config/change-gate.json）
  --workdir <dir>     工作目录（默认 .change-gate）
  --json              机器可读输出

start:    --title <t> [--tier L0..L3] [--files a,b] [--intent bugfix]
          [--owner name] [--goal text] [--acceptance text] [--steps a,b]
          [--out-of-scope a,b] [--note text] [--rollback text]
baseline: --id <id> [--kind probe|test|metric|manual] [--command cmd]
          [--expected text] [--note text] [--run]
verify:   --id <id>
review:   --id <id> --reviewer <name> [--verdict pass|fail] [--note text]
close:    --id <id>
audit:    [--id <id>] [--since 7d] [--json]
report:   --id <id> [--stdout]
list:     [--status s] [--tier L2] [--json]

退出码: 0 通过；1 工具错误；2 缺单/缺证据；3 门禁失败/范围漂移；4 证据过期。
`;

const one = (value) => (Array.isArray(value) ? value[value.length - 1] : value);
const has = (list, value) => Array.isArray(list) && list.includes(value);

function requireId(args) {
  const id = one(args.id) || args._[0];
  if (!id) fail('缺少 --id <变更单 ID>');
  return String(id);
}

function requireTitle(args) {
  const title = String(one(args.title) || args._[1] || '').trim();
  if (title.length < 2) fail('缺少 --title（至少 2 个字）');
  return title;
}

function requireTier(tier) {
  const value = String(tier || '').toUpperCase();
  if (!['L0', 'L1', 'L2', 'L3'].includes(value)) fail(`非法分级: ${tier}`);
  return value;
}

function safeName(id) {
  return String(id).replace(/[^A-Za-z0-9._-]/g, '_');
}

function cmdStart(args, opts, config) {
  const title = requireTitle(args);
  const files = normalizeFiles(opts.root, args.files || []);
  const suggested = suggestTier(files, config);
  const tier = one(args.tier) ? requireTier(one(args.tier)) : suggested;
  if (tierRank(tier) < tierRank(suggested)) {
    fail(`分级只能升不能降：按路径建议 ${suggested}，不能建 ${tier}`);
  }
  const info = gitInfo(opts.root);
  let id = makeChangeId();
  for (let i = 0; i < 8 && fs.existsSync(path.dirname(manifestPath(opts, id))); i += 1) id = makeChangeId();
  const spec = one(args.goal) || one(args.acceptance)
    ? {
      goal: String(one(args.goal) || ''),
      nonGoals: splitList(one(args['non-goals'])),
      acceptance: String(one(args.acceptance) || ''),
    }
    : null;
  const steps = splitList(one(args.steps));
  const manifest = {
    version: 1,
    id,
    title,
    tier,
    status: 'draft',
    intent: String(one(args.intent) || 'change'),
    owner: String(one(args.owner) || info.owner),
    branch: info.branch,
    baseCommit: info.head,
    startedAt: nowIso(),
    closedAt: null,
    scope: {
      files,
      outOfScope: splitList(one(args['out-of-scope'])),
    },
    baseline: null,
    spec,
    plan: steps.length ? { steps } : null,
    gates: gatesForTier(tier, config),
    review: null,
    rollback: String(one(args.rollback) || ''),
    notes: String(one(args.note) || ''),
  };
  saveManifest(opts, manifest);
  if (one(args.json)) {
    printJson({ id, tier, status: manifest.status, path: manifestPath(opts, id) });
  } else {
    console.log(`[change-gate] 已建单 ${id} · ${tier} · draft`);
    console.log(`  ${manifestPath(opts, id)}`);
    if (tier !== 'L0') {
      console.log(`  下一步: npm run gate:baseline -- --id ${id} --command "<复现命令>" --expected "<坏值/现象>"`);
    }
    if (tier === 'L2' || tier === 'L3') {
      console.log('  注意: L2+ 需补 spec/plan 与独立复核；建议同时写 --goal/--acceptance。');
    }
    if (tier === 'L3' && !manifest.rollback) {
      console.log('  注意: L3 收尾前必须补 --rollback（回滚方案）。');
    }
  }
}

function cmdBaseline(args, opts, config) {
  const id = requireId(args);
  const manifest = loadManifest(opts, id);
  const command = String(one(args.command) || '');
  const expected = String(one(args.expected) || '');
  const note = String(one(args.note) || '');
  if (!command && !expected && !note) fail('baseline 至少需要 --command / --expected / --note 之一');
  const baseline = {
    kind: String(one(args.kind) || 'probe'),
    command,
    expected,
    note,
    capturedAt: nowIso(),
    exit: null,
    tail: '',
  };
  if (command && one(args.run)) {
    const logFile = path.join(opts.logsDir, safeName(id), 'baseline.log');
    const result = runCommand(opts.root, command, '.', 600000, logFile);
    baseline.exit = result.exit;
    baseline.tail = tail(result.output);
    console.log(`[change-gate] 基线命令退出码: ${result.exit}${result.error ? ` (${result.error})` : ''}`);
  }
  manifest.baseline = baseline;
  if (manifest.status === 'draft' || manifest.status === 'spec' || manifest.status === 'plan') {
    manifest.status = 'implement';
  }
  saveManifest(opts, manifest);
  console.log(`[change-gate] 已记录基线 ${id} · ${baseline.kind} · status=${manifest.status}`);
}

function commandList(manifest, config) {
  const ids = Array.isArray(manifest.gates) && manifest.gates.length
    ? manifest.gates.map(String)
    : gatesForTier(manifest.tier, config);
  for (const id of ids) {
    if (!config.gates[id]) fail(`变更单引用了未定义 gate: ${id}`);
  }
  return ids;
}

function cmdVerify(args, opts, config) {
  const id = requireId(args);
  const manifest = loadManifest(opts, id);
  if (has(config.requireBaseline, manifest.tier) && !manifest.baseline) {
    fail('缺少改前基线，不能 verify；先运行 gate:baseline', 2);
  }
  if (manifest.tier !== 'L0' && (!manifest.scope?.files || manifest.scope.files.length === 0)) {
    fail('scope.files 为空，不能 verify；先补变更范围', 2);
  }
  const info = gitInfo(opts.root);
  const commands = [];
  const checks = [];
  let failed = false;
  for (const gateId of commandList(manifest, config)) {
    const def = config.gates[gateId];
    const logFile = path.join(opts.logsDir, safeName(id), `${safeName(gateId)}.log`);
    process.stdout.write(`  · ${gateId} ... `);
    const result = runCommand(opts.root, def.cmd, def.cwd || '.', def.timeoutMs, logFile);
    const ok = result.exit === 0;
    if (!ok) failed = true;
    commands.push({
      id: gateId,
      cmd: def.cmd,
      cwd: def.cwd || '.',
      exit: result.exit,
      ms: result.ms,
      tail: tail(result.output),
      logSha256: sha256(result.output),
      logPath: path.relative(opts.root, logFile).split(path.sep).join('/'),
    });
    checks.push({
      id: gateId,
      required: true,
      status: ok ? 'pass' : 'fail',
      detail: ok ? `${result.ms}ms` : `exit=${result.exit}${result.error ? ` ${result.error}` : ''}`,
    });
    console.log(ok ? `✓ ${result.ms}ms` : `✗ exit=${result.exit}`);
  }
  const evidence = {
    version: 1,
    changeId: id,
    tier: manifest.tier,
    baseCommit: manifest.baseCommit,
    headCommit: info.head,
    branch: info.branch,
    createdAt: nowIso(),
    env: { os: process.platform, arch: process.arch, node: process.version },
    commands,
    checks,
    filesHash: filesHash(opts.root, manifest.scope?.files || []),
    review: null,
  };
  saveEvidence(opts, evidence);
  manifest.status = failed ? 'blocked' : (has(config.requireReview, manifest.tier) ? 'review' : 'verify');
  manifest.verifiedAt = evidence.createdAt;
  manifest.headCommit = evidence.headCommit;
  saveManifest(opts, manifest);
  console.log(`[change-gate] evidence 已写 ${evidencePath(opts, id)} · status=${manifest.status}`);
  if (failed) fail('存在必跑项失败，不能宣称完成', 3);
}

function cmdReview(args, opts, config) {
  const id = requireId(args);
  const reviewer = String(one(args.reviewer) || '').trim();
  if (!reviewer) fail('缺少 --reviewer');
  const verdict = String(one(args.verdict) || 'pass').toLowerCase();
  if (!['pass', 'fail'].includes(verdict)) fail('--verdict 只能是 pass/fail');
  const manifest = loadManifest(opts, id);
  const evidence = loadEvidence(opts, id);
  if (!evidence) fail('还没有 evidence，先 verify', 2);
  if (has(config.reviewerNotOwner, manifest.tier) && reviewer === manifest.owner) {
    fail('独立复核人不能等于变更单 owner', 2);
  }
  const review = { reviewer, verdict, note: String(one(args.note) || ''), at: nowIso() };
  manifest.review = review;
  evidence.review = review;
  saveEvidence(opts, evidence);
  manifest.status = verdict === 'pass' ? 'review' : 'blocked';
  saveManifest(opts, manifest);
  console.log(`[change-gate] 复核 ${verdict} · ${reviewer} · status=${manifest.status}`);
}

function cmdClose(args, opts, config) {
  const id = requireId(args);
  const manifest = loadManifest(opts, id);
  const evidence = loadEvidence(opts, id);
  if (!evidence) fail('缺少 evidence，不能收尾', 2);
  if (has(config.requireBaseline, manifest.tier) && !manifest.baseline) fail('缺少改前基线，不能收尾', 2);
  const failed = (evidence.checks || []).filter((check) => check.required && check.status !== 'pass');
  if (failed.length) fail(`必跑项未通过：${failed.map((item) => item.id).join('、')}`, 3);
  const info = gitInfo(opts.root);
  if (evidence.headCommit !== info.head) {
    fail(`证据已过期：evidence.headCommit=${evidence.headCommit}，当前 HEAD=${info.head}。提交后重跑 verify 再 close。`, 4);
  }
  if (has(config.requireReview, manifest.tier)) {
    if (!manifest.review || manifest.review.verdict !== 'pass') fail('L2+ 必须先完成独立复核', 2);
    if (has(config.reviewerNotOwner, manifest.tier) && manifest.review.reviewer === manifest.owner) {
      fail('复核人不能等于 owner', 2);
    }
  }
  if (has(['L2', 'L3'], manifest.tier)) {
    if (!String(manifest.spec?.goal || '').trim() || !String(manifest.spec?.acceptance || '').trim()) {
      fail('L2+ 缺少规格：必须在 manifest 写 spec.goal 与 spec.acceptance', 2);
    }
    if (!Array.isArray(manifest.plan?.steps) || manifest.plan.steps.length === 0) {
      fail('L2+ 缺少计划：必须在 manifest 写 plan.steps', 2);
    }
  }
  if (manifest.tier === 'L3' && !String(manifest.rollback || '').trim()) {
    fail('L3 缺少回滚方案：必须在 manifest 写 rollback', 2);
  }
  const current = filesHash(opts.root, manifest.scope?.files || []);
  const stale = [];
  for (const [file, hash] of Object.entries(evidence.filesHash || {})) {
    if (current[file] !== hash) stale.push(file);
  }
  if (stale.length) fail(`证据已过期，文件已变化：${stale.join('、')}。重跑 verify。`, 4);
  manifest.status = 'closed';
  manifest.closedAt = nowIso();
  manifest.headCommit = info.head;
  saveManifest(opts, manifest);
  console.log(`[change-gate] 已收尾 ${id} · HEAD=${info.head.slice(0, 10)} · closed`);
  console.log(`  报告: npm run gate:report -- --id ${id}`);
}

function parseSince(value) {
  const raw = String(value || '30d').trim();
  const m = /^(\d+)\s*([hd])$/i.exec(raw);
  if (!m) fail(`--since 只支持 7d / 24h，收到: ${raw}`);
  return Number(m[1]) * (m[2].toLowerCase() === 'd' ? 86400000 : 3600000);
}

function cmdAudit(args, opts, config) {
  const idFilter = one(args.id) ? requireId(args) : '';
  const sinceMs = parseSince(one(args.since) || '30d');
  const cutoff = Date.now() - sinceMs;
  const info = gitInfo(opts.root);
  const manifests = listManifests(opts).filter((m) => !idFilter || m.id === idFilter);
  const issues = [];
  let checked = 0;
  for (const manifest of manifests) {
    const started = new Date(manifest.startedAt || 0).getTime();
    if (cutoff && started && started < cutoff) continue;
    checked += 1;
    const tier = manifest.tier || 'L2';
    const ageHours = started ? (Date.now() - started) / 3600000 : 0;
    const limit = config.openTooLongHours?.[tier] ?? 168;
    if (manifest.status !== 'closed' && manifest.status !== 'rolled-back' && ageHours > limit) {
      issues.push({
        change_id: manifest.id, code: 'open_too_long', severity: 'medium',
        detail: `${tier} 已打开 ${ageHours.toFixed(1)}h（阈值 ${limit}h），status=${manifest.status}`,
      });
    }
    const evidence = loadEvidence(opts, manifest.id);
    if (!evidence && ['verify', 'review', 'closed'].includes(manifest.status)) {
      issues.push({ change_id: manifest.id, code: 'evidence_missing', severity: 'high', detail: '状态需要证据但 evidence 缺失' });
    }
    if (evidence) {
      const bad = (evidence.commands || []).filter((cmd) => cmd.exit !== 0);
      if (bad.length) {
        issues.push({
          change_id: manifest.id, code: 'verify_failed', severity: 'high',
          detail: `必跑项失败：${bad.map((cmd) => `${cmd.id}(exit=${cmd.exit})`).join('、')}`,
        });
      }
      if (manifest.status !== 'closed') {
        if (evidence.headCommit && evidence.headCommit !== info.head) {
          issues.push({
            change_id: manifest.id, code: 'stale_evidence', severity: 'high',
            detail: `evidence.headCommit=${evidence.headCommit.slice(0, 10)} ≠ HEAD=${info.head.slice(0, 10)}`,
          });
        }
        const current = filesHash(opts.root, manifest.scope?.files || []);
        const changed = Object.entries(evidence.filesHash || {}).filter(([file, hash]) => current[file] !== hash);
        if (changed.length) {
          issues.push({
            change_id: manifest.id, code: 'stale_evidence', severity: 'high',
            detail: `文件已变化：${changed.map(([file]) => file).join('、')}`,
          });
        }
      }
      if (manifest.status === 'closed' && has(config.requireReview, tier)) {
        if (!manifest.review || manifest.review.verdict !== 'pass') {
          issues.push({ change_id: manifest.id, code: 'review_missing', severity: 'high', detail: 'closed 但没有通过的独立复核' });
        }
      }
      const end = manifest.status === 'closed' && evidence.headCommit ? evidence.headCommit : info.head;
      const diff = changedFiles(opts.root, manifest.baseCommit, end);
      if (!diff.baseValid) {
        issues.push({ change_id: manifest.id, code: 'base_missing', severity: 'medium', detail: `baseCommit 不存在: ${manifest.baseCommit}` });
      } else {
        const scope = manifest.scope?.files || [];
        const drift = diff.files.filter((file) => !scope.includes(file) && !isIgnored(file, config));
        if (drift.length) {
          issues.push({
            change_id: manifest.id, code: 'scope_drift', severity: 'high',
            detail: `范围外改动：${drift.slice(0, 8).join('、')}${drift.length > 8 ? ' …' : ''}`,
          });
        }
      }
    }
  }
  const counts = issues.reduce((acc, item) => {
    acc[item.code] = (acc[item.code] || 0) + 1;
    return acc;
  }, {});
  const report = { checked, clean: issues.length === 0, counts, issues };
  if (one(args.json)) printJson(report);
  else {
    console.log(`[change-gate] 审计 ${checked} 单 · ${issues.length ? `${issues.length} 个问题` : '干净'}`);
    for (const item of issues) console.log(`  - ${item.change_id} ${item.code}: ${item.detail}`);
  }
  if (issues.some((item) => item.code === 'verify_failed' || item.code === 'scope_drift')) process.exitCode = 3;
  else if (issues.some((item) => item.code === 'stale_evidence')) process.exitCode = 4;
  else if (issues.length) process.exitCode = 2;
}

function cmdReport(args, opts) {
  const id = requireId(args);
  const manifest = loadManifest(opts, id);
  const evidence = loadEvidence(opts, id);
  const lines = [];
  lines.push(`# ${manifest.title}`, '');
  lines.push(`- 变更单：\`${manifest.id}\``);
  lines.push(`- 分级：${manifest.tier}`);
  lines.push(`- 状态：${manifest.status}`);
  lines.push(`- 负责人：${manifest.owner}`);
  lines.push(`- 分支：${manifest.branch || '-'}`);
  lines.push(`- 基线：\`${manifest.baseCommit || '-'}\``);
  lines.push(`- 收尾 HEAD：\`${manifest.headCommit || '-'}\``);
  lines.push(`- 开始：${formatDate(manifest.startedAt)}`);
  lines.push(`- 收尾：${formatDate(manifest.closedAt)}`);
  lines.push('');
  lines.push('## 范围', '');
  for (const file of manifest.scope?.files || []) lines.push(`- \`${file}\``);
  if (!(manifest.scope?.files || []).length) lines.push('- （未填写）');
  if (manifest.scope?.outOfScope?.length) {
    lines.push('', '不做：');
    for (const item of manifest.scope.outOfScope) lines.push(`- ${item}`);
  }
  if (manifest.spec) {
    lines.push('', '## 规格', '');
    if (manifest.spec.goal) lines.push(`- 目标：${manifest.spec.goal}`);
    if (manifest.spec.acceptance) lines.push(`- 验收：${manifest.spec.acceptance}`);
    if (manifest.spec.nonGoals?.length) lines.push(`- 非目标：${manifest.spec.nonGoals.join('；')}`);
  }
  if (manifest.plan?.steps?.length) {
    lines.push('', '## 计划', '');
    manifest.plan.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
  }
  lines.push('', '## 基线', '');
  if (manifest.baseline) {
    lines.push(`- 类型：${manifest.baseline.kind}`);
    if (manifest.baseline.command) lines.push(`- 命令：\`${manifest.baseline.command}\``);
    if (manifest.baseline.expected) lines.push(`- 预期失败/坏值：${manifest.baseline.expected}`);
    if (manifest.baseline.note) lines.push(`- 说明：${manifest.baseline.note}`);
    if (manifest.baseline.exit != null) lines.push(`- 基线退出码：${manifest.baseline.exit}`);
  } else lines.push('- （未记录）');
  lines.push('', '## 门禁', '');
  if (evidence) {
    lines.push('| gate | 结果 | 退出码 | 耗时 |', '|:---|:---|:--:|--:|');
    for (const cmd of evidence.commands || []) {
      lines.push(`| ${cmd.id} | ${cmd.exit === 0 ? '通过' : '失败'} | ${cmd.exit ?? '-'} | ${cmd.ms}ms |`);
    }
    if (!(evidence.commands || []).length) lines.push('| （无） | - | - | - |');
  } else lines.push('（无 evidence）');
  lines.push('', '## 复核', '');
  if (manifest.review) {
    lines.push(`- 结论：${manifest.review.verdict}`);
    lines.push(`- 复核人：${manifest.review.reviewer}`);
    if (manifest.review.note) lines.push(`- 说明：${manifest.review.note}`);
  } else lines.push('- （未复核）');
  if (evidence?.filesHash && Object.keys(evidence.filesHash).length) {
    lines.push('', '## 文件哈希', '');
    for (const [file, hash] of Object.entries(evidence.filesHash)) lines.push(`- \`${file}\` ${hash}`);
  }
  if (manifest.notes) lines.push('', '## 备注', '', manifest.notes);
  const text = `${lines.join('\n')}\n`;
  if (one(args.stdout)) {
    process.stdout.write(text);
    return;
  }
  const date = String(manifest.startedAt || nowIso()).slice(0, 10);
  const out = path.join(opts.reportsDir, `${date}-${manifest.id}.md`);
  fs.mkdirSync(opts.reportsDir, { recursive: true });
  fs.writeFileSync(out, text, 'utf8');
  console.log(`[change-gate] 报告已写 ${out}`);
}

function cmdList(args, opts) {
  const status = String(one(args.status) || '');
  const tier = String(one(args.tier) || '').toUpperCase();
  const rows = listManifests(opts).filter((m) => (!status || m.status === status) && (!tier || m.tier === tier));
  if (one(args.json)) {
    printJson({ items: rows.map((m) => ({ id: m.id, tier: m.tier, status: m.status, title: m.title, owner: m.owner, startedAt: m.startedAt })) });
    return;
  }
  console.log('ID                        TIER STATUS     TITLE');
  for (const m of rows) {
    console.log(`${m.id.padEnd(25)} ${String(m.tier).padEnd(4)} ${String(m.status).padEnd(10)} ${m.title}`);
  }
  if (!rows.length) console.log('（暂无变更单）');
}

function cmdStatus(args, opts) {
  const id = requireId(args);
  const manifest = loadManifest(opts, id);
  const evidence = loadEvidence(opts, id);
  printJson({ manifest, evidence });
}

async function main() {
  const [command = 'help', ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (command === 'help' || command === '--help' || one(args.help)) {
    process.stdout.write(HELP);
    return;
  }
  const opts = resolveOptions(args);
  const config = loadConfig(opts);
  const commands = {
    start: cmdStart,
    baseline: cmdBaseline,
    verify: cmdVerify,
    review: cmdReview,
    close: cmdClose,
    audit: cmdAudit,
    report: cmdReport,
    list: cmdList,
    status: cmdStatus,
  };
  const run = commands[command];
  if (!run) fail(`未知命令: ${command}\n\n${HELP}`, 1);
  await run(args, opts, config);
}

main().catch((error) => {
  const code = error instanceof GateError ? error.exitCode : 1;
  console.error(`[change-gate] ${error.message}`);
  process.exit(code);
});
