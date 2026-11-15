/**
 * 清晰度指标自证：gradSharp 是不是「每参考像素差分」的尺子本身随参考尺寸漂移？
 *
 * 起因：_sharpness_ab_probe.mjs 里 layoutWide（画布 876→1402 CSS 宽）在同一参考分辨率
 * 876×850 下算出 gradSharp −9.9%。这有两种长相：
 *   (a) 画布变大 ⇒ 构图里模型占比变小 ⇒ 平均梯度被背景稀释（指标可信，但跨布局不可比）
 *   (b) 指标本身不随尺度不变 ⇒ 那 −9.9% 纯属尺子漂移，必须整条作废
 * 判据：拿同一张图（layoutFull 原生 876×850）在 876 / 1402 两种参考尺寸上各算一遍。
 *   若两张图的「同尺度」读数差 ≈ 0 而「跨尺度」差 ≈ −10%，就是 (b)。
 *
 * 用法：node tests/_metric_scale_check.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-sharpness';
const imgs = ['far-layoutFull.png', 'far-layoutWide.png', 'far-sharp0.3.png', 'far-sharp0.6.png'];
const refs = [[876, 850], [1402, 850], [1752, 1700]];

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto('about:blank');

const metric = ([name, rw, rh]) => {
  const b64 = fs.readFileSync(`${OUT}/${name}`).toString('base64');
  return page.evaluate(async ([src, w, h]) => {
    const img = new Image();
    img.src = `data:image/png;base64,${src}`;
    await img.decode();
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, 0, 0, w, h);
    const { width: W, height: H, data: d } = ctx.getImageData(0, 0, w, h);
    const luma = new Float32Array(W * H);
    for (let i = 0, p = 0; i < d.length; i += 4, p += 1) {
      luma[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    }
    let grad = 0, cnt = 0;
    for (let y = 1; y < H - 1; y += 1) {
      for (let x = 1; x < W - 1; x += 1) {
        const i = y * W + x;
        const gx = luma[i - 1] - luma[i + 1];
        const gy = luma[i - W] - luma[i + W];
        grad += Math.hypot(gx, gy); cnt += 1;
      }
    }
    return { native: [img.naturalWidth, img.naturalHeight], ref: [w, h], gradSharp: +(grad / cnt).toFixed(3) };
  }, [b64, rw, rh]);
};

const rows = [];
for (const name of imgs) {
  for (const [w, h] of refs) {
    const r = await metric([name, w, h]);
    rows.push({ name, ...r });
    console.log(name.padEnd(20), `ref ${String(w)}x${h}`.padEnd(12), 'gradSharp', r.gradSharp);
  }
}
const at = (n, w) => rows.find((r) => r.name === n && r.ref[0] === w)?.gradSharp;
console.log('\n同尺度对照(layoutFull vs layoutWide, ref 876x850):', at('far-layoutFull.png', 876), at('far-layoutWide.png', 876));
console.log('layoutFull 跨尺度(876→1402):', at('far-layoutFull.png', 876), '→', at('far-layoutFull.png', 1402),
  '=', `${(((at('far-layoutFull.png', 1402) - at('far-layoutFull.png', 876)) / at('far-layoutFull.png', 876)) * 100).toFixed(1)}%`);
fs.writeFileSync(`${OUT}/scale-check.json`, JSON.stringify(rows, null, 2));
await browser.close();
