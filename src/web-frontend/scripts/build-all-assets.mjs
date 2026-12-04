#!/usr/bin/env node
/**
 * 资产流水线（M2，2026-11-28）
 * ---------------------------------------------------------------------------
 * 目标：把 `models/converted/<资产>/lod-meta.json`（现有 45 个多档 LOD）批量变成
 *       "可被瓦片运行时消费"的产物：
 *         <publish>/tiles-manifest.json          （v1，兼容现有 vr-lab）
 *         <publish>/tile-manifest.v2.json        （v2：asset hash / 坐标系 / 质量占位）
 *         <publish>/tiles/tile_N.spz(+d50/d25)   （多档瓦片）
 *
 * 关键决策（见方案 v2 §3）：
 *   · 输入取 LOD 的**最精层**（-L 0），不重新解码原始资产 ⇒ 可复用现有 45 个 LOD；
 *   · 切块规模按资产高斯数自适应：目标每块 40–80 万，块边长随场景尺度；
 *   · 幂等：产物目录已存在且 `--skip-existing` 时跳过（用 source hash 校验）；
 *   · 产物发布到 backend/static/_vrlab-assets/<slug>/（经 /app/... 访问）。
 *
 * 用法：
 *   node scripts/build-all-assets.mjs --list                 # 只列出可处理资产
 *   node scripts/build-all-assets.mjs --limit=3 --smallest   # 先做最小的 3 个（验证流程）
 *   node scripts/build-all-assets.mjs --only=核桃            # 单个资产
 *   node scripts/build-all-assets.mjs --all --skip-existing  # 全量（可夜间跑）
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '..');
const REPO = resolve(WEB, '../..');
const MODELS = resolve(REPO, 'models/converted');
const PUBLISH = resolve(REPO, 'backend/static/_vrlab-assets');
const WORK = resolve(REPO, 'backend/static/_vrlab-assets/.work');

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).split('=')[1];
const has = (k) => process.argv.includes(`--${k}`);

// ── 资产枚举 ───────────────────────────────────────────────────────────────
function listAssets() {
  if (!existsSync(MODELS)) return [];
  const out = [];
  for (const e of readdirSync(MODELS, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const mf = join(MODELS, e.name, 'lod-meta.json');
    if (!existsSync(mf)) continue;
    const raw = readFileSync(mf);
    let meta;
    try { meta = JSON.parse(raw.toString('utf8')); } catch { continue; }
    const count = Number(meta.count) || 0;
    if (!count) continue;
    out.push({
      dir: e.name,
      path: mf,
      count,
      levels: Number(meta.lodLevels) || 0,
      hash: createHash('sha256').update(raw).digest('hex').slice(0, 12),
    });
  }
  return out.sort((a, b) => a.count - b.count);
}

function slug(name) {
  return name.replace(/[《》【】()（）\s]+/g, '-').replace(/[^\w\u4e00-\u9fa5-]+/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'asset';
}

// ── 单资产处理 ─────────────────────────────────────────────────────────────
function buildOne(a, opts) {
  const s = slug(a.dir);
  const outDir = join(PUBLISH, s);
  const manifestV1 = join(outDir, 'tiles-manifest.json');
  const stateFile = join(outDir, '.build-state.json');

  if (existsSync(stateFile) && opts.skipExisting) {
    try {
      const st = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (st.hash === a.hash) return { status: 'skip', s, count: a.count };
    } catch { /* 状态损坏 → 重建 */ }
  }

  const t0 = Date.now();
  mkdirSync(WORK, { recursive: true });
  const ply = join(WORK, `${s}.ply`);
  if (!existsSync(ply)) {
    const stripSh = !has('keep-sh');
    const convArgs = [
      resolve(REPO, 'node_modules/@playcanvas/splat-transform/bin/cli.mjs'),
      a.path, '-L', '0', ply, '-g', 'cpu',
    ];
    if (stripSh) convArgs.push('-H', '0');   // 去 SH（正确旗标是 -H/--filter-harmonics）：PLY 体积与切块耗时大降
    execFileSync('node', convArgs, { cwd: WEB, stdio: 'pipe', maxBuffer: 256 * 1024 * 1024 });
  }
  const plyMB = statSync(ply).size / 1048576;

  // 自适应分块：目标 40–80 万/块；块边长按 LOD 顶点规模估计
  const chunkK = a.count >= 20e6 ? 80 : a.count >= 8e6 ? 60 : 40;
  // 场景越大，块边长越大（避免块数爆炸）；经验值：400 万 → 1m，2000 万 → 2m，5000 万+ → 4m
  const extent = a.count >= 40e6 ? '4' : a.count >= 20e6 ? '2' : '1';

  // 清理旧产物（含 public 暂存，否则生成器会因已存在目录失败）
  const stagingDir = join(WEB, 'public/vrlab-tiles', s);
  if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true });
  const tilesDir = join(outDir, 'tiles');
  if (existsSync(tilesDir)) rmSync(tilesDir, { recursive: true, force: true });
  if (existsSync(manifestV1)) rmSync(manifestV1, { force: true });

  const levels = arg('levels', '50,25');
  const lvArgs = levels && levels !== 'none' ? [`--levels=${levels}`] : [];
  execFileSync('node', [
    join(WEB, 'scripts/gen-vrlab-tiles.mjs'),
    `--in=${ply}`, `--name=${s}`, `--chunk=${chunkK}`, `--extent=${extent}`, '--min=20', ...lvArgs,
  ], { cwd: WEB, stdio: 'pipe' });

  // gen-vrlab-tiles 固定输出到 public/vrlab-tiles/<name>/ → 搬到发布目录
  const producedDir = join(WEB, 'public/vrlab-tiles', s);
  const producedMf = join(producedDir, 'tiles-manifest.json');
  if (!existsSync(producedMf)) throw new Error('切块未产出 manifest');
  const v1 = JSON.parse(readFileSync(producedMf, 'utf8'));

  mkdirSync(outDir, { recursive: true });
  mkdirSync(tilesDir, { recursive: true });
  for (const f of readdirSync(join(producedDir, 'tiles'))) {
    const src = join(producedDir, 'tiles', f);
    writeFileSync(join(tilesDir, f), readFileSync(src));
  }
  // v1 manifest：tile url 保持 `tiles/xxx.spz`（相对 manifest），直接可用
  writeFileSync(manifestV1, JSON.stringify(v1));

  // v2 manifest：加 asset 身份 / 坐标系 / 质量占位（供产品接入与门禁使用）
  const v2 = {
    version: 2,
    asset: {
      id: s,
      name: a.dir,
      hash: a.hash,
      gaussians: a.count,
      sourceFormat: 'lod-meta.json',
      sourceLevel: 0,
      builtAt: new Date().toISOString(),
    },
    coordinate: { up: 'y', flip: 'z180' },
    bounds: v1.bounds,
    tileSize: { targetGaussians: chunkK * 1000, count: v1.tiles.length },
    tiles: v1.tiles.map((t) => ({
      id: `tile_${t.index ?? t.levels?.[0]?.url?.match(/tile_(\d+)/)?.[1] ?? ''}`,
      bbox: t.bbox,
      levels: (t.levels || []).map((l) => ({ ratio: l.ratio, url: l.url, bytes: l.bytes ?? 0 })),
    })),
    quality: { sampled: [], seamSsim: null, note: 'M3 阶段由 SSIM 采样器填充' },
  };
  writeFileSync(join(outDir, 'tile-manifest.v2.json'), JSON.stringify(v2));

  writeFileSync(stateFile, JSON.stringify({
    hash: a.hash, builtAt: Date.now(), tiles: v1.tiles.length, plyMB, ms: Date.now() - t0,
  }));

  // 清理 public 暂存，避免 Vite 目录膨胀
  rmSync(producedDir, { recursive: true, force: true });

  return { status: 'ok', s, count: a.count, tiles: v1.tiles.length, plyMB, ms: Date.now() - t0, outDir };
}

// ── 主流程 ─────────────────────────────────────────────────────────────────
const names = arg('only', '');
const limit = Number(arg('limit', '0'));
const opts = { skipExisting: has('skip-existing') };
const all = listAssets();
if (has('list')) {
  console.log(`可处理资产 ${all.length} 个（按高斯数升序）：`);
  all.forEach((a, i) => console.log(`  ${String(i + 1).padStart(2)}. ${a.dir} · ${(a.count / 1e6).toFixed(1)}M · ${a.levels} 档 · ${a.hash}`));
  process.exit(0);
}
let targets = all;
if (names) targets = all.filter((a) => a.dir.includes(names));
if (has('smallest')) targets = targets.slice(0, limit || 3);
else if (limit) targets = targets.slice(-limit);   // --limit=N 取最大的 N 个
if (!targets.length) { console.error('没有匹配的资产'); process.exit(1); }

if (names || has('smallest')) console.log(`处理 ${targets.length} 个资产：`);
else console.log(`处理全部 ${targets.length} 个资产（可用 --limit/--only 缩小）`);

mkdirSync(PUBLISH, { recursive: true });
const rows = [];
let fail = 0;
for (const a of targets) {
  const t0 = Date.now();
  try {
    const r = buildOne(a, opts);
    rows.push({ ...r, dir: a.dir });
    const line = r.status === 'skip'
      ? `  ⏭ ${a.dir}（已是最新）`
      : `  ✓ ${a.dir} → ${r.s} · ${r.tiles} 块 · PLY ${r.plyMB.toFixed(0)}MB · ${(r.ms / 1000).toFixed(0)}s`;
    console.log(line);
  } catch (e) {
    fail += 1;
    rows.push({ status: 'fail', dir: a.dir, error: String(e.message || e).slice(0, 200) });
    console.log(`  ✗ ${a.dir}：${String(e.message || e).slice(0, 200)}`);
    if (e.stderr) console.log('    stderr头: ' + String(e.stderr).slice(0, 1200));
    if (e.stdout) console.log('    stdout尾: ' + String(e.stdout).slice(-300));
  }
}

// 汇总
const ok = rows.filter((r) => r.status === 'ok').length;
const skip = rows.filter((r) => r.status === 'skip').length;
const summary = {
  builtAt: new Date().toISOString(),
  total: rows.length,
  ok, skip, fail,
  rows: rows.map((r) => ({ dir: r.dir, status: r.status, tiles: r.tiles ?? 0, ms: r.ms ?? 0, error: r.error })),
};
writeFileSync(join(PUBLISH, 'build-summary.json'), JSON.stringify(summary, null, 2));
const totalTiles = rows.reduce((n, r) => n + (r.tiles || 0), 0);
console.log(`\n完成：成功 ${ok} · 跳过 ${skip} · 失败 ${fail} · 共 ${totalTiles} 块`);
console.log(`发布目录：${PUBLISH}`);
process.exit(fail ? 1 : 0);
