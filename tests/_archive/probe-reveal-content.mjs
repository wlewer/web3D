/**
 * probe-reveal-content.mjs — 揭幕瞬间「画面有多少内容」客观度量（2026-10-14）
 * 背景：抽帧 f6 海报刚撤时画面几乎全黑（仅顶部一条地形）⇒ 怀疑 m16 的「430 片空间交错序
 *       齐发」让第一个真完成的瓦片不在相机视锥内 ⇒ 闩锁满足但画面无内容。
 * 度量：闩锁触发后 +300ms 截图 → 解码算「非黑像素占比 / 平均亮度 / 暗像素占比」。
 * 用法：REALGPU=1 node tests/probe-reveal-content.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'reveal-content');
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1100, height: 640 } });
const t0 = Date.now();
let latchAt = 0, prefetchAt = 0;
page.on('console', (m) => {
  const t = m.text();
  if (/首帧自动预取最粗/.test(t) && !prefetchAt) prefetchAt = Date.now() - t0;
  if (/粗层早揭闩锁/.test(t) && !latchAt) latchAt = Date.now() - t0;
});
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&webgl&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 80 && !latchAt; i++) await page.waitForTimeout(250);
await page.waitForTimeout(300);
const buf = await page.screenshot({ type: 'png' });
writeFileSync(join(OUT, 'at-reveal.png'), buf);
console.log('预取发起=', prefetchAt + 'ms', '闩锁=', latchAt + 'ms', '预取→闩锁=', (latchAt - prefetchAt) + 'ms');

// 解码统计（借一个空白页用 2D canvas 读像素）
const helper = await b.newPage();
const stats = await helper.evaluate(async (dataUrl) => {
  const img = new Image();
  await new Promise((r) => { img.onload = r; img.src = dataUrl; });
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let sum = 0, nonBlack = 0, dark = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const lum = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114);
    sum += lum; n++;
    if (lum > 40) nonBlack++;
    if (lum < 12) dark++;
  }
  return { meanLum: +(sum / n).toFixed(1), nonBlackPct: +(nonBlack / n * 100).toFixed(1), darkPct: +(dark / n * 100).toFixed(1) };
}, 'data:image/png;base64,' + buf.toString('base64'));
console.log('揭幕瞬间画面:', JSON.stringify(stats));
await b.close();
