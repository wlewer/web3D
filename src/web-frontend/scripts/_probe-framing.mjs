/**
 * 取景混杂变量验证（2026-09-29）：同模型同 post=none，只改 zoom 取景系数
 * 若 sharpness 随 zoom 大幅变化 ⇒ 梯度指标被取景框主导，「4x 差距」结论须修正
 *   node src/web-frontend/scripts/_probe-framing.mjs
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const OUT = 'd:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots';
mkdirSync(OUT, { recursive: true });
const MODEL = 'http://localhost:8000/static-models/4aa7e495_output.ply';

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
        let grad = 0, n = 0;
        for (let i = 0, p = 0; p < px.length; p += 4, i++) L[i] = 0.2126*px[p] + 0.7152*px[p+1] + 0.0722*px[p+2];
        for (let y = 1; y < H-1; y++) for (let x = 1; x < W-1; x++) {
          const i = y*W+x; grad += Math.abs(L[i]-L[i+1]) + Math.abs(L[i]-L[i+W]);
        }
        window.__shot = c2.toDataURL('image/png');
        resolve({ sharpness: +(grad / ((W-2)*(H-2))).toFixed(3) });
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
  if (shot) writeFileSync(`${OUT}/framing-${label}.png`, Buffer.from(shot.split(',')[1], 'base64'));
  return m;
}

const browser = await chromium.launch({ channel: 'chrome' });
const vp = { width: 1080, height: 540 };

// 预热
{
  const w = await browser.newPage({ viewport: vp });
  await w.goto('http://localhost:5173/post-probe.html?model=/models/butterfly.spz&post=none', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await w.waitForTimeout(8000);
  await w.close();
}

const results = {};
for (const zoom of ['2.0', '1.25', '0.6']) {
  const p = await browser.newPage({ viewport: vp });
  await p.goto(`http://localhost:5173/post-probe.html?model=${MODEL}&post=none&blur=0.12&zoom=${zoom}`, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction('window.__postReady && window.__postReady.n > 0', { timeout: 240000 }).catch(() => {});
  await p.waitForTimeout(2000);
  results[`zoom-${zoom}`] = await grab(p, zoom.replace('.', '_'));
  await p.close();
  console.log(`zoom-${zoom}`, JSON.stringify(results[`zoom-${zoom}`]));
}

await browser.close();
writeFileSync(`${OUT}/framing-summary.json`, JSON.stringify(results, null, 2));
console.log('FRAMING_DONE');
