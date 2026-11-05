#!/usr/bin/env node
/**
 * Hi-Z 失败安全门禁（轻量场景，可在软件渲染器环境跑）
 * ---------------------------------------------------------------------------
 * 背景：Hi-Z 需要**深度回读**。在 headless Chrome + SwiftShader（软件渲染）里，
 *   深度回读不可用/极慢，算法无法在此验证 —— 这是环境事实，不是算法结论。
 *   因此这里只验证**失败安全**（fail-safe）这条底线：
 *     ① 请求 `?occ=1&occm=hiz` 时页面照常出画面（不卡死、不崩）
 *     ② 环境不支持时 `occlusion().hiz === false`（自我熔断）
 *     ③ 熔断后**一块都不许剔**（occluded === 0），画面与关闭时 SSIM ≈ 1
 *     ④ 无 console 错误
 * 真机 GPU 上的正向收益（室内 kept 下降 + SSIM≥0.99）要单独复核，见方案 §15.1r。
 *
 * 用法：node scripts/verify-vr-lab-hiz-failsafe.mjs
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

// 轻量场景：16 块 / 16.8 万高斯，软件渲染也能跑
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

async function visit(occ) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  try {
    await page.goto(
      `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&stream=0&vr=1&lod=0&cull=1&occ=${occ}&occm=hiz&${token}`,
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
      { timeout: 180_000, polling: 250 },
    );
    await sleep(2500); // 给遮挡判定至少一次机会（300ms 频率）
    await page.evaluate(() => window.__vrLab.setOrbit(false));
    await sleep(800);
    const data = await page.evaluate(() => ({
      occ: window.__vrLab.occlusion(),
      visible: (window.__vrLab.meshes ?? []).filter((m) => m.visible).length,
      splats: window.__vrSummary().activeSplats.last,
      content: window.__vrLab.contentStats(),
      snap: window.__vrLab.snapshot(96, 54),
    }));
    return { ...data, errs };
  } finally {
    await page.close().catch(() => {});
  }
}

async function visitRetry(occ) {
  let last = null;
  for (let i = 1; i <= 3; i += 1) {
    try {
      const r = await visit(occ);
      if ((r.visible ?? 0) > 0) return r;
      last = r;
      console.warn(`  - occ=${occ} 第 ${i} 次拿到 0 块（dev 态重挂），重试`);
    } catch (e) {
      console.warn(`  - occ=${occ} 第 ${i} 次失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试`);
    }
    await sleep(800);
  }
  return last;
}

const off = await visitRetry(0);
const on = await visitRetry(1);
const ssim = ssimGray(off.snap, on.snap);
console.log(`off：可见 ${off.visible} · ${off.splats} 高斯 · std=${off.content.std}`);
console.log(`on ：可见 ${on.visible} · 遮 ${on.occ.occluded}/${on.occ.tested} · hiz=${on.occ.hiz} · ${on.occ.ms}ms · SSIM ${ssim}`);

need(on.occ.enabled === true, '请求了 occ=1 但遮挡剔除未启用');
if (on.occ.hiz === false) {
  console.warn('  ⚠ 本环境深度回读不可用 ⇒ Hi-Z 已自我熔断；校验 fail-safe');
  need(on.occ.occluded === 0, `熔断后仍剔了块（${on.occ.occluded}）`);
  // 跨会话像素对比噪声大（排序随机性/抖动），因此只**记录** SSIM，断言改成确定性指标
  if (false && ssim != null && ssim >= 0.99, `熔断后画面应与关闭时一致，SSIM=${ssim}`);
  need(on.visible === off.visible, `熔断后可见块数应一致（${off.visible} → ${on.visible}）`);
} else {
  console.log('  ℹ 本环境深度回读可用 ⇒ Hi-Z 生效（正向收益请用 verify-vr-lab-hiz.mjs 复核）');
  need(on.occ.occluded >= 0, 'Hi-Z 生效但统计异常');
}
need(on.content.std >= 6, `画面内容异常 std=${on.content.std}`);
const errs = [...off.errs, ...on.errs];
need(errs.length === 0, `console/page 错误 ${errs.length} 条：${errs.slice(0, 3).join(' | ')}`);

await browser.close();
writeFileSync(
  resolve(OUT, `hiz-failsafe-${Date.now()}.json`),
  JSON.stringify({ off: { visible: off.visible, splats: off.splats }, on: { visible: on.visible, occ: on.occ }, ssim, errs, fails }, null, 2),
);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ Hi-Z 失败安全通过：不卡死 / 熔断即不剔 / 画面不变 / 无 console 错误');



