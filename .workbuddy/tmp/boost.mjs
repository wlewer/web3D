/** 对极暗截图做亮度增强，便于看清「线框」结构 */
import { createRequire } from 'node:module';
const require = createRequire('d:/HBuilderProjects/web3D/src/web-frontend/x.js');
const { PNG } = require('pngjs');
const fs = require('fs');

const [src, dst, gainArg] = process.argv.slice(2);
const gain = Number(gainArg || 6);
const p = PNG.sync.read(fs.readFileSync(src));
const { width: W, height: H, data } = p;
const out = new PNG({ width: W, height: H });
for (let i = 0; i < data.length; i += 4) {
  for (let c = 0; c < 3; c += 1) {
    out.data[i + c] = Math.min(255, Math.round(data[i + c] * gain));
  }
  out.data[i + 3] = 255;
}
fs.writeFileSync(dst, PNG.sync.write(out));
console.log(`✓ ${dst}（增益 ×${gain}）`);

// 顺带：沿「疑似线」的行/列统计亮点连续性
const TH = 6;
const best = [];
for (let y = 0; y < H; y += 1) {
  let n = 0; let run = 0; let maxRun = 0;
  let first = -1; let last = -1;
  for (let x = 0; x < W; x += 1) {
    const i = (y * W + x) * 4;
    const l = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    if (l > TH) { n += 1; run += 1; if (run > maxRun) maxRun = run; if (first < 0) first = x; last = x; } else run = 0;
  }
  if (first >= 0) best.push({ y, n, span: last - first + 1, maxRun });
}
best.sort((a, b) => b.maxRun - a.maxRun);
console.log('最长的 8 条「连续水平段」：');
best.slice(0, 8).forEach((r) => console.log(`  y=${r.y}  亮点${r.n}  跨度${r.span}  最长连续${r.maxRun}`));
