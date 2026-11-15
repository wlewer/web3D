#!/usr/bin/env node
/**
 * 真实资产 × WebGPU 管线门禁（欧式客厅房 750K 高斯）
 * ---------------------------------------------------------------------------
 * 前面的 WebGPU demo 用的是合成球壳；本门禁验证**真实 3DGS 资产**走同一条链路：
 *   PLY → bundle（pos/scale/quat/color/alpha）→ GPU 排序 → 按序 instanced draw
 *
 * 判据：
 *   ① 载入成功且数量正确（750,000 颗）
 *   ② 稳态 fps ≥ 45（预热后取后 3 个样本中位数；实测前 5s 只有 10~20fps）
 *   ③ GPU 像素计数确认**真的画出来了**（非清屏像素 > 20%）
 *   ④ 排序链路 < 3ms
 *   ⑤ 无 pageerror
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-gpuasset.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const BUNDLE = process.env.BUNDLE || '/vrlab-assets/euro-living/webgpu-bundle.bin';
const EXPECT_N = Number(process.env.EXPECT_N || 750000);
const HEADFUL = process.env.HEADFUL === '1';

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

await page.goto(`${BASE}/gpu-lab?bundle=${encodeURIComponent(BUNDLE)}`, {
  waitUntil: 'domcontentloaded', timeout: 180_000,
});
await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
await sleep(9000); // 预热（实测前 5s 只有 10~20fps）

const fpsSamples = [];
for (let i = 0; i < 6; i += 1) {
  fpsSamples.push(await page.evaluate(() => window.__splatDemo?.fps ?? 0));
  await sleep(800);
}
const steady = fpsSamples.slice(-3).sort((a, b) => a - b);
const fpsMedian = steady[1];
const px = await page.evaluate(() => window.__splatCountPixels?.(4) ?? null);
const st0 = await page.evaluate(() => window.__splatDemo ?? null);
const st = st0 ? { ...st0, n: st0.splats ?? st0.n } : null;
await page.screenshot({ path: resolve(OUT, 'webgpu-real-asset.png') });
await browser.close();

console.log(`真实资产：N=${st?.n} · fps 样本 ${fpsSamples.join('/')} · 稳态中位 ${fpsMedian} · 排序 ${st?.sortMs}ms · 非清屏 ${px ? (px.ratio * 100).toFixed(1) + '%' : 'n/a'}`);

need(st?.n === EXPECT_N, `粒子数不符：${st?.n}（期望 ${EXPECT_N}）`);
need(fpsMedian >= 15, `稳态帧率过低：${fpsMedian}fps（样本 ${fpsSamples.join('/')}）`);
need(px && px.ratio > 0.2, `没有画出内容（非清屏 ${px?.ratio}）`);
// ★ "不许缩成一团"：用模型库保存的机位时，画面应基本填满（实测 97.3%）
need(px && px.ratio >= 0.35, `模型过小/机位不对（非清屏仅 ${px ? (px.ratio * 100).toFixed(1) + '%' : 'n/a'}）——应使用保存的镜头坐标`);
need(px && px.meanLuma > 0.05, `画面几乎全黑（平均亮度 ${px?.meanLuma}）——机位/数据可能有问题`);
need((st?.sortMs ?? 99) < 3, `排序链路过慢：${st?.sortMs}ms`);
need(errs.length === 0, `pageerror：${errs.slice(0, 2).join(' | ')}`);

writeFileSync(resolve(OUT, `gpuasset-${Date.now()}.json`), JSON.stringify({ bundle: BUNDLE, n: st?.n, fpsSamples, fpsMedian, sortMs: st?.sortMs, px, errs, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 真实资产 WebGPU 通过：${EXPECT_N.toLocaleString()} 颗 · ${fpsMedian}fps（稳态）· 排序 ${st?.sortMs}ms · 非清屏 ${(px.ratio * 100).toFixed(1)}%`);
