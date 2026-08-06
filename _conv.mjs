import { readFile, writeSource, createChunkDataPool, MemoryReadFileSystem, MemoryFileSystem } from '@playcanvas/splat-transform';
import { readFileSync, writeFileSync } from 'node:fs';

const inPath = 'd:/HBuilderProjects/web3D/capacitor-app/www/models/burger.splat';
const outPath = 'd:/HBuilderProjects/web3D/_burger.ply';

const fs = new MemoryReadFileSystem();
fs.set('burger.spz', readFileSync(inPath));
const [src] = await readFile({ filename: 'burger.spz', inputFormat: 'spz', fileSystem: fs });
console.log('decoded:', src && src.constructor && src.constructor.name);
const pool = createChunkDataPool();
const outFs = new MemoryFileSystem();
await writeSource({ filename: 'burger.ply', outputFormat: 'ply', source: src, pool }, outFs);
const buf = outFs.results.get('burger.ply');
writeFileSync(outPath, buf);
console.log('writeSource done, bytes=', buf.length);
