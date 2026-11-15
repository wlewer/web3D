#!/usr/bin/env node
/**
 * 客观图像诊断（不需要视觉模型）
 * ---------------------------------------------------------------------------
 * 从 WebGPU 画布把像素读进 2D canvas，按网格统计亮度/梯度，自动标记：
 *   ① 空洞(hole)：某格几乎全黑，但四周都亮 ⇒ 瓦片缺失/剔除过度
 *   ② 色偏(cast)：整幅 R/G/B 均值失衡
 *   ③ 条带(banding)：列均值或行均值方差异常 ⇒ 瓦片接缝/条纹
 *   ④ 死区(dead)：整幅极暗（渲染失败）
 *
 * 用法：HEADFUL=1 node scripts/probe-image-quality.mjs [--gpu=<url params>]
 * 输出：控制台网格表 + test-artifacts/image-quality-*.json，失败时退出码 1
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const MF = process.env.MF || '/vrlab-tiles/euro-living/webgpu-tiles.json';
const CAM = process.env.CAM || '1.35,1.51,4.59,4.49,1.51,-1.72';
const EXTRA = process.env.GPU_PARAMS || '';
const GRID = Number(process.env.GRID || 8);
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEADFUL = process.env.HEADFUL === '1';

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: null });
const url = `${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&hud=0&dpr=1&drs=0${EXTRA ? `&${EXTRA}` : ''}&t=${Date.now()}`;
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180_000 });
await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
await sleep(Number(process.env.DWELL || 12_000));

const res = await page.evaluate(async (grid) => {
  if (!window.__gpuReadPixels) return { error: '页面未暴露 __gpuReadPixels' };
  const img = await window.__gpuReadPixels();
  const W = img.w, H = img.h, lum = img.lum;
  const n = W * H;
  const cw = Math.floor(W / grid), ch = Math.floor(H / grid);
  const cells = [];
  for (let gy = 0; gy < grid; gy += 1) {
    const row = [];
    for (let gx = 0; gx < grid; gx += 1) {
      let s = 0, cnt = 0, grad = 0;
      for (let y = gy * ch; y < (gy + 1) * ch; y += 1) {
        for (let x = gx * cw; x < (gx + 1) * cw; x += 1) {
          const i = y * W + x;
          s += lum[i]; cnt += 1;
          if (x + 1 < W) grad += Math.abs(lum[i] - lum[i + 1]);
        }
      }
      row.push({ luma: +(s / cnt).toFixed(3), grad: +(grad / cnt).toFixed(4) });
    }
    cells.push(row);
  }
  const holes = [];
  for (let gy = 0; gy < grid; gy += 1) for (let gx = 0; gx < grid; gx += 1) {
    const me = cells[gy][gx].luma;
    let sn = 0, cn = 0;
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const y = gy + dy, x = gx + dx;
      if ((dy || dx) && y >= 0 && y < grid && x >= 0 && x < grid) { sn += cells[y][x].luma; cn += 1; }
    }
    if (cn && me < 0.02 && sn / cn > 0.12) holes.push({ gx, gy, luma: me, neighbors: +(sn / cn).toFixed(3) });
  }
  const colMean = new Array(grid).fill(0), rowMean = new Array(grid).fill(0);
  for (let gy = 0; gy < grid; gy += 1) for (let gx = 0; gx < grid; gx += 1) {
    colMean[gx] += cells[gy][gx].luma / grid;
    rowMean[gy] += cells[gy][gx].luma / grid;
  }
  const variance = (a) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length; };
  return {
    size: [W, H],
    meanLuma: +(lum.reduce((a, b) => a + b, 0) / n).toFixed(4),
    rgb: img.rgb,
    cells, holes,
    colVar: +variance(colMean).toFixed(5),
    rowVar: +variance(rowMean).toFixed(5),
    drs: window.__drs?.() ?? null,
    splats: window.__splatDemo?.splats ?? 0,
  };
}, GRID);

await browser.close();

if (res.error) {
  console.error('✗ 诊断失败：', res.error);
  process.exit(1);
}

// ── 打印网格表 ──
const shade = (v) => (v > 0.5 ? '██' : v > 0.32 ? '▓▓' : v > 0.18 ? '▒▒' : v > 0.06 ? '░░' : '  ');
console.log(`画布 ${res.size.join('×')} · 高斯 ${res.splats.toLocaleString()} · 平均亮度 ${res.meanLuma} · RGB ${res.rgb.join('/')} · DRS ${JSON.stringify(res.drs)}`);
console.log(`亮度网格 ${GRID}×${GRID}（█亮 ▓中 ▒暗 ░很暗 空白=近黑）：`);
for (const row of res.cells) console.log('  ' + row.map((c) => shade(c.luma)).join('') + '   ' + row.map((c) => c.luma.toFixed(2)).join(' '));
console.log(`列均值方差 ${res.colVar} · 行均值方差 ${res.rowVar}`);
if (res.holes.length) {
  console.log(`⚠ 疑似空洞 ${res.holes.length} 处：`);
  for (const h of res.holes.slice(0, 8)) console.log(`   格(${h.gx},${h.gy}) 亮度 ${h.luma} vs 邻域 ${h.neighbors}`);
}

const fails = [];
if (res.meanLuma < 0.02) fails.push(`整幅过暗（meanLuma=${res.meanLuma}），可能渲染失败`);
if (res.holes.length > 0) fails.push(`检测到 ${res.holes.length} 处空洞（瓦片缺失/剔除过度）`);
const cast = Math.max(...res.rgb) - Math.min(...res.rgb);
if (cast > 0.12) fails.push(`色偏明显：RGB 差 ${cast.toFixed(3)}`);

writeFileSync(resolve(OUT, `image-quality-${Date.now()}.json`), JSON.stringify({ res, fails }, null, 2));
if (fails.length) {
  console.error(`\n✗ ${fails.length} 项：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 图像诊断通过：无空洞、无死区、无明显色偏');
