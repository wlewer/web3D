import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..');
export const CHANGE_ID_RE = /^CG-\d{8}-[A-Za-z0-9]{6}$/;
const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class GateError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function fail(message, exitCode = 2) {
  throw new GateError(message, exitCode);
}

export function nowIso() {
  return new Date().toISOString();
}

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      out._.push(token);
      continue;
    }
    let key = token.slice(2);
    let value = true;
    const eq = key.indexOf('=');
    if (eq >= 0) {
      value = key.slice(eq + 1);
      key = key.slice(0, eq);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      value = argv[++i];
    }
    if (key === 'files') {
      out.files = (out.files || []).concat(splitList(value));
    } else if (key in out) {
      out[key] = [].concat(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function splitList(value) {
  if (value === true || value == null) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function resolveOptions(opts = {}) {
  const root = path.resolve(opts.root || process.env.GATE_ROOT || DEFAULT_ROOT);
  const configPath = path.resolve(root, opts.config || 'config/change-gate.json');
  const workRoot = path.resolve(root, opts.workdir || '.change-gate');
  return {
    root,
    configPath,
    workRoot,
    changesDir: path.join(workRoot, 'changes'),
    evidenceDir: path.join(workRoot, 'evidence'),
    logsDir: path.join(workRoot, 'logs'),
    reportsDir: path.join(root, 'docs', '04-开发文档', 'change-evidence'),
  };
}

export function readJson(file, label = file) {
  if (!fs.existsSync(file)) fail(`找不到 ${label}: ${file}`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    fail(`${label} 不是合法 JSON: ${error.message}`);
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function loadConfig(opts) {
  const config = readJson(opts.configPath, 'change-gate 配置');
  if (!config.tiers || !config.gates || !config.tierGates) {
    fail('change-gate 配置缺少 tiers/gates/tierGates');
  }
  return config;
}

export function manifestPath(opts, id) {
  if (!CHANGE_ID_RE.test(id)) fail(`非法变更单 ID: ${id}`);
  return path.join(opts.changesDir, id, 'manifest.json');
}

export function evidencePath(opts, id) {
  if (!CHANGE_ID_RE.test(id)) fail(`非法变更单 ID: ${id}`);
  return path.join(opts.evidenceDir, `${id}.json`);
}

export function loadManifest(opts, id) {
  return readJson(manifestPath(opts, id), `变更单 ${id}`);
}

export function saveManifest(opts, manifest) {
  manifest.updatedAt = nowIso();
  writeJson(manifestPath(opts, manifest.id), manifest);
  return manifest;
}

export function loadEvidence(opts, id) {
  const file = evidencePath(opts, id);
  if (!fs.existsSync(file)) return null;
  return readJson(file, `证据 ${id}`);
}

export function saveEvidence(opts, evidence) {
  writeJson(evidencePath(opts, evidence.changeId), evidence);
  return evidence;
}

export function listManifests(opts) {
  if (!fs.existsSync(opts.changesDir)) return [];
  const out = [];
  for (const name of fs.readdirSync(opts.changesDir)) {
    if (!CHANGE_ID_RE.test(name)) continue;
    const file = path.join(opts.changesDir, name, 'manifest.json');
    if (!fs.existsSync(file)) continue;
    try {
      out.push(readJson(file, `变更单 ${name}`));
    } catch {
      // 非法单据由 audit 报出；list 不因单个坏文件中断
    }
  }
  return out.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
}

export function makeChangeId() {
  const d = new Date();
  const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (const b of bytes) suffix += ID_ALPHABET[b % ID_ALPHABET.length];
  return `CG-${date}-${suffix}`;
}

export function git(root, args, allowFail = false) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
      windowsHide: true,
    }).trim();
  } catch (error) {
    if (allowFail) return '';
    const detail = String(error.stderr || error.message || error).trim();
    fail(`git ${args.join(' ')} 失败: ${detail}`, 1);
  }
}

export function gitInfo(root) {
  const head = git(root, ['rev-parse', 'HEAD'], true);
  if (!head) fail('当前仓库还没有提交，无法建立变更基线', 1);
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], true) || 'HEAD';
  let owner = git(root, ['config', 'user.name'], true) || process.env.USERNAME || process.env.USER || 'agent';
  owner = owner.trim() || 'agent';
  return { head, branch, owner };
}

export function normalizeRel(root, input) {
  const raw = String(input || '').trim().replace(/\\/g, '/');
  if (!raw) fail('scope.files 不能包含空路径');
  if (path.isAbsolute(raw)) fail(`scope.files 必须是仓库相对路径: ${raw}`);
  const abs = path.resolve(root, raw);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    fail(`scope.files 越出仓库范围: ${raw}`);
  }
  return rel.split(path.sep).join('/');
}

export function normalizeFiles(root, files) {
  return [...new Set((files || []).map((file) => normalizeRel(root, file)))];
}

export function fileHash(root, rel) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return 'missing';
  const raw = fs.readFileSync(abs);
  const isBinary = raw.includes(0);
  const data = isBinary ? raw : Buffer.from(raw.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
  return `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`;
}

export function filesHash(root, files) {
  const out = {};
  for (const file of files || []) out[file] = fileHash(root, file);
  return out;
}

export function sha256(text) {
  return `sha256:${crypto.createHash('sha256').update(text).digest('hex')}`;
}

function globToRegExp(glob) {
  const g = String(glob || '').replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '^';
  for (let i = 0; i < g.length; i += 1) {
    const ch = g[i];
    if (ch === '*') {
      if (g[i + 1] === '*') {
        i += 1;
        if (g[i + 1] === '/') {
          i += 1;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('\\^$+.()|{}[]'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  return new RegExp(`${re}$`);
}

export function matchesAny(file, globs) {
  const rel = String(file || '').replace(/\\/g, '/');
  return (globs || []).some((glob) => globToRegExp(glob).test(rel));
}

export function tierRank(tier) {
  return { L0: 0, L1: 1, L2: 2, L3: 3 }[tier] ?? -1;
}

export function suggestTier(files, config) {
  for (const tier of ['L3', 'L2', 'L1', 'L0']) {
    if ((files || []).some((file) => matchesAny(file, config.tiers[tier]?.paths))) return tier;
  }
  return config.defaultTier || 'L2';
}

export function gatesForTier(tier, config) {
  const ids = config.tierGates?.[tier] || [];
  for (const id of ids) {
    if (!config.gates?.[id]) fail(`tierGates.${tier} 引用了未定义 gate: ${id}`);
  }
  return ids;
}

export function isIgnored(file, config) {
  return matchesAny(file, config.scopeIgnore || []);
}

export function runCommand(root, cmd, cwdRel, timeoutMs, logFile = '') {
  const cwd = path.resolve(root, cwdRel || '.');
  const start = Date.now();
  const result = spawnSync(cmd, {
    cwd,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs || 300000,
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const exit = typeof result.status === 'number' ? result.status : null;
  const error = result.error ? `${result.error.code || ''} ${result.error.message}`.trim() : '';
  if (logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(
      logFile,
      `# cmd: ${cmd}\n# cwd: ${cwd}\n# exit: ${exit}\n# error: ${error}\n\n${output}\n`,
      'utf8',
    );
  }
  return { exit, ms: Date.now() - start, output, error };
}

export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
}

export function tail(text, size = 4000) {
  const clean = stripAnsi(text);
  return clean.length > size ? clean.slice(clean.length - size) : clean;
}

export function changedFiles(root, base, head) {
  if (!base || !head) return { baseValid: false, files: [] };
  const ok = git(root, ['rev-parse', '--verify', `${base}^{commit}`], true);
  if (!ok) return { baseValid: false, files: [] };
  const out = git(root, ['diff', '--name-only', `${base}..${head}`], true);
  return {
    baseValid: true,
    files: out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
  };
}

export function formatDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toISOString().replace('T', ' ').slice(0, 19);
}

export function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
