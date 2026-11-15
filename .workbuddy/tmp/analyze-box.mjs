/**
 * 分析用户截图里「立方体线框」的像素结构：线是水平/竖直？有几条？分布如何？
 * 用法：node ../../.workbuddy/tmp/analyze-box.mjs <img1> <img2> ...
 */
import { createRequire } from 'node:module';
const require = createRequire('d:/HBuilderProjects/web3D/src/web-frontend/x.js');
const { PNG } = require('pngjs');
const fs = require('fs');

const imgs = process.argv.slice(2);
for (const f of imgs) {
  if (!fs.existsSync(f)) { console.log(`✗ 不存在: ${f}`); continue; }
  const p = PNG.sync.read(fs.readFileSync(f));
  const { width: W, height: H, data } = p;
  const TH = 40;              // 亮点阈值（暗背景下 >40 视为"有线/有点"）
  const col = new Int32Array(W);  // 每列亮点数
  const row = new Int32Array(H);  // 每行亮点数
  let lit = 0;
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      const l = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      if (l > TH) {
        lit += 1; col[x] += 1; row[y] += 1;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  // 列/行的尖峰（像素占比 > 该轴长度的 15% 视为"竖/横线所在"）
  const colPeaks = [];
  for (let x = 0; x < W; x += 1) if (col[x] > H * 0.12) colPeaks.push(`${x}(${col[x]})`);
  const rowPeaks = [];
  for (let y = 0; y < H; y += 1) if (row[y] > W * 0.12) rowPeaks.push(`${y}(${row[y]})`);

  console.log(`\n════ ${f.split(/[\\/]/).pop()} ════`);
  console.log(`  尺寸 ${W}×${H}  亮点 ${lit}（占 ${(lit / (W * H) * 100).toFixed(2)}%）`);
  console.log(`  亮点 bbox  x[${x0},${x1}] y[${y0},${y1}]  框 ${x1 - x0}×${y1 - y0}`);
  console.log(`  竖直长线所在的列（亮点 >12% 列高）：${colPeaks.length ? colPeaks.join(' ') : '无'}`);
  console.log(`  水平长线所在的行（亮点 >12% 行宽）：${rowPeaks.length ? rowPeaks.join(' ') : '无'}`);
  // 亮度分布（判断是否有大面积浅色面）
  const hist = new Array(8).fill(0);
  for (let i = 0; i < data.length; i += 4) {
    const l = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    hist[Math.min(7, (l / 32) | 0)] += 1;
  }
  console.log(`  亮度分桶(每32)：${hist.map((v, i) => `[${i * 32}-${i * 32 + 31}]:${(v / 1000).toFixed(0)}k`).join(' ')}`);
}
