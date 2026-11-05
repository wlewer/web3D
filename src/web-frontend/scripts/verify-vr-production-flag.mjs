#!/usr/bin/env node
/**
 * 生产链路闸门 e2e（Stage 1 收口）
 * ---------------------------------------------------------------------------
 * 验证「默认零行为变化 + 显式开启才生效」这条铁律在**生产页**上真的成立：
 *   ① /showcase                    ⇒ __wbVrRuntime / __wbVrSpark 均不存在（默认关）
 *   ② /showcase?vr=0               ⇒ 同上（显式熔断）
 *   ③ /showcase?vr=1&preset=mobileMid ⇒ 两者存在，且 spark 的 lodSplatCount / minSortIntervalMs
 *                                      与 deviceBudget 预设逐字段一致（"配了=生效"，不是假绿灯）
 *   ④ 页面无 console error
 *
 * 用法：node src/web-frontend/scripts/verify-vr-production-flag.mjs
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

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

async function probe(query) {
  await page.goto(`${BASE}/showcase${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  // SparkEngineAdapter 在 mount 时创建 SparkRenderer；等它挂上（最多 30s，页面本身可能还在拉模型）
  await page.waitForFunction(() => !!document.querySelector('canvas'), undefined, { timeout: 60_000 });
  await sleep(1500);
  return await page.evaluate(() => {
    const w = window;
    const sp = w.__wbVrSpark;
    return {
      runtime: w.__wbVrRuntime ?? null,
      hasSpark: !!sp,
      spark: sp
        ? {
            enableLod: !!sp.enableLod,
            lodSplatCount: sp.lodSplatCount ?? null,
            lodSplatScale: sp.lodSplatScale ?? null,
            lodRenderScale: sp.lodRenderScale ?? null,
            minSortIntervalMs: sp.minSortIntervalMs ?? null,
            coneFov0: sp.coneFov0 ?? null,
          }
        : null,
    };
  });
}

const off = await probe('');
const cut = await probe('?vr=0');
const on = await probe('?vr=1&preset=mobileMid');

console.log('\n默认（不带参数）:', JSON.stringify(off));
console.log('显式熔断 ?vr=0 :', JSON.stringify(cut));
console.log('显式开启 ?vr=1 :', JSON.stringify(on));

// ① 默认关：不得出现任何注入痕迹
need(off.runtime === null, '默认（无参数）不应挂 __wbVrRuntime（说明默认被意外开启）');
need(off.hasSpark === false, '默认（无参数）不应挂 __wbVrSpark');
// ② 显式熔断
need(cut.runtime === null, '?vr=0 应完全关闭（runtime 仍被挂上）');
need(cut.hasSpark === false, '?vr=0 不应挂 __wbVrSpark');
// ③ 显式开启：预算逐字段落到 Spark
need(!!on.runtime, '?vr=1 未挂 __wbVrRuntime（闸门没生效）');
need(on.hasSpark, '?vr=1 未挂 __wbVrSpark（无法核对预算是否写入）');
if (on.runtime && on.spark) {
  const b = on.runtime.budget;
  need(on.spark.lodSplatCount === b.lodSplatCount, `lodSplatCount 未落到 Spark：${on.spark.lodSplatCount} ≠ ${b.lodSplatCount}`);
  need(on.spark.minSortIntervalMs === b.minSortIntervalMs, `minSortIntervalMs 未落：${on.spark.minSortIntervalMs} ≠ ${b.minSortIntervalMs}`);
  need(on.spark.lodRenderScale === b.lodRenderScale, `lodRenderScale 未落：${on.spark.lodRenderScale} ≠ ${b.lodRenderScale}`);
  need(on.spark.enableLod === on.runtime.enableLod, `enableLod 口径不一致：${on.spark.enableLod} vs ${on.runtime.enableLod}`);
  console.log(`\n落盘核对：spark.lodSplatCount=${on.spark.lodSplatCount} sortMs=${on.spark.minSortIntervalMs} renderScale=${on.spark.lodRenderScale}`);
}
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

await browser.close();
writeFileSync(resolve(OUT, `vrlan-prod-flag-${Date.now()}.json`), JSON.stringify({ off, cut, on, errors, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 生产闸门通过：默认关 / ?vr=0 熔断 / ?vr=1 预算逐字段落到 SparkRenderer');
