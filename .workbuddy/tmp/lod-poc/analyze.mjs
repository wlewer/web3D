import fs from 'fs';
import path from 'path';

const dir = process.argv[2];
const metaPath = path.join(dir, 'lod-meta.json');
const d = JSON.parse(fs.readFileSync(metaPath, 'utf8'));

const sizeOf = (rel) => {
    // filenames entries look like "0_0/meta.json"; tile dir contains webp+meta.json
    const tileDir = path.join(dir, path.dirname(rel));
    let total = 0;
    for (const f of fs.readdirSync(tileDir)) {
        total += fs.statSync(path.join(tileDir, f)).size;
    }
    return total;
};

const leaves = [];
(function walk(n) {
    if (n.lods) leaves.push(n);
    else if (n.children) n.children.forEach(walk);
})(d.tree);

const lv = d.lodLevels;
const coarsestIdx = lv - 1; // highest index = coarsest
const coarseFiles = new Set();
let coarseSplats = 0;
for (const n of leaves) {
    const l = n.lods[String(coarsestIdx)];
    if (l && l.count > 0) { coarseFiles.add(l.file); coarseSplats += l.count; }
}
let coarseBytes = 0;
for (const fi of coarseFiles) coarseBytes += sizeOf(d.filenames[fi]);

let totalBytes = 0;
for (const f of d.filenames) totalBytes += sizeOf(f);

console.log('=== ' + dir + ' ===');
console.log('lod-meta.json bytes    :', fs.statSync(metaPath).size);
console.log('version / generator    :', d.version, '/', d.asset?.generator);
console.log('chunkGaussians         :', d.asset?.chunkGaussians);
console.log('chunkExtent/Min        :', d.asset?.chunkExtent, '/', d.asset?.chunkMinGaussians);
console.log('count / counts         :', d.count, JSON.stringify(d.counts));
console.log('lodLevels              :', lv);
console.log('filenames              :', d.filenames.length);
console.log('leaf nodes             :', leaves.length);
console.log('environment            :', d.environment ?? '(none)');
console.log('tree.bound             :', JSON.stringify(d.tree.bound));
console.log('--- coarsest LOD (index ' + coarsestIdx + ') ---');
console.log('tiles referenced       :', [...coarseFiles].sort((a,b)=>a-b).map(i => d.filenames[i]).join(', '));
console.log('splats at coarsest     :', coarseSplats);
console.log('COARSEST TOTAL BYTES   :', coarseBytes, '(' + (coarseBytes/1048576).toFixed(3) + ' MB)');
console.log('ALL-LEVELS TOTAL BYTES :', totalBytes, '(' + (totalBytes/1048576).toFixed(3) + ' MB)');
