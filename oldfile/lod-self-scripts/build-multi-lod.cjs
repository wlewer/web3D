/**
 * 生成多层级 LOD 模型（简化版 - 绕过 CLI 的 Node v24 参数解析 bug）
 * 
 * 方法：
 *  1. 先按 splat 大小排序，前 50% 标记为 LOD 0，剩余标记为 LOD 1
 *  2. 用 splat-transform CLI 转成带 lod tag 的 PLY
 *  3. 将两个带 lod tag 的 PLY 输出为 lod-meta.json
 * 
 * 用法: node scripts/build-multi-lod.cjs <model_dir>
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const dir = path.resolve(process.argv[2]);
if (!dir || !fs.existsSync(path.join(dir, 'output.ply'))) {
  console.error('Usage: node build-multi-lod.cjs <dir_with_output.ply>');
  process.exit(1);
}

const SPLAT_TRANSFORM = 'npx @playcanvas/splat-transform';
const env = { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192' };

// Step 1: Decimate to 50% → lod1.ply
console.log('[1/3] Decimating 50%...');
execSync(`${SPLAT_TRANSFORM} "${dir}/output.ply" --decimate 50% "${dir}/lod1.ply"`, { cwd: dir, env, maxBuffer: 50*1024*1024 });
console.log('  ✅ lod1.ply created');

// Step 2: Decimate to 25% → lod2.ply  
console.log('[2/3] Decimating 25%...');
execSync(`${SPLAT_TRANSFORM} "${dir}/output.ply" --decimate 25% "${dir}/lod2.ply"`, { cwd: dir, env, maxBuffer: 50*1024*1024 });
console.log('  ✅ lod2.ply created');

// Step 3: Merge all into lod-meta.json with LOD tags
console.log('[3/3] Stacking into lod-meta.json...');
execSync(`${SPLAT_TRANSFORM} "${dir}/output.ply" "${dir}/lod1.ply" "${dir}/lod2.ply" "${dir}/lod-meta.json"`, { cwd: dir, env, maxBuffer: 50*1024*1024 });
console.log('  ✅ lod-meta.json created');

// Cleanup intermediate files
fs.rmSync(`${dir}/lod1.ply`, { force: true });
fs.rmSync(`${dir}/lod2.ply`, { force: true });

console.log('\n✅ Multi-LOD model ready!');
console.log(`  ${dir}/lod-meta.json`);
