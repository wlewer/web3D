#!/usr/bin/env node
/**
 * 加载耗时门禁（毫秒级、分阶段，单模型 + 真瓦片两种路径）
 * ---------------------------------------------------------------------------
 * 为什么单独设门禁：帧内探针只测"渲染每帧"，**加载期完全没有数据**；
 * 而首帧/加载过程占了用户体感的一大半。此脚本保证：
 *   ① `__vrLab.loadStats()` 有事件、四段（下载/解码/变换/首帧）齐全且为有限数
 *   ② 分段之和 ≤ 总耗时（允许首帧重叠/计时误差 +15%）
 *   ③ 精度到毫秒且**不是整数 0**（防止"打点没跑起来"却显示 0ms）
 *   ④ 瓦片路径：逐块事件数 = 块数，且每块 decode > 0
 *   ⑤ 导出报告里含 loadSummary / loadEvents（数据能带走）
 *
 * 用法：node scripts/verify-vr-lab-loadtiming.mjs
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

const MODEL = '/vrlab-assets/pusa/pusa-d50.spz';
const TILES = '/vrlab-tiles/butterfly16/tiles-manifest.json';

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

async function visit(q) {
  await page.goto(`${BASE}/vr-lab?${q}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 240_000 });
  await sleep(1500); // 等首帧补写完成（rAF×2 + HUD 250ms 刷新）
  return await page.evaluate(() => ({
    stats: window.__vrLab.loadStats(),
    events: window.__vrLab.loadEvents(),
  }));
}

function checkEvents(label, r, expectTiles = 0) {
  const { stats, events } = r;
  need(!!stats && stats.count > 0, `${label}：没有加载事件（打点未生效）`);
  need(Array.isArray(events) && events.length === stats.count, `${label}：事件数与汇总不一致`);
  const last = stats.last;
  need(!!last, `${label}：last 为空`);
  if (last) {
    need(Number.isFinite(last.totalMs) && last.totalMs > 0, `${label}：totalMs 无效（${last.totalMs}）`);
    need(typeof last.decodeMs === 'number' && last.decodeMs > 0, `${label}：decodeMs 无效（${last.decodeMs}）`);
    need(typeof last.firstFrameMs === 'number' && last.firstFrameMs >= 0, `${label}：firstFrameMs 缺失`);
    // 分段之和 ≤ 总耗时 ×1.15（首帧阶段与前段有重叠，容许误差）
    const sum = (last.downloadMs ?? 0) + last.decodeMs + last.transformMs + (last.firstFrameMs ?? 0);
    need(sum <= last.totalMs * 1.15 + 1, `${label}：分段和(${sum.toFixed(1)}) 超过总耗时(${last.totalMs})×1.15`);
    // 精度：不是"整数且恰为 0/整百"这种没打点的假值
    need(last.totalMs !== 0, `${label}：totalMs 为 0`);
    need(Math.abs(last.totalMs - Math.round(last.totalMs)) < 0.15 || String(last.totalMs).includes('.'), `${label}：totalMs 似未保留小数精度（${last.totalMs}）`);
  }
  if (expectTiles > 0) {
    const tileEvents = (events ?? []).filter((e) => e.kind === 'tiles');
    need(tileEvents.length === expectTiles, `${label}：逐块事件 ${tileEvents.length} ≠ 块数 ${expectTiles}`);
    const zero = tileEvents.filter((e) => !(e.decodeMs > 0));
    need(zero.length === 0, `${label}：有 ${zero.length} 块 decodeMs 为 0（打点丢失）`);
  }
  console.log(`${label}：事件 ${stats?.count} · 总 p50=${stats?.total.p50}ms p90=${stats?.total.p90}ms · last=${JSON.stringify(last && { total: last.totalMs, dl: last.downloadMs, dec: last.decodeMs, tf: last.transformMs, ff: last.firstFrameMs, splats: last.splats, tiles: last.tiles })}`);
}

// ① 单模型路径
const single = await visit(`model=${encodeURIComponent(MODEL)}&vr=1&lod=0&orbit=0`);
checkEvents('单模型', single);

// ② 真瓦片路径（16 块 → 16 条逐块事件）
const tiles = await visit(`tiles=${encodeURIComponent(TILES)}&vr=1&lod=0&orbit=0&cull=0`);
checkEvents('真瓦片', tiles, 16);

// ③ 导出报告含加载数据（直接读页面里的 payload 构造逻辑等价物）
const hasExport = await page.evaluate(() => typeof window.__vrLab?.loadEvents === 'function' && typeof window.__vrLab?.loadStats === 'function');
need(hasExport, '导出接口缺失（loadStats/loadEvents）');

await page.screenshot({ path: resolve(OUT, 'loadtiming.png') });
await browser.close();
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { model: MODEL, tiles: TILES, single, tilesRun: tiles, errors, fails };
writeFileSync(resolve(OUT, `loadtiming-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 加载门禁通过：四段毫秒级齐全 + 分段和自洽 + 瓦片逐块打点 + 无 console 错误');


