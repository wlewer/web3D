#!/usr/bin/env node
/**
 * batch-build-lod.mjs —— Streamed SOG 批量转换 + 规模分流（技术文档 §9.3 / §9.8）
 *
 * 分流规则（PlayCanvas 官方阈值）：
 *   点数 >= 1,000,000 → 分级流式 Streamed SOG（build-multi-lod-v4.mjs → lod-meta.json + N_N/ 分块）
 *   点数 <  1,000,000 → 单文件 SOG（splat-transform CLI → model.sog，靠体积优势整体快开）
 *
 * 为何分流：小模型强转 Streamed SOG 不会更快（低 LOD 块收益被分块索引开销抵消），
 * 且增加存储/转换成本。分流由调用方（本脚本）实现——build-multi-lod-v4.mjs 无条件产 3 级。
 *
 * 用法:
 *   node scripts/batch-build-lod.mjs [modelsRoot] [--dry-run] [--force] [--min-lod=1000000]
 *
 * 参数:
 *   modelsRoot   模型根目录（默认 models/supersplat），其下每个子目录为一个模型
 *   --dry-run    只输出分流决策，不执行转换
 *   --force      已存在产物也重新转换（默认跳过）
 *   --min-lod    走分级流式的最小点数（默认 1000000）
 */

import { existsSync, readdirSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const LOD_SCRIPT = join(REPO_ROOT, 'scripts', 'build-multi-lod-v4.mjs');
const ST_CLI = join(REPO_ROOT, 'node_modules', '@playcanvas', 'splat-transform', 'bin', 'cli.mjs');

// ── 参数解析 ────────────────────────────────────────────────
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const dryRun = flags.has('--dry-run');
const force = flags.has('--force');
const minLodArg = args.find((a) => a.startsWith('--min-lod='));
const MIN_LOD = minLodArg ? Number(minLodArg.split('=')[1]) : 1_000_000;
const rootArg = args.find((a) => !a.startsWith('--'));
const MODELS_ROOT = resolve(REPO_ROOT, rootArg || 'models/supersplat');

// 透传给 build-multi-lod-v4.mjs 的可选参数（不传时由该脚本使用自身默认，行为不变）
const FORWARD_PREFIXES = ['--chunk-count', '--chunk-extent', '--iterations', '--ratios'];
const lodArgs = args.filter((a) => FORWARD_PREFIXES.some((p) => a.startsWith(`${p}=`)));

// 可选：从后台拉取 LOD 转换默认配置（需提供 --backend URL），让批量与后台界面保持一致
// 不传时回退脚本内置默认，离线 / 单机场景仍可用
const backendArg = args.find((a) => a.startsWith('--backend='));
const BACKEND_URL = backendArg ? backendArg.slice('--backend='.length) : '';

function log(obj) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...obj }));
}

/** 从后台拉取 LOD 转换默认配置（需 --backend=URL）；失败或未提供返回 null */
async function loadRemoteConfig() {
  if (!BACKEND_URL) return null;
  try {
    const url = BACKEND_URL.replace(/\/$/, '') + '/api/v1/settings/lod-convert-defaults';
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return data?.value || null;
  } catch (e) {
    log({ kind: 'warn', message: `后台配置拉取失败，回退脚本默认: ${e.message}` });
    return null;
  }
}

/** 把后台配置对象转成 build-multi-lod-v4.mjs 的 CLI 参数数组 */
function cfgToArgs(cfg) {
  if (!cfg) return [];
  const out = [];
  if (cfg.chunk_count) out.push(`--chunk-count=${cfg.chunk_count}`);
  if (cfg.chunk_extent) out.push(`--chunk-extent=${cfg.chunk_extent}`);
  if (Array.isArray(cfg.lod_ratios) && cfg.lod_ratios.length >= 2) {
    out.push('--ratios=' + cfg.lod_ratios.join(','));
  }
  if (cfg.iterations) out.push(`--iterations=${cfg.iterations}`);
  return out;
}

/** 合并策略：CLI 显式传参 > 后台配置；同名键 CLI 优先 */
function mergeLodArgs(remoteCfg, cliArgs) {
  const cliKeys = new Set(cliArgs.map((a) => a.split('=')[0]));
  const remote = cfgToArgs(remoteCfg).filter((a) => !cliKeys.has(a.split('=')[0]));
  return [...remote, ...cliArgs];
}

/**
 * 前置自检：LOD 转换依赖 splat-transform >= 3.0 的库 API。
 * 实测 1.10.2 / 2.4.0 均无 decimateSource/stackLods/writeLodSource，
 * 不自检会让 build-multi-lod-v4.mjs 在 import 后直接 TypeError。
 */
async function checkToolchain() {
  if (!existsSync(LOD_SCRIPT)) {
    log({ kind: 'fatal', message: `LOD 脚本不存在: ${LOD_SCRIPT}` });
    process.exit(2);
  }
  let version = 'unknown';
  let missing = [];
  try {
    const mod = await import('@playcanvas/splat-transform');
    // 包未暴露 package.json，用 API 面探测版本能力
    const required = [
      'readPly', 'decimateSource', 'stackLods', 'writeLodSource',
      'createChunkDataPool', 'materializeToDataTable', 'dataTableToChunkSource',
    ];
    missing = required.filter((k) => typeof mod[k] !== 'function');
  } catch (e) {
    log({ kind: 'fatal', message: '无法加载 @playcanvas/splat-transform', error: e.message });
    process.exit(2);
  }
  if (missing.length) {
    log({
      kind: 'fatal',
      message: 'splat-transform 版本过低，缺少 LOD API，无法生成分级流式产物',
      missing,
      hint: '请在仓库根目录执行: npm install（根 package.json 已锁定 @playcanvas/splat-transform 3.2.0）',
    });
    process.exit(2);
  }
  // CLI 用于小模型分支（单文件 .sog）
  const cli = existsSync(ST_CLI) ? { cmd: process.execPath, args: [ST_CLI] } : { cmd: 'splat-transform', args: [] };
  const probe = spawnSync(cli.cmd, [...cli.args, '--version'], { encoding: 'utf8' });
  version = (probe.stdout || probe.stderr || '').trim().split('\n')[0] || 'unknown';
  log({ kind: 'toolchain', lodApi: 'ok', cli: version, cliPath: existsSync(ST_CLI) ? ST_CLI : 'splat-transform(PATH)' });
  return cli;
}

/**
 * 读取 PLY 头部顶点数（element vertex N），避免加载整个大文件。
 */
function probeSplatCount(plyPath) {
  const HEAD = 65536;
  const fd = openSync(plyPath, 'r');
  try {
    const buf = Buffer.alloc(HEAD);
    const n = readSync(fd, buf, 0, HEAD, 0);
    const head = buf.subarray(0, n).toString('latin1');
    const m = /element\s+vertex\s+(\d+)/i.exec(head);
    return m ? Number(m[1]) : null;
  } finally {
    closeSync(fd);
  }
}

function findPly(dir) {
  const preferred = join(dir, 'output.ply');
  if (existsSync(preferred)) return preferred;
  const plies = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.ply'));
  return plies.length ? join(dir, plies[0]) : null;
}

function run(cmd, args, label) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const ms = Date.now() - t0;
  return {
    ok: r.status === 0,
    ms,
    label,
    tail: ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-3).join(' | '),
  };
}

// ── 主流程 ──────────────────────────────────────────────────
const cli = await checkToolchain();

// ★ 与后台配置联动：需 --backend=URL；CLI 显式参数优先于后台值
const remoteCfg = await loadRemoteConfig();
const finalLodArgs = mergeLodArgs(remoteCfg, lodArgs);
if (remoteCfg) {
  log({ kind: 'config-source', source: 'backend', url: BACKEND_URL, mergedArgs: finalLodArgs });
}

if (!existsSync(MODELS_ROOT)) {
  log({ kind: 'fatal', message: `模型根目录不存在: ${MODELS_ROOT}` });
  process.exit(2);
}

const dirs = readdirSync(MODELS_ROOT, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => join(MODELS_ROOT, d.name));

log({ kind: 'start', root: MODELS_ROOT, dirs: dirs.length, minLod: MIN_LOD, dryRun, force });

const summary = [];
for (const dir of dirs) {
  const id = basename(dir);
  const ply = findPly(dir);
  if (!ply) continue; // 无源 PLY，跳过

  const lodMeta = join(dir, 'lod-meta.json');
  const sogFile = join(dir, 'model.sog');
  const hasLod = existsSync(lodMeta);
  const hasSog = existsSync(sogFile);

  const splats = probeSplatCount(ply);
  if (splats === null) {
    log({ kind: 'warn', id, message: '无法从 PLY 头部解析点数，跳过', ply });
    summary.push({ id, splats: null, decision: 'skip', reason: 'probe-failed' });
    continue;
  }

  const decision = splats >= MIN_LOD ? 'lod' : 'sog';
  const plyMB = Number((statSync(ply).size / 1048576).toFixed(2));

  if (decision === 'lod') {
    if (hasLod && !force) {
      log({ kind: 'skip', id, decision, reason: 'lod-meta.json 已存在', splats });
      summary.push({ id, splats, decision: 'skip', reason: 'exists' });
      continue;
    }
    if (dryRun) {
      log({ kind: 'plan', id, decision, splats, plyMB, cmd: `node scripts/build-multi-lod-v4.mjs ${dir}${finalLodArgs.length ? ' ' + finalLodArgs.join(' ') : ''}` });
      summary.push({ id, splats, decision, status: 'planned' });
      continue;
    }
    const r = run(process.execPath, [LOD_SCRIPT, dir, ...finalLodArgs], 'sog-lod');
    log({ kind: r.ok ? 'ok' : 'fail', id, decision, splats, plyMB, ms: r.ms, tail: r.tail });
    summary.push({ id, splats, decision, status: r.ok ? 'ok' : 'fail', ms: r.ms });
  } else {
    if (hasSog && !force) {
      log({ kind: 'skip', id, decision, reason: 'model.sog 已存在', splats });
      summary.push({ id, splats, decision: 'skip', reason: 'exists' });
      continue;
    }
    // 单文件 SOG：-i 1（1 次迭代，与后端 _convert_splat 的 .sog 分支一致）
    const cmdArgs = [...cli.args, ply, sogFile, '-i', '1'];
    if (dryRun) {
      log({ kind: 'plan', id, decision, splats, plyMB, cmd: `${cli.cmd} ${cmdArgs.join(' ')}` });
      summary.push({ id, splats, decision, status: 'planned' });
      continue;
    }
    const r = run(cli.cmd, cmdArgs, 'sog');
    log({ kind: r.ok ? 'ok' : 'fail', id, decision, splats, plyMB, ms: r.ms, tail: r.tail });
    summary.push({ id, splats, decision, status: r.ok ? 'ok' : 'fail', ms: r.ms });
  }
}

const ok = summary.filter((s) => s.status === 'ok').length;
const failed = summary.filter((s) => s.status === 'fail').length;
const skipped = summary.filter((s) => s.decision === 'skip').length;
const planned = summary.filter((s) => s.status === 'planned').length;

log({ kind: 'summary', ok, failed, skipped, planned, total: summary.length, items: summary });
process.exit(failed > 0 ? 1 : 0);
