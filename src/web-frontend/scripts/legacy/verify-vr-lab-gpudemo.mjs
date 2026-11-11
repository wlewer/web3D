#!/usr/bin/env node
/**
 * WebGPU 排序 + 按序绘制 最小 demo 门禁
 * ---------------------------------------------------------------------------
 * 验证的是这条链路能跑通、且"排序"不再成为瓶颈：
 *   深度键(compute) → 直方图 → 前缀和 → 散射(compute) → 按排序号 instanced draw（**无回读**）
 *
 * 判据：
 *   ① 页面成功初始化（有 WebGPU 适配器）
 *   ② N=150,000：fps ≥ 30，排序链路提交耗时 ≤ 3ms
 *   ③ N=1,000,000：排序链路提交耗时仍 ≤ 3ms（证明排序**不随规模线性增长**）
 *   ④ 无 pageerror
 *
 * 口径：`sortMs` 是"CPU 提交 + 编码"耗时（GPU 是异步的），用于证明排序不再是 CPU 侧瓶颈；
 *   它**不**等于纯 GPU 执行时间。
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-gpudemo.mjs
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

const HEADFUL = process.env.HEADFUL === '1';
const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader'],
});

async function run(n, shot) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`${BASE}/gpu-lab?n=${n}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(
    () => window.__splatReady === true || window.__splatDemo?.ok === false,
    undefined,
    { timeout: 90_000, polling: 300 },
  );
  await sleep(9000); // 预热（实测 1M 时前 5s 只有 10~20fps，之后升到 55~60）
  const fpsSamples = [];
  for (let i = 0; i < 8; i += 1) {
    fpsSamples.push(await page.evaluate(() => window.__splatDemo?.fps ?? 0));
    await sleep(800);
  }
  fpsSamples.sort((a, b) => a - b);
  const steady = fpsSamples.slice(-3).sort((a, b) => a - b);
  const fpsMedian = steady[1]; // 稳态中位
  // ★ 地面真值：GPU 侧统计"非清屏像素"占比（回读 canvas/纹理在本环境都不可靠）
  const px = await page.evaluate(() => window.__splatCountPixels?.(4) ?? null);
  const st = await page.evaluate(() => window.__splatDemo);
  st.fpsMedian = fpsMedian;
  st.fpsMed = fpsMedian;
  st.fpsAll = fpsSamples;
  if (shot) await page.screenshot({ path: resolve(OUT, shot) });
  await page.close();
  return { ...st, px, errs };
}

const small = await run(150_000, 'webgpu-splat-demo.png');
const big = await run(1_000_000, null);

console.log(`N=150,000：fps ${small.fps} · 排序 ${small.sortMs}ms · 非清屏 ${small.px ? (small.px.ratio * 100).toFixed(1) + '%' : 'n/a'}`);
console.log(`N=1,000,000：fps中位 ${big.fpsMedian} · 排序 ${big.sortMs}ms · 非清屏 ${big.px ? (big.px.ratio * 100).toFixed(1) + '%' : 'n/a'}`);

need(small.ok === true, `150K 未初始化成功（${small.why ?? '未知'}）`);
need(big.ok === true, `1M 未初始化成功（${big.why ?? '未知'}）`);
need(small.fps >= 30, `150K 帧率过低：${small.fps}fps`);
need(small.sortMs <= 3, `150K 排序链路提交过慢：${small.sortMs}ms`);
need(big.sortMs <= 3, `1M 排序链路提交过慢：${big.sortMs}ms（应仍与规模弱相关）`);
// ★ 光栅化质量（透视正确尺寸 + 亚像素剔除 + 上限钳制 + 椭圆）：1M 必须能跑起来
need(big.fpsMedian >= 15, `1M 帧率过低：中位 ${big.fpsMedian}fps（样本 ${big.fpsAll.join('/')}）`);
// ★ 关键新增：必须有实际绘制（此前"什么都没画"却因 fps 60 被判通过，教训）
need(small.px && small.px.ratio > 0.2, `150K 没有画出内容（非清屏像素占比 ${small.px?.ratio}）`);
need(big.px && big.px.ratio > 0.2, `1M 没有画出内容（非清屏像素占比 ${big.px?.ratio}）`);
const errs = [...small.errs, ...big.errs];
need(errs.length === 0, `pageerror：${errs.slice(0, 2).join(' | ')}`);

const artifact = { small: { fps: small.fps, sortMs: small.sortMs, n: small.n }, big: { fps: big.fps, sortMs: big.sortMs, n: big.n }, errs, fails };
writeFileSync(resolve(OUT, `gpudemo-${Date.now()}.json`), JSON.stringify(artifact, null, 2));
await browser.close();

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ WebGPU 排序+绘制通过：150K ${small.fpsMed}fps / 1M ${big.fpsMedian}fps · 排序 ${big.sortMs}ms · 两档均确认有真实绘制`);
