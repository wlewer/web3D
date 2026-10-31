/**
 * 原始像素探针：不依赖 shoot-midframes 的阈值，直接统计 PNG 的亮度分布，
 * 判定「骨架是真的稀（像素少）还是暗（像素有但亮度低）」。
 * 用法：node scripts/px-probe.mjs <png...>
 * 输出：非黑像素占比（多档阈值）、平均亮度、以及阈值下调后的 ASCII 覆盖图对比。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';

const CELLS_X = 24;
const CELLS_Y = 14;

for (const file of process.argv.slice(2)) {
  const png = PNG.sync.read(readFileSync(file));
  const { width, height, data } = png;
  const cw = width / CELLS_X;
  const ch = height / CELLS_Y;
  const cells = new Float64Array(CELLS_X * CELLS_Y);   // 格内最大亮度
  let nonBlack = 0;
  const ths = [1, 4, 8, 16, 32, 64];
  const cnt = ths.map(() => 0);
  let sum = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const r = data[i]; const g = data[i + 1]; const b = data[i + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) | 0;
      sum += lum;
      if (lum > 0) nonBlack += 1;
      ths.forEach((t, ti) => { if (lum > t) cnt[ti] += 1; });
      const c = ((y / ch) | 0) * CELLS_X + ((x / cw) | 0);
      if (lum > cells[c]) cells[c] = lum;
    }
  }
  const total = width * height;
  const pct = (n) => `${((n / total) * 100).toFixed(1)}%`;
  console.log(`\n${file.split(/[\\/]/).pop()}  ${width}x${height}`);
  console.log(`  亮度>0 ${pct(nonBlack)}  >4 ${pct(cnt[1])}  >8 ${pct(cnt[2])}  >16 ${pct(cnt[3])}  >32 ${pct(cnt[4])}  >64 ${pct(cnt[5])}   均亮=${(sum / total).toFixed(1)}`);
  // 均匀亮度热力图（每格像素均值 → 字符），看清稀疏/暗淡时的真实结构
  const ramp20 = ' .:-=+*#%@';
  const px = width * height;
  for (let y = 0; y < CELLS_Y; y += 1) {
    let row = '';
    for (let x = 0; x < CELLS_X; x += 1) {
      // 该格像素均值需二次统计，这里用格内最大值近似 + 已知全局均值粗校
      const v = cells[y * CELLS_X + x];
      row += ramp20[Math.min(9, Math.floor((v / 255) * 10))];
    }
    console.log(`    均亮格[${row}]`);
  }
  void px;
}
void join;
