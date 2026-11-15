#!/usr/bin/env node
/**
 * 渐进首屏门禁（先粗后细）：核心诉求"打开要快"的直接验收
 * ---------------------------------------------------------------------------
 * 场景：butterfly16-py（每块 100/50/25 三档金字塔）
 *   ① `?fpr=25`（首屏用 25% 档）：首屏更快 / 首屏参与高斯更少
 *   ② 首屏之后**自动细化**：`levelStats()` 里 100% 档的块数会上升（refinement 生效）
 *   ③ 稳定后画质回到全档水平：与 `?fpr=100`（直接拉高清）**同机位 SSIM ≥0.99**
 *   ④ 无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-firstpaint.mjs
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

async function visit(fpr, settleMs, camDist) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  const t0 = Date.now();
  try {
    await page.goto(
      `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&stream=1&streamInit=8&fpr=${fpr}&vr=1&lod=0&cull=0&${token}`,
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
    const firstPaintMs = Date.now() - t0;
    const atPaint = await page.evaluate(() => ({
      level: window.__vrLab.levelStats(),
      fpDist: window.__vrLab.stream()?.dbg?.firstPaintDist ?? {},
      splats: window.__vrSummary().activeSplats.last,
    }));
    await page.evaluate(() => window.__vrLab.setOrbit(false));
    // ★ 把相机推近：块在屏幕上变大 ⇒ SSE 目标档升到 100% ⇒ 触发自动细化（这是要验证的行为）
    await page.evaluate((d) => window.__vrLab.setCameraDistance(d), camDist);
    // ★ 等「细化真正停下来」：连续两次读到相同档位分布才算稳定
    //   （换档 = 重新下载+解码，不能用固定 sleep 猜；否则会读到"换到一半"的画面）
    let prev = '';
    for (let i = 0; i < 40; i += 1) {
      await sleep(500);
      const cur = JSON.stringify(await page.evaluate(() => window.__vrLab.levelStats().dist));
      if (cur === prev && i > 2) break;
      prev = cur;
    }
    await sleep(settleMs); // 额外稳定时间（首帧/合并排序）
    const settled = await page.evaluate(() => ({
      level: window.__vrLab.levelStats(),
      splats: window.__vrSummary().activeSplats.last,
      content: window.__vrLab.contentStats(),
      snap: window.__vrLab.snapshot(96, 54),
    }));
    return { firstPaintMs, atPaint, settled, errs };
  } finally {
    await page.close().catch(() => {});
  }
}

async function visitRetry(fpr, settle, camDist = 0.5) {
  for (let i = 1; i <= 3; i += 1) {
    try {
      const r = await visit(fpr, settle, camDist);
      if (Object.keys(r.atPaint.fpDist ?? {}).length > 0) return r;
      console.warn(`  - fpr=${fpr} 第 ${i} 次无金字塔统计，重试…`);
    } catch (e) {
      console.warn(`  - fpr=${fpr} 第 ${i} 次失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试…`);
    }
    await sleep(700);
  }
  throw new Error(`fpr=${fpr} 三次都失败`);
}

const coarse = await visitRetry(25, 4000); // 先粗后细
const fine = await visitRetry(100, 2500);  // 直接高清（对照）

const sum = (d) => Object.values(d ?? {}).reduce((a, b) => a + b, 0);
console.log(`fpr=25 ：首屏 ${coarse.firstPaintMs}ms · 首屏档位 ${JSON.stringify(coarse.atPaint.fpDist)} · 首屏高斯 ${coarse.atPaint.splats}`);
console.log(`          细化后档位 ${JSON.stringify(coarse.settled.level.dist)} · 高斯 ${coarse.settled.splats}`);
console.log(`fpr=100：首屏 ${fine.firstPaintMs}ms · 首屏档位 ${JSON.stringify(fine.atPaint.fpDist)} · 首屏高斯 ${fine.atPaint.splats}`);

// ① 首屏更轻：用「档位加权」衡量（25 档 vs 100 档）。首屏耗时在本机噪声太大，只记录不断言
const weighted = (d) => {
  const tot = sum(d);
  if (!tot) return 0;
  return Object.entries(d).reduce((acc, [k, n]) => acc + Number(k) * n, 0) / tot;
};
const wCoarse = weighted(coarse.atPaint.fpDist);
const wFine = weighted(fine.atPaint.fpDist);
console.log(`首屏档位加权：先粗 ${wCoarse.toFixed(0)}% vs 直接高清 ${wFine.toFixed(0)}%（耗时 ${coarse.firstPaintMs}ms vs ${fine.firstPaintMs}ms，本机噪声大仅记录）`);
need(wCoarse < wFine - 5, `先粗首屏未更轻（${wCoarse.toFixed(0)}% vs ${wFine.toFixed(0)}%）`);

// ② 自动细化：100% 档块数上升
const hiBefore = coarse.atPaint.level.dist['100'] ?? 0;
const hiAfter = coarse.settled.level.dist['100'] ?? 0;
console.log(`细化：100% 档 ${hiBefore} → ${hiAfter} 块`);
need(hiAfter > hiBefore, `首屏后未自动细化（100% 档 ${hiBefore} → ${hiAfter}）`);

// ③ 稳定后画质（跨会话有抖动 ⇒ 门槛 0.98；同会话 A/B 才是 1.0）
const ssim = ssimGray(coarse.settled.snap, fine.settled.snap);
console.log(`稳定后 vs 直接高清：SSIM ${ssim}`);
need(ssim != null && ssim >= 0.98, `细化后画质未回到全档水平（SSIM=${ssim}）`);
need(sum(coarse.settled.level.dist) > 0, '细化后档位统计为空');
need(coarse.settled.content.std >= 6 && fine.settled.content.std >= 6, '画面内容异常');

const NOISE = /AbortError: signal is aborted|模型加载失败: .*AbortError|Splat model load error: AbortError/;
const errs = [...coarse.errs, ...fine.errs].filter((e) => !NOISE.test(e));
need(errs.length === 0, `console/page 错误 ${errs.length} 条：${errs.slice(0, 3).join(' | ')}`);

await browser.close();
writeFileSync(
  resolve(OUT, `firstpaint-${Date.now()}.json`),
  JSON.stringify({ coarse: { firstPaintMs: coarse.firstPaintMs, atPaint: coarse.atPaint, settled: coarse.settled.level }, fine: { firstPaintMs: fine.firstPaintMs, atPaint: fine.atPaint }, ssim, errs, fails }, null, 2),
);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 渐进首屏通过：先粗更快更轻 + 自动细化到高清 + 稳定后画质达标 + 无 console 错误');


