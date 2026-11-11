#!/usr/bin/env node
/**
 * 相机约定扫描：找出 vr-lab(eye/target) → viewer26(camera=position+angles) 的正确映射
 * ---------------------------------------------------------------------------
 * 背景：同一资产同一机位，产品只覆盖 28.7% 而我们是 98.6%，说明角度约定不一致。
 * 做法：锁定我们一侧的参考图，然后在产品侧遍历若干 yaw/pitch 约定，算相关性，取最优。
 *
 * 用法：HEADFUL=1 node scripts/probe-camera-convention.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const SPZ = process.env.SPZ || '/vrlab-assets/euro-living/euro-d50.spz';
const TILES = process.env.TILES || '/vrlab-tiles/euro-living/webgpu-tiles.json';
const CAM = process.env.CAM || '1.35,1.51,4.59,4.49,1.51,-1.72';
const FOV = Number(process.env.FOV || 75);
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const W = 960, H = 540;

const [ex, ey, ez, tx, ty, tz] = CAM.split(',').map(Number);
const f = [tx - ex, ty - ey, tz - ez];
const L = Math.hypot(...f) || 1;
const nf = f.map((v) => v / L);
const pitch0 = Math.asin(Math.max(-1, Math.min(1, nf[1])));
const yaw0 = Math.atan2(-nf[0], -nf[2]);
const DEG = 180 / Math.PI;

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

/** 我们一侧参考图 */
async function grabOurs() {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(TILES)}&cam=${CAM}&fov=${FOV}&hud=0&drs=0&dpr=1&tm=aces&sharp=0.3`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 9000));
  const buf = await page.screenshot({ type: 'png' });
  await page.close();
  return decodePng(buf);
}

/** 产品一侧：给定 angles 拍一张 */
async function grabProduct(angles, extra = '&webgl=1') {
  const camera = JSON.stringify({ position: [ex, ey, ez], angles, fov: FOV });
  const url = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1${extra}&camera=${encodeURIComponent(camera)}`;
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });
  // 等画面出现
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 800));
    const b2 = await page.screenshot({ type: 'png' }).catch(() => null);
    if (b2 && imageStats(decodePng(b2)).coverage > 0.05) break;
  }
  await new Promise((r) => setTimeout(r, 4000));
  const buf = await page.screenshot({ type: 'png' });
  await page.close();
  return decodePng(buf);
}

function corrOf(A, B) {
  const w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
  const g = (img) => {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const o = (y * img.width + x) * 4;
      out[y * w + x] = (img.rgba[o] * 0.299 + img.rgba[o + 1] * 0.587 + img.rgba[o + 2] * 0.114) / 255;
    }
    return out;
  };
  const a = g(A), b = g(B);
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= a.length;
  let cn = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i += 1) { const x = a[i] - ma, y = b[i] - mb; cn += x * y; va += x * x; vb += y * y; }
  return cn / Math.sqrt((va || 1) * (vb || 1));
}

console.log('采集我们一侧参考…');
const ours = await grabOurs();
const ourSt = imageStats(ours);
console.log(`我们: 亮度 ${ourSt.luma} · 覆盖 ${(ourSt.coverage * 100).toFixed(1)}% · 梯度 ${ourSt.grad}`);

// 候选约定：yaw 四种 × pitch 两种（含不取负）
const cands = [
  { name: 'A: yaw0, pitch0', angles: [pitch0 * DEG, yaw0 * DEG, 0] },
  { name: 'B: -yaw0, pitch0', angles: [pitch0 * DEG, -yaw0 * DEG, 0] },
  { name: 'C: yaw0+180, pitch0', angles: [pitch0 * DEG, yaw0 * DEG + 180, 0] },
  { name: 'D: -yaw0+180, pitch0', angles: [pitch0 * DEG, -yaw0 * DEG + 180, 0] },
  { name: 'E: yaw0, -pitch0', angles: [-pitch0 * DEG, yaw0 * DEG, 0] },
  { name: 'F: -yaw0, -pitch0', angles: [-pitch0 * DEG, -yaw0 * DEG, 0] },
  { name: 'G: yaw0+90, pitch0', angles: [pitch0 * DEG, yaw0 * DEG + 90, 0] },
  { name: 'H: yaw0-90, pitch0', angles: [pitch0 * DEG, yaw0 * DEG - 90, 0] },
];

const rows = [];
for (const c of cands) {
  const img = await grabProduct(c.angles);
  const st = imageStats(img);
  const corr = corrOf(ours, img);
  rows.push({ ...c, st, corr: +corr.toFixed(4) });
  console.log(`${c.name.padEnd(22)} 覆盖 ${(st.coverage * 100).toFixed(1).padStart(5)}% · 亮度 ${st.luma} · 相关 ${corr.toFixed(4)}`);
}

await browser.close();
rows.sort((a, b) => b.corr - a.corr);
writeFileSync(resolve(OUT, `camera-convention-${Date.now()}.json`), JSON.stringify({ cam: CAM, yaw0Deg: +(yaw0 * DEG).toFixed(3), pitch0Deg: +(pitch0 * DEG).toFixed(3), rows }, null, 2));
console.log(`\n最佳约定: ${rows[0].name}（相关 ${rows[0].corr}）`);
if (rows[0].corr > 0.5) console.log('✓ 找到可用映射');
else console.log('⚠ 仍未找到高相关映射：可能是资产本身不同（decimation/朝向/尺度），需换同源资产再试');
