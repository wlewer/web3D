/**
 * ★ A/B 渲染栈画质探针 v2（2026-09-29）：blurAmount 变量 + 城堡模型（用户投诉对象）
 *   node src/web-frontend/scripts/_probe-ab-stack.mjs --castle
 * 输出：清晰度/饱和度/均亮 + 终态 PNG（_quality-shots/）。
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const OUT = 'd:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots';
mkdirSync(OUT, { recursive: true });
const useCastle = process.argv.includes('--castle');
const CAT = 'http://localhost:8000/static-models/cat-new.ply';
const CASTLE = 'http://localhost:8000/static-models/4aa7e495_output.ply';
const MODEL = useCastle ? CASTLE : CAT;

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

async function grab(pageOrFrame, label) {
  await pageOrFrame.evaluate(HELPERS);
  let m = null;
  for (let i = 0; i < 30 && !m; i++) {
    m = await pageOrFrame.evaluate(() => window.__wbGrab()).catch(() => null);
    if (!m) await pageOrFrame.evaluate(() => new Promise((r) => setTimeout(r, 500)));
  }
  const shot = await pageOrFrame.evaluate(() => window.__shot || '').catch(() => '');
  if (shot) writeFileSync(`${OUT}/${label}.png`, Buffer.from(shot.split(',')[1], 'base64'));
  return m;
}

const browser = await chromium.launch({ channel: 'chrome' });
const results = {};
const vp = { width: 1080, height: 540 };

// 预热（首黑铁律）
{
  const w = await browser.newPage({ viewport: vp });
  await w.goto('http://localhost:5173/ab-probe.html?model=/models/butterfly.spz', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await w.waitForTimeout(8000);
  await w.close();
  console.log('[warmup] done');
}

// 我们的栈：blur 0.3（现状） vs 0（候选）
for (const [key, blur] of [['A-blur0.3', 0.3], ['A-blur0.12', 0.12]]) {
  const p = await browser.newPage({ viewport: vp });
  await p.goto(`http://localhost:5173/ab-probe.html?model=${MODEL}&blur=${blur}`, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction('window.__abReady && window.__abReady.n > 0', { timeout: 180000 }).catch(() => {});
  await p.waitForTimeout(2500);
  results[key] = await grab(p, key);
  await p.close();
  console.log(key, JSON.stringify(results[key]));
}

// viewer26：同模型
{
  const p = await browser.newPage({ viewport: vp });
  await p.goto(`http://localhost:8000/app/supersplat-viewer26/index.html?content=${encodeURIComponent(MODEL)}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(useCastle ? 45000 : 20000);
  results['B-viewer26'] = await grab(p, 'B-viewer26');
  await p.close();
  console.log('B-viewer26', JSON.stringify(results['B-viewer26']));
}

await browser.close();
writeFileSync(`${OUT}/ab-summary${useCastle ? '-castle' : ''}.json`, JSON.stringify(results, null, 2));
console.log('AB_DONE');
