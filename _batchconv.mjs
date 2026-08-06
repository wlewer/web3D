import { readFile, writeSource, createChunkDataPool, MemoryReadFileSystem, MemoryFileSystem } from '@playcanvas/splat-transform';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';

const dir = 'd:/HBuilderProjects/web3D/capacitor-app/www/models/';
const names = ['burger', 'butterfly', 'robot-head', 'penguin', 'dessert'];

for (const n of names) {
  const inPath = dir + n + '.splat';
  const outPath = dir + n + '.ply';
  const fs = new MemoryReadFileSystem();
  fs.set(n + '.spz', readFileSync(inPath));
  const [src] = await readFile({ filename: n + '.spz', inputFormat: 'spz', fileSystem: fs });
  const pool = createChunkDataPool();
  const outFs = new MemoryFileSystem();
  await writeSource({ filename: n + '.ply', outputFormat: 'ply', source: src, pool }, outFs);
  const buf = outFs.results.get(n + '.ply');
  writeFileSync(outPath, buf);
  console.log(n, '->', (buf.length / 1048576).toFixed(2), 'MB');
  try { unlinkSync(inPath); } catch (_) {}
}
console.log('ALL DONE');
