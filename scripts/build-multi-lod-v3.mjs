#!/usr/bin/env node
/**
 * build-multi-lod-v3.mjs
 * 为 3D 高斯泼溅模型生成「建造过程」多层级 LOD。
 *
 * 输入：模型目录（包含 output.ply）
 * 输出：
 *   - lod-meta.json   (Spark LOD 索引)
 *   - lod0.sog        (LOD0：轮廓 ~25%，Spark 可加载)
 *   - lod1.sog        (LOD1：中等 ~60%，Spark 可加载)
 *   - lod2.sog        (LOD2：完整 100%，Spark 可加载)
 *
 * 使用 @playcanvas/splat-transform CLI：
 *   1. 按 splat 重要性降采样为 25%、60%、100% 三个 PLY
 *   2. 每个 PLY 单独编码为 SOG 文件（PCSOGSZIP，Spark SplatMesh 原生支持）
 *   3. 生成 lod-meta.json 描述 3 个 SOG 文件的层级关系
 *
 * 前端 SparkEngineAdapter / Base3DViewer 会按 0→1→2 顺序加载 sog 文件，
 * 实现「轮廓 → 中等 → 完整」的渐进式建造效果。
 */

import { spawnSync } from 'child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');

const LEVELS = [
  { level: 0, ratio: '25%', desc: '轮廓', gaussianRatio: 0.25 },
  { level: 1, ratio: '60%', desc: '中等', gaussianRatio: 0.60 },
  { level: 2, ratio: '100%', desc: '完整', gaussianRatio: 1.00 },
];

const SH_ITERATIONS = 2;

function log(kind, message, data = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    kind,
    message,
    ...data,
  });
  console.log(line);
}

function runCli(args, options = {}) {
  const { cwd = PROJECT_ROOT, timeout = 600_000 } = options;
  // Windows 下使用 shell 执行 npx，避免 spawnSync ENOENT/EINVAL
  const shell = process.platform === 'win32';
  const fullArgs = ['@playcanvas/splat-transform', ...args];

  log('exec', `RUN: npx ${fullArgs.join(' ')}`, { cwd, shell });

  const result = spawnSync('npx', fullArgs, {
    cwd,
    timeout,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell,
    env: {
      ...process.env,
      // 优先使用本地 node_modules 中的 CLI
      PATH: join(PROJECT_ROOT, 'node_modules', '.bin') + (process.platform === 'win32' ? ';' : ':') + process.env.PATH,
    },
  });

  if (result.stdout) {
    result.stdout.split(/\r?\n/).forEach((l) => {
      if (l.trim()) log('cli-stdout', l.trim());
    });
  }
  if (result.stderr) {
    result.stderr.split(/\r?\n/).forEach((l) => {
      if (l.trim()) log('cli-stderr', l.trim());
    });
  }

  if (result.status !== 0 || result.error) {
    throw new Error(
      `splat-transform CLI failed (exit=${result.status ?? 'null'}, error=${result.error?.message ?? 'none'})`
    );
  }

  return result;
}

function getFileSizeMB(filePath) {
  try {
    return Number((statSync(filePath).size / 1024 / 1024).toFixed(2));
  } catch {
    return 0;
  }
}

function cleanTempPlys(modelDir) {
  for (const lvl of LEVELS) {
    const p = join(modelDir, `lod${lvl.level}.ply`);
    if (existsSync(p)) {
      try {
        rmSync(p);
        log('cleanup', `删除临时文件: ${p}`);
      } catch (e) {
        log('cleanup-warn', `无法删除 ${p}: ${e.message}`);
      }
    }
  }
}

function cleanLodOutput(modelDir) {
  for (const name of ['lod-meta.json', 'lod-build-info.json', 'lod0.sog', 'lod1.sog', 'lod2.sog']) {
    const p = join(modelDir, name);
    if (existsSync(p)) {
      try {
        rmSync(p, { recursive: true, force: true });
        log('cleanup', `清理旧输出: ${p}`);
      } catch (e) {
        log('cleanup-warn', `无法清理 ${p}: ${e.message}`);
      }
    }
  }
  // 同时清理旧版 PlayCanvas LOD 子目录（如存在）
  for (const dirName of ['0_0', '1_0', '2_0']) {
    const p = join(modelDir, dirName);
    if (existsSync(p)) {
      try {
        rmSync(p, { recursive: true, force: true });
        log('cleanup', `清理旧输出: ${p}`);
      } catch (e) {
        log('cleanup-warn', `无法清理 ${p}: ${e.message}`);
      }
    }
  }
}

/**
 * 从 splat-transform CLI 的 stdout 中解析 gaussian 数量
 */
function parseCountFromStdout(stdout, level) {
  // splat-transform v3.1.6 输出形如 "· 38.4K gaussians · 2 SH bands"
  const re = new RegExp(`([\\d.]+)(K?)\\s*gaussians`, 'i');
  const m = stdout.match(re);
  if (m) {
    const num = parseFloat(m[1]);
    return m[2] === 'K' ? Math.round(num * 1000) : Math.round(num);
  }
  return null;
}

async function buildLod(modelDir) {
  const startTime = Date.now();
  modelDir = resolve(modelDir);

  log('start', '开始建造过程 LOD 生成', { modelDir });

  // 1. 查找源 PLY
  let plyPath = join(modelDir, 'output.ply');
  if (!existsSync(plyPath)) {
    const plys = readdirSync(modelDir)
      .filter((f) => f.endsWith('.ply'))
      .map((f) => join(modelDir, f));
    if (plys.length === 0) {
      throw new Error(`模型目录未找到 PLY 文件: ${modelDir}`);
    }
    plyPath = plys[0];
  }

  if (!existsSync(plyPath)) {
    throw new Error(`源 PLY 文件不存在: ${plyPath}`);
  }

  const sourceSizeMB = getFileSizeMB(plyPath);
  log('input', `使用源 PLY: ${plyPath}`, { sizeMB: sourceSizeMB });

  // 2. 清理旧输出
  cleanLodOutput(modelDir);

  // 3. 生成各级 decimated PLY
  for (const lvl of LEVELS) {
    const outPly = join(modelDir, `lod${lvl.level}.ply`);
    const args = [plyPath, '-w'];

    // Morton 排序让空间分布更均匀
    args.push('-m');

    if (lvl.gaussianRatio < 1) {
      args.push('-d', lvl.ratio);
    }

    args.push(outPly);

    log('progress', `生成 LOD${lvl.level} (${lvl.ratio} ${lvl.desc}) PLY`, {
      level: lvl.level,
      ratio: lvl.ratio,
    });

    runCli(args, { cwd: PROJECT_ROOT });

    const sizeMB = getFileSizeMB(outPly);
    log('progress', `LOD${lvl.level} PLY 已生成`, { level: lvl.level, sizeMB });
  }

  // 4. 每个 LOD PLY 编码为 SOG
  const levelStats = [];
  for (const lvl of LEVELS) {
    const inPly = join(modelDir, `lod${lvl.level}.ply`);
    const outSog = join(modelDir, `lod${lvl.level}.sog`);

    log('progress', `编码 LOD${lvl.level} SOG`, { level: lvl.level });

    const result = runCli([inPly, '-i', String(SH_ITERATIONS), '-w', outSog], { cwd: PROJECT_ROOT });

    const sizeMB = getFileSizeMB(outSog);
    const count = parseCountFromStdout(result.stdout || '', lvl.level) ?? null;
    levelStats.push({
      level: lvl.level,
      description: lvl.desc,
      ratio: lvl.ratio,
      count,
      file: `lod${lvl.level}.sog`,
      sizeMB,
    });

    log('progress', `LOD${lvl.level} SOG 已生成`, { level: lvl.level, count, sizeMB });
  }

  // 5. 生成 Spark 专用 lod-meta.json
  const totalSplats = levelStats.reduce((sum, s) => sum + (s.count ?? 0), 0);
  const lodMeta = {
    format: 'spark-lod',
    version: '1.0',
    generatedAt: new Date().toISOString(),
    levels: 3,
    totalSplats,
    // 顺序：从完整到轮廓（与 PlayCanvas LOD 索引习惯一致），
    // 前端会按 level 0→1→2 排序后加载
    filenames: ['lod2.sog', 'lod1.sog', 'lod0.sog'],
    counts: levelStats.map((s) => s.count).reverse(),
    tree: {
      lods: levelStats.map((s) => ({
        file: 2 - s.level,
        level: s.level,
        count: s.count,
      })).reverse(),
    },
    levelInfo: levelStats.map((s) => ({
      level: s.level,
      description: s.description,
      ratio: s.ratio,
      count: s.count,
      file: s.file,
      sizeMB: s.sizeMB,
    })),
  };

  const lodMetaPath = join(modelDir, 'lod-meta.json');
  writeFileSync(lodMetaPath, JSON.stringify(lodMeta, null, 2));

  // 6. 验证输出
  if (!existsSync(lodMetaPath)) {
    throw new Error('lod-meta.json 未生成');
  }
  for (const lvl of LEVELS) {
    const sog = join(modelDir, `lod${lvl.level}.sog`);
    if (!existsSync(sog)) {
      throw new Error(`LOD SOG 文件缺失: ${sog}`);
    }
  }

  const totalOutputSizeMB = levelStats.reduce((sum, s) => sum + s.sizeMB, 0) + getFileSizeMB(lodMetaPath);

  // 7. 生成构建信息
  const buildInfo = {
    version: '3.1',
    generatedAt: new Date().toISOString(),
    source: {
      path: plyPath,
      sizeMB: sourceSizeMB,
    },
    lodMeta: {
      path: lodMetaPath,
      sizeMB: getFileSizeMB(lodMetaPath),
    },
    levels: levelStats,
    totalOutputSizeMB,
    durationSec: Math.round((Date.now() - startTime) / 1000),
  };

  writeFileSync(join(modelDir, 'lod-build-info.json'), JSON.stringify(buildInfo, null, 2));
  log('complete', '建造过程 LOD 生成完成', buildInfo);

  // 8. 清理临时 PLY
  cleanTempPlys(modelDir);

  return buildInfo;
}

// ==================== 入口 ====================
const targetDir = process.argv[2];

if (!targetDir) {
  console.error('用法: node build-multi-lod-v3.mjs <模型目录>');
  process.exit(1);
}

try {
  const info = await buildLod(targetDir);
  process.exit(0);
} catch (err) {
  log('error', `建造失败: ${err.message}`, { stack: err.stack });
  // 尽量清理临时文件，避免污染模型目录
  try {
    cleanTempPlys(resolve(targetDir));
  } catch {}
  process.exit(1);
}
