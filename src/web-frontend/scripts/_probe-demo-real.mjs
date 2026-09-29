// 真实 app 实测：导航到 /test/spark-lod-demo，选 SOG 西红柿首富，加载完后测画布梯度清晰度。
// 目的：确认 blur=0.12（Base3DViewer + demo 现已对齐）是否真生效，量化当前终态画质。
import { chromium } from 'playwright';

const PAGE_URL = 'http://localhost:5173/test/spark-lod-demo';
const SHOT_DIR = 'D:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots/';
import { mkdirSync } from 'node:fs';
mkdirSync(SHOT_DIR, { recursive: true });

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
// 等预设按钮
await page.waitForSelector('button:has-text("SOG包 西红柿首富")', { timeout: 30000 });
// 直接 DOM 触发点击（绕过 Playwright 动作稳定性等待，避免模型加载刷新画布导致超时）
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('SOG包 西红柿首富'));
  btn?.click();
});
console.log('[probe] 已点击 SOG 西红柿首富预设，等待加载…');

// 等加载完成：splatCount 文本出现“万”且进度条到 100% / 日志出现“泼溅接管”
async function waitLoadDone() {
  const deadline = Date.now() + 180000;
  let last = 0;
  while (Date.now() < deadline) {
    const txt = await page.evaluate(() => {
      const el = [...document.querySelectorAll('*')].find((e) => /Splats?|万点|泼溅接管/.test(e.textContent || '') && e.children.length < 3);
      return el ? el.textContent : '';
    }).catch(() => '');
    const done = await page.evaluate(() => (window).__wbRamp?.done === true || /泼溅接管/.test(document.body.innerText));
    const cnt = (txt.match(/([\d.]+)\s*万/) || [])[1];
    if (cnt) { const n = parseFloat(cnt); if (n > last) last = n; }
    if (done && last > 100) { console.log('[probe] 加载完成，splat≈', last, '万'); return last; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log('[probe] 超时，最后 splat≈', last, '万');
  return last;
}
const splats = await waitLoadDone();

// 额外等 2s 让 ramp 完全稳定
await new Promise((r) => setTimeout(r, 2000));

// 抓帧（rAF 内 drawImage，避开主线程截图超时）
const metrics = await page.evaluate(async () => {
  const c = document.querySelector('canvas');
  if (!c) return { err: 'no canvas' };
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
  const w = c.width, h = c.height;
  const off = document.createElement('canvas'); off.width = w; off.height = h;
  const ctx = off.getContext('2d');
  ctx.drawImage(c, 0, 0);
  const { data } = ctx.getImageData(0, 0, w, h);
  // 梯度清晰度（sobel 近似：横向 + 纵向差分绝对值均值）
  let g = 0, n = 0, lumSum = 0, satSum = 0;
  const stride = 4 * 2; // 抽样
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const i = (y * w + x) * 4;
      const r = data[i], gch = data[i + 1], b = data[i + 2];
      const lum = 0.299 * r + 0.587 * gch + 0.114 * b;
      const iL = (y * w + (x - 1)) * 4, iR = (y * w + (x + 1)) * 4;
      const iU = ((y - 1) * w + x) * 4, iD = ((y + 1) * w + x) * 4;
      const lL = 0.299 * data[iL] + 0.587 * data[iL + 1] + 0.114 * data[iL + 2];
      const lR = 0.299 * data[iR] + 0.587 * data[iR + 1] + 0.114 * data[iR + 2];
      const lU = 0.299 * data[iU] + 0.587 * data[iU + 1] + 0.114 * data[iU + 2];
      const lD = 0.299 * data[iD] + 0.587 * data[iD + 1] + 0.114 * data[iD + 2];
      g += Math.abs(lR - lL) + Math.abs(lD - lU); n++;
      lumSum += lum;
      const mx = Math.max(r, gch, b), mn = Math.min(r, gch, b);
      satSum += (mx === 0 ? 0 : (mx - mn) / mx);
    }
  }
  return {
    w, h,
    gradient: +(g / n).toFixed(3),
    lum: +(lumSum / n).toFixed(1),
    sat: +(satSum / n).toFixed(3),
    dpr: window.devicePixelRatio,
  };
});
console.log('[probe] 画布指标:', JSON.stringify(metrics), 'splats万=', splats.toFixed(1));
import('node:fs').then((fs) => {
  fs.writeFileSync(SHOT_DIR + 'real-demo-metrics.json', JSON.stringify({ metrics, splats: +splats.toFixed(1) }, null, 2));
});
try {
  await page.screenshot({ path: SHOT_DIR + 'real-demo-sog.png', timeout: 8000 });
  console.log('[probe] 截图:', SHOT_DIR + 'real-demo-sog.png');
} catch (e) {
  console.log('[probe] 截图跳过:', e.message);
}
await browser.close();
