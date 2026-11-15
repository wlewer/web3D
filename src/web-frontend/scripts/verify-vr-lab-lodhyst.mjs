#!/usr/bin/env node
/**
 * 换档防抖门禁（滞回 + 驻留）：档位不许"来回跳"
 * ---------------------------------------------------------------------------
 * 场景：butterfly16-py（16 块金字塔），相机在"档位边界"附近**反复前后微动**（最坏情况）：
 *   `0.60m ↔ 0.70m` 抖动 8 次（每档 300ms）
 * 判据：
 *   ① 开滞回（`?lodh=0.2&lodd=600`）的换档次数 **≤ 关闭时（`?lodh=0&lodd=0`）的 70%**
 *   ② 两次实验的最终档位分布一致（防"为了防抖而卡在低档"）
 *   ③ 最终画面与"直接高清（fpr=100）"SSIM ≥0.98（防"稳住了但糊了"）
 *   ④ 无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-lodhyst.mjs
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

const TILES = '/vrlab-tiles/butterfly16-py/tiles-manifest.json';
const NEAR = 0.6;
const FAR = 0.7;

function ssimGray(a, b) {
  if (!a || !b) return null;
  const w = Math.min(a.w, b.w);
  const h = Math.min(a.h, b.h);
  const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2, win = 8;
  let acc = 0, n = 0;
  for (let y = 0; y + win <= h; y += win) {
    for (let x = 0; x + win <= w; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const va = a.gray[(y + dy) * a.w + (x + dx)];
          const vb = b.gray[(y + dy) * b.w + (x + dx)];
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const vA = saa / cnt - ma * ma, vB = sbb / cnt - mb * mb, cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (vA + vB + C2));
      n += 1;
    }
  }
  return n ? Math.round((acc / n) * 1e4) / 1e4 : null;
}

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });

async function run({ lodh, lodd, sweep = true, fpr = 25 }) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  try {
    await page.goto(
      `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&stream=1&streamInit=10&fpr=${fpr}&lodh=${lodh}&lodd=${lodd}&vr=1&lod=0&cull=0&${token}`,
      { waitUntil: 'domcontentloaded', timeout: 120_000 },
    );
    await page.waitForFunction(
      (tk) => {
        const lab = window.__vrLab;
        if (!lab) return false;
        if (!String(lab.config?.query || '').includes(tk)) return false;
        if ((lab.meshes?.length ?? 0) === 0) return false;
        const cs = lab.contentStats?.();
        return !!cs && cs.std > 6;
      },
      token,
      { timeout: 180_000, polling: 200 },
    );
    await page.evaluate(() => window.__vrLab.setOrbit(false));
    // 稳定：等档位分布连续两次相同
    let prev = '';
    for (let i = 0; i < 30; i += 1) {
      await sleep(400);
      const cur = JSON.stringify(await page.evaluate(() => window.__vrLab.levelStats().dist));
      if (cur === prev && i > 2) break;
      prev = cur;
    }
    const before = await page.evaluate(() => window.__vrLab.levelStats());
    if (sweep) {
      // 在档位边界附近反复抖动（最坏情况：最容易触发来回换档）
      for (let i = 0; i < 8; i += 1) {
        await page.evaluate((d) => window.__vrLab.setCameraDistance(d), NEAR);
        await sleep(300);
        await page.evaluate((d) => window.__vrLab.setCameraDistance(d), FAR);
        await sleep(300);
      }
    }
    // 回到同一机位再判定（保证两次实验可比）
    await page.evaluate((d) => window.__vrLab.setCameraDistance(d), 0.5);
    let prev2 = '';
    for (let i = 0; i < 30; i += 1) {
      await sleep(400);
      const cur = JSON.stringify(await page.evaluate(() => window.__vrLab.levelStats().dist));
      if (cur === prev2 && i > 2) break;
      prev2 = cur;
    }
    const after = await page.evaluate(() => ({
      level: window.__vrLab.levelStats(),
      content: window.__vrLab.contentStats(),
      snap: window.__vrLab.snapshot(96, 54),
    }));
    return { before, after, errs };
  } finally {
    await page.close().catch(() => {});
  }
}

async function runRetry(args) {
  for (let i = 1; i <= 3; i += 1) {
    try {
      const r = await run(args);
      if (Object.keys(r.after.level.dist ?? {}).length > 0) return r;
      console.warn(`  - lodh=${args.lodh} 第 ${i} 次无档位统计，重试…`);
    } catch (e) {
      console.warn(`  - lodh=${args.lodh} 第 ${i} 次失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试…`);
    }
    await sleep(700);
  }
  throw new Error(`lodh=${args.lodh} 三次都失败`);
}

const noHyst = await runRetry({ lodh: 0, lodd: 0 });
const hyst = await runRetry({ lodh: 0.2, lodd: 600 });
const hiRes = await runRetry({ lodh: 0.2, lodd: 600, sweep: false, fpr: 100 });

const swRaw = noHyst.after.level.switches ?? 0;
const swHyst = hyst.after.level.switches ?? 0;
console.log(`换档次数：无滞回 ${swRaw} → 有滞回 ${swHyst}（抖动 8 轮，边界 ${NEAR}↔${FAR}m）`);
console.log(`最终档位：无滞回 ${JSON.stringify(noHyst.after.level.dist)} · 有滞回 ${JSON.stringify(hyst.after.level.dist)}`);
const ssim = ssimGray(hyst.after.snap, hiRes.after.snap);
console.log(`有滞回最终画面 vs 直接高清：SSIM ${ssim}`);

need(swRaw > 0, `无滞回时应有换档（实测 0，说明抖动没跨过档位边界，测试无效）`);
need(swHyst <= Math.max(1, Math.floor(swRaw * 0.7)), `滞回未减少换档（${swRaw} → ${swHyst}）`);
need(
  JSON.stringify(hyst.after.level.dist) === JSON.stringify(noHyst.after.level.dist),
  `两种模式的最终档位分布应一致（${JSON.stringify(noHyst.after.level.dist)} vs ${JSON.stringify(hyst.after.level.dist)}）`,
);
need(ssim != null && ssim >= 0.98, `有滞回但画质没到位（SSIM=${ssim}）`);
need(hyst.after.content.std >= 6 && noHyst.after.content.std >= 6, '画面内容异常');

const NOISE = /AbortError: signal is aborted|模型加载失败: .*AbortError|Splat model load error: AbortError/;
const errs = [...noHyst.errs, ...hyst.errs, ...hiRes.errs].filter((e) => !NOISE.test(e));
need(errs.length === 0, `console/page 错误 ${errs.length} 条：${errs.slice(0, 3).join(' | ')}`);

await browser.close();
writeFileSync(
  resolve(OUT, `lodhyst-${Date.now()}.json`),
  JSON.stringify({ switches: { noHyst: swRaw, hyst: swHyst }, dist: { noHyst: noHyst.after.level.dist, hyst: hyst.after.level.dist }, ssim, errs, fails }, null, 2),
);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 换档防抖通过：抖动下换档次数显著下降 + 最终档位一致 + 画质不退化 + 无 console 错误');
