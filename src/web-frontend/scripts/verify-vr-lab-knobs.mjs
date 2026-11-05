#!/usr/bin/env node
/**
 * 运行期旋钮门禁（"避免硬编码无法控制"的直接验收）
 * ---------------------------------------------------------------------------
 * 验证 `__vrLab.setParams({...})` 真的能让**可视范围局部控制点**立刻生效：
 *   ① 流式：并发/巡检间隔/预取外扩 —— 改完 knobs() 立刻反映
 *   ② 剔除：外扩比例/下限/距离上限 —— 改完 culler 真的用新值（剔除结果会变）
 *   ③ Governor：目标帧时间/滞回/熔断 —— 改完 governor().target 变
 *   ④ 越界夹紧（并发 999 ⇒ 8）、未知键忽略（不写坏配置）
 *   ⑤ 无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-knobs.mjs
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

const TILES = '/vrlab-tiles/butterfly16/tiles-manifest.json';

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

const token = `t=${Date.now()}`;
await page.goto(
  `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&stream=1&streamInit=6&vr=1&lod=0&cull=1&auto=1&${token}`,
  { waitUntil: 'domcontentloaded', timeout: 120_000 },
);
await page.waitForFunction(
  (tk) => window.__vrLab?.ready === true && !window.__vrLab?.stale
    && String(window.__vrLab?.config?.query || '').includes(tk),
  token,
  { timeout: 300_000 },
  );
await sleep(1500);

const read = () => page.evaluate(() => ({
  knobs: window.__vrLab.knobs(),
  gov: window.__vrLab.governor(),
  tiles: window.__vrLab.tiles(),
  stream: window.__vrLab.stream(),
}));

const before = await read();
console.log('初始 knobs:', JSON.stringify({ si: before.knobs.streamInit, sc: before.knobs.streamConcurrency, sp: before.knobs.streamPumpMs, cpr: before.knobs.cullPadRatio }));
need(before.knobs.streamInit === 6, `URL 的 streamInit=6 未生效（${before.knobs.streamInit}）`);

// ① 流式局部控制点热改
const p1 = await page.evaluate(() => window.__vrLab.setParams({ streamConcurrency: 4, streamPumpMs: 120, streamPreloadPad: 1.3 }));
console.log('热改流式后:', JSON.stringify({ sc: p1.streamConcurrency, sp: p1.streamPumpMs, spp: p1.streamPreloadPad }));
need(p1.streamConcurrency === 4, `并发未生效（${p1.streamConcurrency}）`);
need(p1.streamPumpMs === 120, `巡检间隔未生效（${p1.streamPumpMs}）`);
need(Math.abs(p1.streamPreloadPad - 1.3) < 1e-9, `预取外扩未生效（${p1.streamPreloadPad}）`);

// ② 剔除外扩热改（并核对 culler 真的收到）
const p2 = await page.evaluate(() => window.__vrLab.setParams({ cullPadRatio: 0.1, cullPadMin: 0.02, cullMaxDistance: 0 }));
const afterCull = await read();
console.log('热改剔除后:', JSON.stringify({ ratio: afterCull.knobs.cull.ratio, min: afterCull.knobs.cull.min, kept: afterCull.tiles.kept, total: afterCull.tiles.total }));
need(Math.abs(afterCull.knobs.cull.ratio - 0.1) < 1e-9, `culler 外扩比例未更新（${afterCull.knobs.cull.ratio}）`);
need(Math.abs(afterCull.knobs.cull.min - 0.02) < 1e-9, `culler 外扩下限未更新（${afterCull.knobs.cull.min}）`);
need(p2.cullPadRatio === 0.1, `knobs 未记录外扩比例`);

// ③ Governor 阈值热改
const p3 = await page.evaluate(() => window.__vrLab.setParams({ govTargetMs: 8, govDegrade: 1.05, govFreezeMs: 100 }));
const gov = await page.evaluate(() => window.__vrLab.governor());
console.log('热改 Governor 后:', JSON.stringify({ target: gov.target }));
need(Math.abs(gov.target - 8) < 1e-9, `Governor 目标帧时间未更新（${gov.target}）`);
need(p3.govDegrade === 1.05, `降档阈值未生效（${p3.govDegrade}）`);

// ④ 越界夹紧 + 未知键忽略
const p4 = await page.evaluate(() => {
  const a = window.__vrLab.setParams({ streamConcurrency: 999 });
  const b = window.__vrLab.setParams({ notARealKnob: 123 });
  return { clamped: a.streamConcurrency, unknownIgnored: !('notARealKnob' in b) };
});
console.log('夹紧/忽略:', JSON.stringify(p4));
need(p4.clamped === 8, `越界未夹紧（${p4.clamped} 应为 8）`);
need(p4.unknownIgnored === true, '未知键被写入了配置');

// ⑤ 剔除热改对结果的影响（宽松外扩 ⇒ 保留数不应比严格外扩少）
await page.evaluate(() => window.__vrLab.setParams({ cullPadRatio: 0, cullPadMin: 0 }));
await sleep(600);
const strict = await read();
await page.evaluate(() => window.__vrLab.setParams({ cullPadRatio: 0.2, cullPadMin: 0.05 }));
await sleep(600);
const loose = await read();
console.log(`剔除 kept：严格 ${strict.tiles.kept}/${strict.tiles.total} · 宽松 ${loose.tiles.kept}/${loose.tiles.total}`);
need(loose.tiles.kept >= strict.tiles.kept, `放宽外扩后保留数反而变少（${strict.tiles.kept} → ${loose.tiles.kept}）`);

await page.screenshot({ path: resolve(OUT, 'knobs.png') });
await browser.close();
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { before, afterCull, gov, clamp: p4, strictKept: strict.tiles.kept, looseKept: loose.tiles.kept, errors, fails };
writeFileSync(resolve(OUT, `knobs-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 旋钮门禁通过：流式/剔除/Governor 均可在运行期热改 + 越界夹紧 + 未知键忽略 + 无 console 错误');
