/**
 * probe-pattern-structure.mjs — 图案「宏观结构」客观判定（2026-10-15）
 * 背景：用户真机截图=满屏细噪点，切什么图案都像 random。此前「6 模式 MD5 全不同」
 *       可能是假阳性（每次切换 seed 变 ⇒ 纯噪点也不同）。
 * 判定法：钉水位 0.55 + 天空背景（v5.1）⇒ 隐藏点透天空色。
 *   - 每帧读回 GPU 材质 uniform（__wbOctreeFxLastPush）：mode/k 是否真落到材质；
 *   - 截图按 48px 分块统计「天空色像素占比」的块间方差：
 *       宏观图案（grid/ring/block）⇒ 有的块全隐/全显 ⇒ 方差大；
 *       退化成 random 噪点 ⇒ 每块都 ≈45% ⇒ 方差小。
 * 用法：REALGPU=1 node tests/probe-pattern-structure.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'pattern-structure');
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1100, height: 640 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&webgl&noui=1', { waitUntil: 'domcontentloaded' });

for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, playing: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.playing) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(2000);

const analyze = async (name) => {
  const buf = await page.screenshot({ type: 'png' });
  writeFileSync(join(OUT, `${name}.png`), buf);
  const helper = (await b.newPage());
  const r = await helper.evaluate(async (dataUrl) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const BS = 48, sky = [199, 214, 230], tol = 26;
    const fracs = [];
    for (let by = 0; by + BS <= c.height; by += BS) {
      for (let bx = 0; bx + BS <= c.width; bx += BS) {
        let skyN = 0, n = 0;
        for (let y = by; y < by + BS; y += 2) {
          for (let x = bx; x < bx + BS; x += 2) {
            const i = (y * c.width + x) * 4;
            const dr = Math.abs(d[i] - sky[0]), dg = Math.abs(d[i + 1] - sky[1]), db = Math.abs(d[i + 2] - sky[2]);
            if (dr < tol && dg < tol && db < tol) skyN++;
            n++;
          }
        }
        fracs.push(skyN / n);
      }
    }
    const mean = fracs.reduce((a, v) => a + v, 0) / fracs.length;
    const std = Math.sqrt(fracs.reduce((a, v) => a + (v - mean) * (v - mean), 0) / fracs.length);
    return { blocks: fracs.length, hiddenMean: +(mean * 100).toFixed(1), hiddenStd: +(std * 100).toFixed(1) };
  }, 'data:image/png;base64,' + buf.toString('base64'));
  await helper.close();
  return r;
};

for (const key of ['random', 'grid', 'ring', 'block', 'wave']) {
  await page.evaluate((k) => { window.__wbPattern.setStrategy(k); window.__wbPattern.rebuild(); }, key);
  await page.waitForTimeout(500);
  const push = await page.evaluate(() => window.__wbOctreeFxLastPush ? window.__wbOctreeFxLastPush() : null);
  const st = await analyze(key);
  console.log(key.padEnd(9), 'push=', JSON.stringify(push), 'blocks=', JSON.stringify(st));
}
await b.close();
