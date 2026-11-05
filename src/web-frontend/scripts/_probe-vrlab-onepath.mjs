#!/usr/bin/node
/**
 * 关键判定实验：画质差异来自"LoD 数据"还是"enableLod 代码路径"？
 * A：加载 lod=0（无 LoD 数据），enableLod=false  → 截图 A
 * B：同一页面把 spark.enableLod=true（**仍然没有 LoD 数据**）→ 截图 B
 * C：另开一页 vr=1（有 LoD 数据 + enableLod）    → 截图 C
 * 判据：A≈B（SSIM≈1）说明"代码路径中性"，差异来自 LoD 数据；
 *       A≠B（低）说明 enableLod 路径本身改变了渲染（编码/排序/不透明度）。
 * 用法：node scripts/_probe-vrlab-onepath.mjs
 */
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
const MODEL = '/models/butterfly-ai.spz';
const W = 64;
const H = 36;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const gray = async (p) => new Uint8Array(await sharp(p).resize(W, H, { fit: 'fill' }).greyscale().raw().toBuffer());
function ssim(a, b) {
  const L = 255, C1 = (0.01 * L) ** 2, C2 = (0.03 * L) ** 2, win = 8;
  let acc = 0, n = 0;
  for (let y = 0; y + win <= H; y += win) {
    for (let x = 0; x + win <= W; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const i = (y + dy) * W + (x + dx);
          sa += a[i]; sb += b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; sab += a[i] * b[i];
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const va = saa / cnt - ma * ma, vb = sbb / cnt - mb * mb;
      const cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      n += 1;
    }
  }
  return acc / n;
}
const mad = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 1) s += Math.abs(a[i] - b[i]); return s / a.length; };

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

async function open(query) {
  await page.goto(`${BASE}/vr-lab?model=${encodeURIComponent(MODEL)}&orbit=1&${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, { timeout: 120000 });
  await sleep(1500);
  await page.evaluate(() => { window.__vrLab?.setOrbit?.(false); window.__vrLab?.resetCamera?.(); });
  await sleep(700);
}
async function shot(tag) {
  const f = resolve(OUT, `onepath-${tag}.png`);
  await page.screenshot({ path: f });
  return f;
}

// A
await open('vr=1&lod=0');
const A = await gray(await shot('A-noLod-off'));
const activeA = await page.evaluate(() => window.__vrLab?.spark?.activeSplats ?? null);

// B：只把 enableLod 打开（没有任何 LoD 数据）
await page.evaluate(() => { window.__vrLab.spark.enableLod = true; window.__vrLab.spark.setDirty?.(); });
await sleep(1200);
const B = await gray(await shot('B-noLod-on'));
const activeB = await page.evaluate(() => window.__vrLab?.spark?.activeSplats ?? null);

// C：真 LoD
await open('vr=1&budget=0.08');
const C = await gray(await shot('C-lod'));
const activeC = await page.evaluate(() => window.__vrLab?.spark?.activeSplats ?? null);

await browser.close();

console.log('\n=== 判定：差异来自"数据"还是"代码路径" ===');
console.log(`A 无LoD数据 + enableLod=false  activeSplats=${activeA}`);
console.log(`B 无LoD数据 + enableLod=true   activeSplats=${activeB}`);
console.log(`C 有LoD数据 + enableLod=true   activeSplats=${activeC}`);
console.log(`\nA vs B（代码路径效应）: SSIM=${ssim(A, B).toFixed(4)}  MAD=${mad(A, B).toFixed(2)}`);
console.log(`A vs C（LoD 总效应）  : SSIM=${ssim(A, C).toFixed(4)}  MAD=${mad(A, C).toFixed(2)}`);
console.log('\n判读：A≈B ⇒ 代码路径中性，画质差异来自 LoD 数据本身；A≠B ⇒ enableLod 渲染路径改变了画面。');

