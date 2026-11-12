// splat-transform 转换服务（2026-10-07 重写：spawn 包内 CLI）
//
// 背景：@playcanvas/splat-transform 3.x 重构了 FileSystem 抽象（readFile 需要
// fileSystem.createSource()，2.x 的 exists/open/list 接口直接抛错），且 3.10.0
// 的 ReadSource/ReadStream 为内部类未导出，自行适配脆弱。改为直接 spawn 包内
// 自带的 CLI（bin/cli.mjs），能力与后端 CLI 回退完全一致（meta.json/SOG/GLB/
// lod-meta.json 全支持），并保留 GPU 可选项（-g）。
//
// 接口契约（backend/app/services/splat_client.py 依赖）不变：
//   convert / plyToSog / plyToGlb / buildLod / analyzePly / plyToMetaJson
import { spawn, execFileSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ★ 单一真源：@playcanvas/splat-transform 只安装在【项目根目录】dependencies，服务不再自带副本。
//   用 Node 模块解析从本文件向上查找（会自动递归到 web3D/node_modules 的公共副本），
//   彻底消除「根目录 3.2.0 + 服务私有 3.10.0」这类多版本分裂。
function _resolveSharedCli() {
  try {
    const req = createRequire(import.meta.url);
    // 注意：该包 exports 未导出 './package.json'（会抛 ERR_PACKAGE_PATH_NOT_EXPORTED），
    // 故从主入口(dist/index.cjs)反推包根目录，再拼官方 CLI 入口。
    const mainEntry = req.resolve('@playcanvas/splat-transform');
    const pkgRoot = dirname(dirname(mainEntry));
    const cli = join(pkgRoot, 'bin', 'cli.mjs');
    if (existsSync(cli)) return cli;
  } catch (_) {
    // 兜底：根目录 node_modules（本文件在 services/splat-convert-service/src/services，需上溯 4 级）
    return join(__dirname, '..', '..', '..', '..', 'node_modules', '@playcanvas', 'splat-transform', 'bin', 'cli.mjs');
  }
}
const CLI_PATH = _resolveSharedCli();
// ★ 健康检查必须说真话：CLI 不存在就直接暴露，不能 hardcode true 让"转换必失败"看起来还健康
export const SPLAT_CLI_PATH = CLI_PATH;
export const SPLAT_CLI_OK = existsSync(CLI_PATH);
if (SPLAT_CLI_OK) {
  console.log(`[splat-service] 使用官方 CLI(根目录公共依赖): ${CLI_PATH}`);
} else {
  console.warn(`[splat-service] ✗ 找不到 @playcanvas/splat-transform CLI: ${CLI_PATH}`);
  console.warn('[splat-service]   请在项目根目录执行 npm install（该依赖装在根 node_modules）');
}

// ★ 设备策略：能用硬件 GPU 就走 GPU，不支持（无加速器 / 只有软件渲染器）就干净地走 CPU——两条路都必须能用。
//   官方 -g 只接受「适配器索引 | 'cpu'」；且本机实测省略 -g 让官方自动选卡会失败，故自行探测。
const DEFAULT_TIMEOUT_MS = 90 * 60 * 1000; // 兜底上限，正常 GPU 转换分钟级完成

// 软件渲染器黑名单：它们虽能被 WebGPU 枚举，但比 CPU 编码还慢，绝不能当 GPU 用
const _SW_RENDERER_RE = /microsoft basic render|warp|swiftshader|llvmpipe|softwarerasterizer|软件/i;
let _gpuAdapterCache = null;

/**
 * 自适应选择 GPU：用官方 `--list-gpus` 枚举适配器，取第一块「硬件」加速卡；
 * 没有硬件卡（仅有软件渲染器）或探测失败 → 直接返回 'cpu'（干净地走 CPU，不浪费 GPU 尝试）。
 * 官方签名限定 -g <n|cpu>，故这里始终返回索引或 'cpu'，不返回 'auto'。
 */
function resolveGpuAdapter() {
  if (_gpuAdapterCache) return _gpuAdapterCache;
  if (process.env.SPLAT_GPU) { _gpuAdapterCache = process.env.SPLAT_GPU; return _gpuAdapterCache; }
  if (process.env.SPLAT_FORCE_CPU === '1') { _gpuAdapterCache = 'cpu'; return _gpuAdapterCache; }
  try {
    const out = execFileSync(process.execPath, [CLI_PATH, '--list-gpus'], {
      windowsHide: true, timeout: 30000, encoding: 'utf8',
    });
    for (const line of String(out).split('\n')) {
      const m = line.match(/\[(\d+)\]\s*(.+)/);
      if (m && !_SW_RENDERER_RE.test(m[2])) {
        _gpuAdapterCache = m[1];
        console.log(`[splat-service] 探测到硬件 GPU 适配器 [${m[1]}] ${m[2].trim()} → 使用 GPU 编码`);
        return _gpuAdapterCache;
      }
    }
    _gpuAdapterCache = 'cpu';
    console.log('[splat-service] 未探测到硬件 GPU 适配器（仅软件渲染器）→ 全部转换走 CPU');
  } catch (e) {
    _gpuAdapterCache = 'cpu';
    console.warn(`[splat-service] GPU 探测失败 → 走 CPU: ${(e && e.message) || e}`);
  }
  return _gpuAdapterCache;
}

function resolvePath(p) {
  return p.startsWith('/') || p.match(/^[A-Z]:/i) ? p : join(process.cwd(), p);
}

// ★ 串行化锁：Intel Iris Xe + Dawn(D3D12) 在并发 GPU 编码时会 DXGI_ERROR_DEVICE_HUNG（设备挂起），
//   且任一进程崩溃会污染适配器、令后续所有 -g 0 立即 DEVICE_REMOVED。故同进程内严格串行，杜绝并发抢 GPU。
let _convChain = Promise.resolve();
// 当前在跑的子进程（供父进程退出时清理，避免孤儿进程占用 GPU 适配器）
let _activeChild = null;

function runCliOnce(args, gpu, timeoutMs) {
  const base = ['-w', '-i', '1', ...args];
  const finalArgs = gpu ? ['-g', gpu, ...base] : base;
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [CLI_PATH, ...finalArgs], { windowsHide: true });
    _activeChild = proc;
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d; });
    proc.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error(`splat-transform 转换超时（>${timeoutMs / 60000}分钟）`));
    }, timeoutMs);
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (_activeChild === proc) _activeChild = null;
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error((stderr || stdout || `exit ${code}`).slice(0, 2000)));
      }
    });
    proc.on('error', (e) => {
      clearTimeout(timer);
      if (_activeChild === proc) _activeChild = null;
      reject(e);
    });
  });
}

function _gpuFallbackToCpu(args, timeoutMs, reason) {
  console.warn(`[splat-service] GPU 模式失败，回退 CPU: ${String(reason).slice(0, 200)}`);
  return runCliOnce(args, 'cpu', timeoutMs);
}

function runCli(args, { timeoutMs = DEFAULT_TIMEOUT_MS, gpu = resolveGpuAdapter() } = {}) {
  if (!existsSync(CLI_PATH)) {
    return Promise.reject(new Error(`splat-transform CLI 不存在: ${CLI_PATH}（请先 npm install）`));
  }
  // ★ -i 1（单次 k-means 迭代）与后端官方 CLI 调用保持一致：官方默认 10 轮迭代会令自动转换超时。
  //   设备选择由 resolveGpuAdapter() 自适应给出（硬件 GPU 索引 or 'cpu'），不硬编码、不依赖 nvidia-smi，
  //   也不传官方不支持的 'auto'。LOD/SOG 产物均非 GPU-only 特性，CPU 同样能出，故 CPU 是一等可用路径。
  //   失败策略：GPU 报错（device-hung/adapter/webgpu/dawn）→ 等 30s 让适配器自恢复后重试一次 GPU，
  //   仍失败才回退 CPU。可用 SPLAT_GPU 覆盖适配器索引，SPLAT_FORCE_CPU=1 强制 CPU。
  const wantGpu = gpu !== 'cpu' && process.env.SPLAT_FORCE_CPU !== '1';
  const run = () => {
    if (!wantGpu) return runCliOnce(args, 'cpu', timeoutMs);
    return runCliOnce(args, gpu, timeoutMs).catch((err) => {
      const msg = String((err && err.message) || err).toLowerCase();
      const isGpuErr = /gpu|webgpu|adapter|dawn|vulkan|device.?removed|device.?hung/.test(msg);
      if (!isGpuErr) throw err;            // 非 GPU 错误（如源文件损坏）直接抛出
      // ★ Intel Iris Xe + Dawn(D3D12) 偶发 DXGI_ERROR_DEVICE_HUNG，适配器约 20-30s 后自恢复。
      //   先等适配器恢复再重试一次 GPU（通常即成功），仍失败才回退 CPU，避免无谓的慢速 CPU 路径。
      return new Promise((resolve) => setTimeout(resolve, 30000))
        .then(() => runCliOnce(args, gpu, timeoutMs))
        .catch((err2) => _gpuFallbackToCpu(args, timeoutMs, err2 && err2.message));
    });
  };
  // 串行入队，避免并发 GPU 编码导致 Intel 驱动挂起
  const next = _convChain.then(run, run);
  _convChain = next.catch(() => {});
  return next;
}

// ★ 父进程退出时清理在跑的子进程，避免孤儿 splat-transform 占用 D3D12 适配器（否则会污染 GPU、令后续转换 DEVICE_REMOVED）
function _cleanupActiveChild() {
  if (_activeChild && !_activeChild.killed) {
    try { _activeChild.kill('SIGKILL'); } catch (_) { /* ignore */ }
  }
}
process.on('SIGTERM', _cleanupActiveChild);
process.on('SIGINT', _cleanupActiveChild);
process.on('exit', _cleanupActiveChild);

function ensureOutDir(absOut) {
  const outDir = dirname(absOut);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
}

async function convertTo(inputPath, outputPath, options = {}) {
  const absIn = resolvePath(inputPath);
  const absOut = resolvePath(outputPath);
  ensureOutDir(absOut);
  const cliArgs = [absIn, absOut];
  if (options.lodChunkCount) cliArgs.push('--lod-chunk-count', String(options.lodChunkCount));
  await runCli(cliArgs, options);
  return { output: absOut, splats: null };
}

// PLY -> SOG
export async function plyToSog(inputPath, outputPath, options = {}) {
  const r = await convertTo(inputPath, outputPath, options);
  return { output: outputPath, format: 'sog', splats: r.splats };
}

// PLY -> GLB (KHR_gaussian_splatting)
export async function plyToGlb(inputPath, outputPath, options = {}) {
  const r = await convertTo(inputPath, outputPath, options);
  return { output: outputPath, format: 'glb', splats: r.splats };
}

// LOD（多级渐进流式 lod-meta.json + 分块目录，3.10.0 原生输出）
export async function buildLod(inputPath, outputDir, levels = [0.5, 0.25, 0.1]) {
  const absIn = resolvePath(inputPath);
  const absDir = resolvePath(outputDir);
  if (!existsSync(absDir)) mkdirSync(absDir, { recursive: true });
  const lodPath = join(absDir, 'lod-meta.json');
  await runCli([absIn, lodPath], { lodChunkCount: 512 });
  return { output: join(outputDir, 'lod-meta.json'), format: 'lod', levels, splats: null };
}

// Analyze PLY：直接解析 PLY 头（vertex 元素计数 + 属性列），不依赖库 API
export async function analyzePly(inputPath) {
  const absIn = resolvePath(inputPath);
  const fd = readFileSync(absIn);
  const head = fd.subarray(0, 64 * 1024).toString('latin1');
  const endIdx = head.indexOf('end_header');
  if (!head.startsWith('ply') || endIdx < 0) {
    throw new Error('不是有效的 PLY 文件（缺少 ply/end_header 头）');
  }
  const header = head.slice(0, endIdx);
  const lines = header.split(/\r?\n/);
  let splatCount = 0;
  const columns = [];
  let inVertex = false;
  for (const line of lines) {
    if (line.startsWith('element ')) {
      inVertex = line.split(/\s+/)[1] === 'vertex';
      if (inVertex) splatCount = parseInt(line.split(/\s+/)[2], 10) || 0;
    } else if (inVertex && line.startsWith('property ')) {
      columns.push(line.split(/\s+/).pop());
    }
  }
  const shRest = columns.filter((c) => c.startsWith('f_rest_'));
  return {
    splatCount,
    byteSize: fd.length,
    shBands: Math.round(shRest.length / 3) + (shRest.length ? 1 : 0),
    columns: columns.length,
  };
}

// Auto-detect conversion based on extensions
export async function convert(inputPath, outputPath, options = {}) {
  const outLower = outputPath.toLowerCase();
  if (outLower.endsWith('.sog') || outLower.endsWith('.sog.zip')) return plyToSog(inputPath, outputPath, options);
  if (outLower.endsWith('.glb')) return plyToGlb(inputPath, outputPath, options);
  if (outLower.endsWith('lod-meta.json')) return buildLod(inputPath, dirname(outputPath), options.levels);
  if (outLower.endsWith('meta.json') || outLower.endsWith('.json')) return plyToMetaJson(inputPath, outputPath, options);
  throw new Error('Unsupported output format: ' + outputPath);
}

// PLY/SPZ/SOG -> meta.json + .webp 流式格式（CLI 按 .json 输出自动路由 meta 格式）
export async function plyToMetaJson(inputPath, outputPath, options = {}) {
  const r = await convertTo(inputPath, outputPath, options);
  return { output: r.output, format: 'meta-json', splats: r.splats };
}
