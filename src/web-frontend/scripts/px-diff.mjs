// 像素级 diff 两张截图（无 PIL 环境的替代方案）
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const [aFile, bFile] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent('<canvas id=c></canvas>');
const result = await page.evaluate(async ([da64, db64]) => {
  const load = (d64) => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = 'data:image/png;base64,' + d64;
  });
  const [ia, ib] = await Promise.all([load(da64), load(db64)]);
  const W = ia.width, H = ia.height;
  const cv = document.getElementById('c');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(ia, 0, 0);
  const da = ctx.getImageData(0, 0, W, H).data;
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(ib, 0, 0);
  const db = ctx.getImageData(0, 0, W, H).data;
  const lum = (d, i) => d[i] + d[i + 1] + d[i + 2];
  let changed = 0, newLit = 0, gone = 0;
  const bandCnt = new Array(10).fill(0);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      const la = lum(da, i), lb = lum(db, i);
      if (Math.abs(la - lb) > 30) { changed += 1; bandCnt[Math.min(9, Math.floor(y / (H / 10)))] += 1; }
      if (la < 60 && lb > 120) newLit += 1;
      if (la > 120 && lb < 60) gone += 1;
    }
  }
  return { W, H, changed, pct: +(changed / (W * H) * 100).toFixed(2), newLit, gone, bandCnt };
}, [readFileSync(aFile).toString('base64'), readFileSync(bFile).toString('base64')]);
console.log(`尺寸 ${result.W}x${result.H} 变化像素 ${result.changed} (${result.pct}%) 新增亮点=${result.newLit} 消失=${result.gone}`);
result.bandCnt.forEach((c, i) => {
  const rows = Math.floor(result.H / 10);
  console.log(`  行${String(i * rows).padStart(4)}-${String((i + 1) * rows).padStart(4)}: ${String(c).padStart(7)} (${(c / (result.W * rows) * 100).toFixed(2)}%)`);
});
await browser.close();
