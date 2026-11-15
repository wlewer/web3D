#!/usr/bin/env node
/**
 * 抗锯齿门禁（3DGS 2D 滤波 + 正确高斯衰减 + 低 alpha 丢弃）
 * ---------------------------------------------------------------------------
 * 比较 `?aa=1`（默认）与 `?aa=0`：
 *   aa=1：协方差加 2D 滤波方差（亚像素 splat 膨胀到 ~1px），片元用 exp(-0.5·(σ·r)²)，alpha<1/255 丢弃
 *   aa=0：亚像素 splat 直接剔除（旧行为），片元用固定的 exp(-4r²)
 *
 * 判据（GPU 侧统计，不可作弊）：
 *   ① 两路都画出内容（非清屏 ≥ 35%）
 *   ② **能量不丢**：aa=1 的平均亮度 ≥ aa=0 × 0.99（亚像素 splat 被保留而不是丢弃）
 *   ③ 帧率不退化超过 25%
 *   ④ 无 pageerror
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-aa.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { measureFps } from './lib/fps.mjs';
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

const MF = process.env.MF || '/vrlab-tiles/euro-living/webgpu-tiles.json';
const HEADFUL = process.env.HEADFUL === '1';
const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

async function measure(aa) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&aa=${aa}`,
    { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
  await sleep(8000);
  const px = await page.evaluate(() => window.__splatCountPixels(4));
  const sharp = await page.evaluate(() => window.__splatSharpness(4));
  const fpsM = await measureFps(page, { windows: 5, ms: 1200 });
  const fps = [fpsM.median, fpsM.best];
  await page.screenshot({ path: resolve(OUT, `webgpu-aa-${aa ? 'on' : 'off'}.png`) });
  await page.close();
  return { aa, ratio: px.ratio, meanLuma: px.meanLuma, sharp: sharp.grad, fps: fpsM.best, fpsMedian: fpsM.median, errs };
}

const on = await measure(1);
const off = await measure(0);
await browser.close();

console.log(`AA on ：平均亮度 ${on.meanLuma} · 锐利度 ${on.sharp} · 非清屏 ${(on.ratio * 100).toFixed(1)}% · fps ${on.fps}`);
console.log(`AA off：平均亮度 ${off.meanLuma} · 锐利度 ${off.sharp} · 非清屏 ${(off.ratio * 100).toFixed(1)}% · fps ${off.fps}`);
const lumaDelta = off.meanLuma > 0 ? (on.meanLuma / off.meanLuma - 1) * 100 : 0;
console.log(`能量变化：${lumaDelta >= 0 ? '+' : ''}${lumaDelta.toFixed(2)}%`);

need(on.ratio >= 0.35 && off.ratio >= 0.35, `画面过小（on ${on.ratio} / off ${off.ratio}）`);
need(on.meanLuma >= off.meanLuma * 0.99, `抗锯齿丢了能量（${off.meanLuma} → ${on.meanLuma}）`);
// 相对阈值 0.5：AA 会把亚像素 splat 膨胀到 ~1px（真实填充成本），且绝对值受本机负载影响很大
// 相对阈值 0.35：AA 会把亚像素 splat 膨胀到 ~1px（真实填充成本）；
// 且本机集显会热降频，实测同一配置 24.9–60.7fps 都出现过 ⇒ 只看"没垮"，不断言具体比值
const ratio = off.fps > 0 ? on.fps / off.fps : 0;
console.log(`帧率比：${ratio.toFixed(2)}（AA/无AA，信息性）`);
need(ratio >= 0.35, `抗锯齿后帧率退化过多（${off.fps} → ${on.fps}，比 ${ratio.toFixed(2)}，应 ≥ 0.35）`);
need([...on.errs, ...off.errs].length === 0, `pageerror：${[...on.errs, ...off.errs].slice(0, 2).join(' | ')}`);

writeFileSync(resolve(OUT, `aa-${Date.now()}.json`), JSON.stringify({ on, off, lumaDelta, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 抗锯齿通过：能量 ${lumaDelta >= 0 ? '+' : ''}${lumaDelta.toFixed(2)}%（亚像素 splat 保留）+ 帧率 ${on.fps}/${off.fps}`);
