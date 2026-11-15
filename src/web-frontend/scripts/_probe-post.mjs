/**
 * 后处理实证探针（2026-09-29）：同模型测 post=none/aces/sharp 三档清晰度
 * 指标口径与 _probe-ab-stack.mjs 完全一致（Sobel 亮度梯度 sharpness）
 *   node src/web-frontend/scripts/_probe-post.mjs
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const OUT = 'd:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots';
mkdirSync(OUT, { recursive: true });
const MODEL = 'http://localhost:8000/static-models/4aa7e495_output.ply'; // 与 A/B 基线同模型

const HELPERS = `
  window.__wbGrab = () => new Promise((resolve) => {
    const cv = [...document.querySelectorAll('canvas')].sort((a,b)=>b.clientWidth-a.clientWidth)[0];
    if (!cv) { resolve(null); return; }
    requestAnimationFrame(() => {
      try {
        const c2 = document.createElement('canvas');
        c2.width = cv.width; c2.height = cv.height;
        c2.getContext('2d').drawImage(cv, 0, 0);
        const px = c2.getContext('2d').getImageData(0, 0, c2.width, c2.height).data;
        const W = c2.width, H = c2.height;
        const L = new Float32Array(W * H);
        let grad = 0, sat = 0, lum = 0, n = 0;
        for (let i = 0, p = 0; p < px.length; p += 4, i++) {
          L[i] = 0.2126*px[p] + 0.7152*px[p+1] + 0.0722*px[p+2];
          const mx = Math.max(px[p],px[p+1],px[p+2]), mn = Math.min(px[p],px[p+1],px[p+2]);
          sat += mx > 0 ? (mx-mn)/mx : 0; lum += L[i]; n++;
        }
        for (let y = 1; y < H-1; y++) for (let x = 1; x < W-1; x++) {
          const i = y*W+x; grad += Math.abs(L[i]-L[i+1]) + Math.abs(L[i]-L[i+W]);
        }
        window.__shot = c2.toDataURL('image/png');
        resolve({
          sharpness: +(grad / ((W-2)*(H-2))).toFixed(3),
          saturation: +(sat / n).toFixed(4),
          meanLum: +(lum / n).toFixed(1),
        });
      } catch (e) { resolve({ err: String(e) }); }
    });
  });
`;

async function grab(page, label) {
  await page.evaluate(HELPERS);
  let m = null;
  for (let i = 0; i < 40 && !m; i++) {
    m = await page.evaluate(() => window.__wbGrab()).catch(() => null);
    if (!m) await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
  }
  const shot = await page.evaluate(() => window.__shot || '').catch(() => '');
  if (shot) writeFileSync(`${OUT}/post-${label}.png`, Buffer.from(shot.split(',')[1], 'base64'));
  return m;
}

const browser = await chromium.launch({ channel: 'chrome' });
const vp = { width: 1080, height: 540 };

// 预热（首黑铁律）
{
  const w = await browser.newPage({ viewport: vp });
  await w.goto('http://localhost:5173/post-probe.html?model=/models/butterfly.spz&post=none', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await w.waitForTimeout(8000);
  await w.close();
  console.log('[warmup] done');
}

const results = {};
for (const post of ['none', 'aces', 'sharp']) {
  const p = await browser.newPage({ viewport: vp });
  await p.goto(`http://localhost:5173/post-probe.html?model=${MODEL}&post=${post}&blur=0.12`, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction('window.__postReady && window.__postReady.n > 0', { timeout: 240000 }).catch(() => {});
  await p.waitForTimeout(2500);
  results[`post-${post}`] = await grab(p, post);
  await p.close();
  console.log(`post-${post}`, JSON.stringify(results[`post-${post}`]));
}

await browser.close();
writeFileSync(`${OUT}/post-summary.json`, JSON.stringify(results, null, 2));
console.log('POST_DONE');
