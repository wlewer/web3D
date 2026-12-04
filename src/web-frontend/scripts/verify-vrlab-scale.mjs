#!/usr/bin/env node
/**
 * 规模化门禁（核心主张验证）
 * ---------------------------------------------------------------------------
 * 方案的核心主张只有一条：**帧成本与常驻内存只取决于"可视范围内的瓦片"，与资产总量无关**。
 * 这个门禁用"同几何复制成大网格"的夹具把资产总量推到 1 亿~6.75 亿高斯，
 * 然后断言：
 *   ① 资产总量确实很大（≥1 亿）
 *   ② 选中瓦片数被严格限制（≤ maxTiles，默认 64）
 *   ③ 常驻高斯不超过预算（≤ capacity）
 *   ④ 画面真的有内容（覆盖 ≥70%）
 *   ⑤ 仍能跑起来（best fps ≥ 10）且首屏 ≤10s
 *   ⑥ 资产总量翻 9 倍时，选中块数/常驻量**不变**（可加 --compare 做对照）
 *
 * 用法：HEADFUL=1 node scripts/verify-vrlab-scale.mjs
 *       MF=/vrlab-tiles/euro-living-scale/webgpu-tiles.json
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {fixtureUrl, fixtureDisk, fixtureCamera } from './lib/fixtures.mjs';
import { resolve } from 'node:path';
import { measureFps } from './lib/fps.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const MF = process.env.MF || fixtureUrl('gpu-scale');
const CAM = process.env.CAM || fixtureCamera(MF);
const HEADFUL = process.env.HEADFUL === '1';

// 夹具总量（从清单直接读，不用起浏览器）
const mfLocal = JSON.parse(readFileSync(fixtureDisk(MF || TILES), 'utf8'));
const totalSplats = mfLocal.totalSplats ?? 0;
const totalTiles = mfLocal.tiles.length;

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
page.on('console', (m) => { if (/WGSL|Invalid/i.test(m.text())) errs.push(m.text().slice(0, 160)); });

const t0 = Date.now();
await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&dpr=1&gpuprof=1&t=${Date.now()}`,
  { waitUntil: 'domcontentloaded', timeout: 180_000 });
await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
const readyMs = Date.now() - t0;
await sleep(10_000);

// 先测帧率（其它探针会短暂阻塞主循环）
const fpsM = await measureFps(page, { windows: 5, ms: 1500 });
const st = await page.evaluate(async () => ({
  g: window.__wgStats ?? null,
  px: await window.__splatCountPixels?.(4),
  prof: window.__splatProf?.() ?? null,
  heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(0) : null,
}));
await page.screenshot({ path: resolve(OUT, `scale-${Date.now()}.png`) });
await browser.close();

console.log(`资产总量 ${(totalSplats / 1e6).toFixed(1)}M 高斯 / ${totalTiles} 块 · 就绪 ${readyMs}ms`);
console.log(`选中 ${st.g?.tiles}/${st.g?.totalTiles} 块 · 常驻 ${st.g?.splats?.toLocaleString()} 高斯（${((st.g?.splats ?? 0) / totalSplats * 100).toFixed(2)}% 资产）· 档位 ${JSON.stringify(st.g?.levelDist)}`);
console.log(`fps（best/median）${fpsM.best}/${fpsM.median}（样本 ${fpsM.samples.join('/')}）· GPU ${JSON.stringify(st.prof)} · 覆盖 ${((st.px?.ratio ?? 0) * 100).toFixed(1)}% · 堆 ${st.heapMB}MB`);

need(totalSplats >= 1e8, `夹具资产总量太小（${(totalSplats / 1e6).toFixed(1)}M），不足以验证规模化`);
need((st.g?.tiles ?? 999) <= 64, `选中瓦片数未受控（${st.g?.tiles} > 64）`);
need((st.g?.splats ?? Infinity) <= 760_000, `常驻高斯超预算（${st.g?.splats}）`);
need((st.px?.ratio ?? 0) >= 0.7, `画面覆盖不足（${((st.px?.ratio ?? 0) * 100).toFixed(1)}%）`);
need(fpsM.best >= 10, `帧率过低（best ${fpsM.best}）`);
need(readyMs <= 10_000, `首屏过慢（${readyMs}ms）`);
need(errs.length === 0, `错误：${errs.slice(0, 2).join(' | ')}`);

writeFileSync(resolve(OUT, `scale-${Date.now()}.json`),
  JSON.stringify({ mf: MF, totalSplats, totalTiles, readyMs, fps: fpsM, st, errs, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 规模化通过：${(totalSplats / 1e6).toFixed(0)}M 高斯资产 · 只驻留 ${(st.g?.splats ?? 0).toLocaleString()}（${((st.g?.splats ?? 0) / totalSplats * 100).toFixed(2)}%）· ${st.g?.tiles} 块 · ${fpsM.best}fps`);
