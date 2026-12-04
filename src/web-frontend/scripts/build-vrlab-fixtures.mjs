#!/usr/bin/env node
/**
 * 瓦片夹具一键重建（M1，2026-11-28）
 * ---------------------------------------------------------------------------
 * 背景：8 个 verify-vrlab-* 门禁曾因夹具丢失（public/vrlab-tiles 为空）全部失效，
 *       而 Vite 8 不服务 public/vrlab-* 下新增文件（watch.ignored + 目录缓存），
 *       所以产物必须放 backend/static/_vrlab-verify/ 并经 /app/... 提供。
 *
 * 本脚本把"手工做过的步骤"固化：
 *   ① 源资产 → PLY（splat-transform，取最精层）
 *   ② 切块 + 多档抽稀（gen-vrlab-tiles.mjs）
 *   ③ 生成 GPU v3 量化包（gen-vrlab-webgpu-tiles.mjs）
 *   ④ 发布到 backend/static/_vrlab-verify/<name>[-gpu]/（可被 /app/... 访问）
 *   ⑤ 生成规模夹具（24×24 网格，gen-vrlab-scale-fixture.mjs）+ 修正相对 URL
 *
 * 用法：
 *   node scripts/build-vrlab-fixtures.mjs --verify     # 只检查现有夹具是否齐（快，CI 用）
 *   node scripts/build-vrlab-fixtures.mjs --all        # 全量重建（约 5–10 分钟）
 *   node scripts/build-vrlab-fixtures.mjs --only=gpu   # 只重建 GPU 基础夹具
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES, fixtureUrl, fixtureDisk } from './lib/fixtures.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '..');
const REPO = resolve(WEB, '../..');
const STATIC = resolve(REPO, 'backend/static');
const PUBLIC_TILES = resolve(WEB, 'public/vrlab-tiles');

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).split('=')[1];
const has = (k) => process.argv.includes(`--${k}`);
const VERIFY = has('verify');

function log(m) { console.log('  ' + m); }
function must(cmd, args) { execFileSync(cmd, args, { cwd: WEB, stdio: 'inherit' }); }

function ensurePub(name) { mkdirSync(join(PUBLIC_TILES, name), { recursive: true }); }

function copyToStatic(srcFile, dstFile) {
  mkdirSync(dirname(dstFile), { recursive: true });
  copyFileSync(srcFile, dstFile);
}

function staticSize(p) {
  if (!existsSync(p)) return 0;
  let total = 0;
  for (const e of readdirSync(p, { withFileTypes: true })) {
    const f = join(p, e.name);
    total += e.isDirectory() ? staticSize(f) : statSync(f).size;
  }
  return total;
}

// ── ① 检查 ────────────────────────────────────────────────────────────────
function verify() {
  let bad = 0;
  for (const [kind, f] of Object.entries(FIXTURES)) {
    const url = fixtureUrl(kind);
    const ok = existsSync(fixtureDisk(url));
    log(`${ok ? '✓' : '✗'} ${kind.padEnd(10)} ${url}`);
    if (!ok) bad += 1;
  }
  const size = staticSize(resolve(STATIC, '_vrlab-verify'));
  log(`夹具总占用 ${(size / 1048576).toFixed(0)} MB`);
  return bad === 0;
}

// ── ② 基础 GPU 夹具（euro-d50-fine：37 块 × 3 档 + 4 档版）────────────────
function buildBase() {
  const ply = resolve(STATIC, '_vrlab-verify/euro-d50-full.ply');
  if (!existsSync(ply)) {
    log('① 源 → PLY …');
    must('node', ['../../node_modules/@playcanvas/splat-transform/bin/cli.mjs',
      'public/vrlab-sog/euro-d50/lod-meta.json', '-L', '0', ply, '-g', 'cpu']);
  }
  for (const [name, extra] of [['euro-d50-fine', ['--chunk=40', '--extent=1', '--min=10', '--levels=50,25']],
                               ['euro-d50-l4', ['--chunk=25', '--extent=1', '--min=10', '--levels=50,25,12']]]) {
    if (existsSync(resolve(PUBLIC_TILES, name, 'webgpu-tiles.json'))) { log(`② ${name} 已存在，跳过`); continue; }
    log(`② 切块 ${name} …`);
    must('node', ['scripts/gen-vrlab-tiles.mjs', `--in=${ply}`, `--name=${name}`, ...extra]);
    log(`③ GPU 包 ${name} …`);
    must('node', ['scripts/gen-vrlab-webgpu-tiles.mjs', `--name=${name}`]);
  }
  // 发布
  for (const [name, dstName] of [['euro-d50-fine', 'euro-d50-fine-gpu'], ['euro-d50-l4', 'euro-d50-l4-gpu']]) {
    const srcMf = resolve(PUBLIC_TILES, name, 'webgpu-tiles.json');
    if (!existsSync(srcMf)) { log(`⚠ 缺 ${name}/webgpu-tiles.json`); continue; }
    const dst = resolve(STATIC, '_vrlab-verify', dstName);
    copyToStatic(srcMf, join(dst, 'webgpu-tiles.json'));
    const srcBin = resolve(PUBLIC_TILES, name, 'webgpu');
    if (existsSync(srcBin)) {
      mkdirSync(join(dst, 'webgpu'), { recursive: true });
      for (const f of readdirSync(srcBin)) copyFileSync(join(srcBin, f), join(dst, 'webgpu', f));
    }
    log(`④ 已发布 ${dstName}`);
  }
}

// ── ③ 规模夹具（24×24 网格，864M 高斯）──────────────────────────────────
function buildScale() {
  const baseMf = resolve(PUBLIC_TILES, 'euro-d50-fine/webgpu-tiles.json');
  if (!existsSync(baseMf)) { log('⚠ 缺 euro-d50-fine/webgpu-tiles.json，跳过规模夹具'); return; }
  log('⑤ 生成规模夹具 24×24 …');
  must('node', ['scripts/gen-vrlab-scale-fixture.mjs', '--name=euro-d50-fine', '--gx=24', '--gz=24']);
  const src = resolve(PUBLIC_TILES, 'euro-d50-fine-scale/webgpu-tiles.json');
  const j = JSON.parse(readFileSync(src, 'utf8'));
  let n = 0;
  for (const t of j.tiles) for (const l of t.levels) {
    const u = String(l.url).replace(/\\/g, '/').replace(/^\.\.\/euro-d50-fine\//, '../euro-d50-fine-gpu/');
    if (u !== l.url) { l.url = u; n += 1; }
  }
  const dst = resolve(STATIC, '_vrlab-verify/euro-d50-fine-scale/webgpu-tiles.json');
  mkdirSync(dirname(dst), { recursive: true });
  writeFileSync(dst, JSON.stringify(j));
  log(`   已发布 ${j.tiles.length} 块 / ${(j.totalSplats / 1e6).toFixed(0)}M 高斯（url 修正 ${n} 条）`);
}

// ── 主流程 ────────────────────────────────────────────────────────────────
if (VERIFY) {
  const ok = verify();
  console.log(ok ? '\n✓ 夹具齐备' : '\n✗ 夹具缺失，请运行 --all 重建');
  process.exit(ok ? 0 : 1);
}

const only = arg('only', 'all');
if (only === 'all' || only === 'gpu') buildBase();
if (only === 'all' || only === 'scale') buildScale();
console.log('\n完成。校验：');
verify();
