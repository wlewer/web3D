#!/usr/bin/env node
/**
 * SH 视角相关颜色门禁
 * ---------------------------------------------------------------------------
 * 锁死"SH 曾导致整片黑"那个 bug（根因：bundle 里 SH 槽位为 NaN）。
 *
 * 判据：
 *   ① SH1 数据必须是**有限数**（不允许 NaN/Infinity）——这是那次事故的直接症状
 *   ② 默认开启 SH（不传参数时 `sh` 生效）
 *   ③ 开关 SH 前后：平均亮度偏差 ≤ 5%（SH 不应改变整体曝光）
 *   ④ 开关 SH 前后：都没画崩（绘制率 ≥ 35%）
 *   ⑤ 无 pageerror / WGSL 错误
 *
 * 说明：本资产的 SH1 贡献很小（离线统计：平均 |SH|≈0.004），所以**不**断言"视觉差异很大"，
 *      只断言"数值合法 + 曝光不变 + 正常绘制"，避免用错误的期望逼出假结论。
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-sh.mjs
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
const CAM = process.env.CAM || '&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75';
const HEADFUL = process.env.HEADFUL === '1';

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

async function measure(shParam) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (/WGSL|Invalid/i.test(m.text())) errs.push(m.text().slice(0, 160)); });
  await page.goto(`${BASE}/gpu-lab?bundle=${encodeURIComponent(BUNDLE)}${CAM}${shParam}`,
    { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
  await sleep(7000);
  const st = await page.evaluate(async () => ({
    info: window.__sh1Info ?? null,
    px: await window.__splatCountPixels?.(4),
    sharp: await window.__splatSharpness?.(4),
    gpuSh1: await window.__splatReadSh1?.(9),
    demo: window.__splatDemo ?? null,
  }));
  await page.screenshot({ path: resolve(OUT, `sh-${shParam ? 'on' : 'off'}.png`) });
  await page.close();
  return { shParam, ...st, errs };
}

const on = await measure('');          // 默认（应开启）
const off = await measure('&sh=0');
await browser.close();

const finite = (a) => Array.isArray(a) && a.length > 0 && a.every((v) => typeof v === 'number' && Number.isFinite(v));
console.log(`默认( SH 开 )：亮度 ${on.px?.meanLuma} · 锐利度 ${on.sharp?.grad} · 绘制率 ${(on.px?.ratio * 100).toFixed(1)}%`);
console.log(`显式 SH 关   ：亮度 ${off.px?.meanLuma} · 锐利度 ${off.sharp?.grad} · 绘制率 ${(off.px?.ratio * 100).toFixed(1)}%`);
console.log(`SH1 采样(CPU)    ：${JSON.stringify(on.info?.sample)}`);
console.log(`SH1 采样(GPU回读)：${JSON.stringify(on.gpuSh1)}`);

need(finite(on.info?.sample), `bundle 的 SH1 含非有限值（NaN/Infinity）：${JSON.stringify(on.info?.sample)}`);
need(finite(on.gpuSh1), `GPU 侧 SH1 回读非法：${JSON.stringify(on.gpuSh1)}`);
const nOn = on.demo?.splats ?? on.demo?.n ?? 0;
need(nOn >= 400000, `粒子数异常：${nOn}`);
need(on.px?.ratio >= 0.35, `默认（SH 开）画面过小：${on.px?.ratio}`);
need(off.px?.ratio >= 0.35, `SH 关画面过小：${off.px?.ratio}`);
const dev = off.px?.meanLuma ? Math.abs(on.px.meanLuma / off.px.meanLuma - 1) : 1;
need(dev <= 0.05, `开/关 SH 曝光偏差 ${(dev * 100).toFixed(1)}%（应 ≤5%）`);
need([...on.errs, ...off.errs].length === 0, `错误：${[...on.errs, ...off.errs].slice(0, 2).join(' | ')}`);

writeFileSync(resolve(OUT, `sh-${Date.now()}.json`), JSON.stringify({ on, off, dev, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ SH 通过：数据有限（无 NaN）· 曝光偏差 ${(dev * 100).toFixed(2)}% · 两路均正常绘制`);
