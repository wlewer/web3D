// P1a 4D 包独立校验：node verify-p1a-zip.mjs <zip>
// 依赖 web-frontend 的 jszip；ZIP 不入库，按 Gate Report 记录的路径/哈希取用。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const zipPath = process.argv[2];
if (!zipPath) {
  console.error('usage: node verify-p1a-zip.mjs <zip>');
  process.exit(2);
}
const require = createRequire('D:/APP-WEB/web3D/src/web-frontend/package.json');
const JSZip = require('jszip');

const z = await JSZip.loadAsync(readFileSync(zipPath));
const names = Object.keys(z.files).filter((n) => !z.files[n].dir);
const meta = JSON.parse(await z.file('metadata.json').async('string'));
let qa = null;
try { qa = JSON.parse(await z.file('quality_report.json').async('string')); } catch { /* 缺失即失败项 */ }

const imgs = names.filter((n) => /^images\/.*\.png$/.test(n));
const perCam = {};
for (const n of imgs) {
  const cam = n.split('/')[1];
  perCam[cam] = (perCam[cam] || 0) + 1;
}
function pngSize(u8) {
  if (u8[0] !== 0x89 || u8[1] !== 0x50) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  return { w: dv.getUint32(16), h: dv.getUint32(20) };
}
const sampleNames = [imgs[0], imgs[Math.floor(imgs.length / 2)], imgs[imgs.length - 1]].filter(Boolean);
const samples = [];
for (const n of sampleNames) samples.push({ n, ...pngSize(await z.file(n).async('uint8array')) });

const m = meta.training_grade?.metrics ?? {};
const checks = [
  ['manifest.json', !!z.file('manifest.json')],
  ['metadata.json', !!z.file('metadata.json')],
  ['quality_report.json', !!qa],
  ['transforms_train.json', !!z.file('transforms_train.json')],
  ['480 帧', meta.frameCount === 480],
  ['24 机位', meta.rig?.camera_count === 24],
  ['20 时刻', meta.rig?.moment_count === 20],
  ['480 张图', imgs.length === 480],
  ['每机位 20 帧', Object.values(perCam).every((v) => v === 20)],
  ['1920x1080', meta.width === 1920 && meta.height === 1080],
  ['采样 PNG 均为 1920x1080', samples.every((s) => s.w === 1920 && s.h === 1080)],
  ['training_grade=T1', meta.training_grade?.grade === 'T1'],
  ['无阻断', Array.isArray(meta.training_grade?.blockers) && meta.training_grade.blockers.length === 0],
  ['QC=100', m.qualityPassRatePct === 100],
  ['重叠≥15%', m.minOverlapPct >= 15],
  ['骨骼来源', m.motionSource === 'skeletal'],
];

let failed = 0;
for (const [name, ok] of checks) {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
}
console.log(`\n${checks.length - failed}/${checks.length} PASS · grade=${meta.training_grade?.grade}`);
process.exitCode = failed ? 1 : 0;
