/**
 * 将 SOG 模型转换为 PlayCanvas Streamed SOG (LOD 渐进式流式格式)
 * 
 * 用法: node scripts/convert-to-lod.cjs <ply_path> <output_dir>
 * 示例: node scripts/convert-to-lod.cjs models/supersplat/05f8e1af/output.ply models/supersplat/05f8e1af/streamed
 * 
 * 原理:
 *   LOD 0 (100% splats) → 最高精度，后台加载
 *   LOD 1 (50%)         → 中精度，第二层加载
 *   LOD 2 (25%)         → 低精度，最先加载 → 用户立刻看到轮廓
 * 
 *   客户端加载时: LOD 2 先出现（轮廓）→ LOD 1（细节）→ LOD 0（完整）
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const args = process.argv.slice(2);
if (!args[0] || !args[1]) {
  console.error('Usage: node convert-to-lod.cjs <input.ply> <output_dir>');
  process.exit(1);
}

const inputPly = path.resolve(args[0]);
const outputDir = path.resolve(args[1]);

if (!fs.existsSync(inputPly)) {
  console.error(`Input file not found: ${inputPly}`);
  process.exit(1);
}

fs.mkdirSync(outputDir, { recursive: true });

const SPLAT_TRANSFORM = 'npx @playcanvas/splat-transform';
const run = (cmd, label) => {
  console.log(`\n[${label}]`);
  const fullCmd = `${SPLAT_TRANSFORM} ${cmd}`;
  console.log(`  $ ${fullCmd}`);
  try {
    const out = execSync(fullCmd, { 
      cwd: outputDir, 
      maxBuffer: 50 * 1024 * 1024,
      env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=8192' }
    });
    console.log(out.toString().split('\n').slice(0, 5).join('\n'));
  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    console.error(e.stderr?.toString()?.split('\n')?.slice(-3)?.join('\n'));
    throw e;
  }
};

(async () => {
  console.log(`Input:  ${inputPly}`);
  console.log(`Output: ${outputDir}/lod-meta.json`);
  console.log('\n=== Step 1: Generate LOD levels ===');

  const lod0Path = path.join(outputDir, 'lod0.ply');
  const lod1Path = path.join(outputDir, 'lod1.ply');
  const lod2Path = path.join(outputDir, 'lod2.ply');

  // LOD 0: 100% splats, tag as LOD 0 (最高精度)
  run(`"${inputPly}" --lod 0 "${lod0Path}"`, 'LOD 0 (100%)');

  // LOD 1: 50% decimation, tag as LOD 1 (中精度)  
  run(`"${inputPly}" --decimate 50% --lod 1 "${lod1Path}"`, 'LOD 1 (50%)');

  // LOD 2: 25% decimation, tag as LOD 2 (低精度，最先显示)
  run(`"${inputPly}" --decimate 25% --lod 2 "${lod2Path}"`, 'LOD 2 (25%)');

  console.log('\n=== Step 2: Merge into Streamed SOG ===');
  const lodMetaPath = path.join(outputDir, 'lod-meta.json');
  
  run(
    `"${lod0Path}" "${lod1Path}" "${lod2Path}" --lod-chunk-count 256 --lod-chunk-extent 16 "${lodMetaPath}"`,
    'Merge → lod-meta.json'
  );

  console.log(`\n✅ Done! Output: ${lodMetaPath}`);
  console.log('   Load in PlayCanvas with: Asset(filename, \'gsplat\', { url: lod-meta.json })');
})().catch(e => {
  console.error('\n❌ Conversion failed');
  process.exit(1);
});
