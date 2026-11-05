#!/usr/bin/env node
/**
 * 同屏 A/B 门禁（PC 端"看效果"的核心能力）
 * ---------------------------------------------------------------------------
 * 验证：
 *   ① `?ab=1` 真的出现**两个画布**，且两侧共用同一相机（视角一致）
 *   ② **同一资产**两侧对比 ⇒ SSIM ≈ 1（噪声级）：证明"两屏差异只来自资产/参数"，不是渲染随机性
 *   ③ **100% vs 25% 档** ⇒ SSIM 0.95–1.0 之间、MAD 小：量化"减量到底掉了多少"
 *   ④ 顶部标签与实时 SSIM 渲染出来；无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-ab.mjs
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

const FULL = '/vrlab-assets/pusa/pusa-d100.spz';
const Q25 = '/vrlab-assets/pusa/pusa-d25.spz';

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

async function open(q, waitMs = 1200) {
  await page.goto(`${BASE}/vr-lab?${q}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 240_000 });
  await sleep(waitMs);
  await page.evaluate(() => window.__vrLab?.setOrbit?.(false));
  await sleep(1600); // 至少一次 SSIM 采样（1s 节流）
  return await page.evaluate(() => ({
    ab: window.__vrLab.ab(),
    canvases: document.querySelectorAll('canvas').length,
    text: document.body.innerText.replace(/\r/g, ''),
  }));
}

// ① 同资产对照（应 SSIM ≈ 1）
const same = await open(`ab=1&vr=1&lod=0&model=${encodeURIComponent(FULL)}&abModel=${encodeURIComponent(FULL)}&abVr=0`);
console.log(`同资产：canvas=${same.canvases} SSIM=${same.ab?.ssim} MAD=${same.ab?.mad}`);
need(same.canvases === 2, `应有两个画布，实际 ${same.canvases}`);
need(same.ab?.enabled === true, 'A/B 未启用');
need(same.ab?.ssim != null, '未采到 SSIM（读像素失败？）');
// ★ 亮度兜底：两屏若都是黑帧，SSIM 会假性=1
need(
  (same.ab?.meanA ?? 0) > 5 && (same.ab?.meanB ?? 0) > 5,
  `两屏亮度异常（A=${same.ab?.meanA}, B=${same.ab?.meanB}）——黑帧会导致假 SSIM`,
);
if (same.ab?.ssim != null) need(same.ab.ssim >= 0.995, `同资产 SSIM 应≈1，实际 ${same.ab.ssim}（两屏视角/时序不一致）`);
need(/SSIM\s*[01](\.\d+)?/.test(same.text), 'HUD 未显示 SSIM 标签');
await page.screenshot({ path: resolve(OUT, 'ab-same.png') });

// ② 100% vs 25% 档
const tiers = await open(`ab=1&vr=1&lod=0&model=${encodeURIComponent(FULL)}&abModel=${encodeURIComponent(Q25)}&abVr=1`);
console.log(`100% vs 25%：canvas=${tiers.canvases} SSIM=${tiers.ab?.ssim} MAD=${tiers.ab?.mad}`);
need(tiers.canvases === 2, `应有两个画布，实际 ${tiers.canvases}`);
need(tiers.ab?.ssim != null, '未采到 SSIM');
if (tiers.ab?.ssim != null) {
  need(tiers.ab.ssim >= 0.95, `减量档 SSIM 过低 ${tiers.ab.ssim}`);
  need(tiers.ab.ssim <= 1, `SSIM 不应大于 1（${tiers.ab.ssim}）`);
}
need(tiers.ab?.mad != null && tiers.ab.mad < 12, `MAD 过大 ${tiers.ab?.mad}（画面差异超出减量预期）`);
await page.screenshot({ path: resolve(OUT, 'ab-tiers.png') });

await browser.close();
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { same, tiers, errors, fails };
writeFileSync(resolve(OUT, `ab-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ A/B 门禁通过：双画布同相机 + 同资产 SSIM≈1 + 减量档 SSIM/MAD 在预期内 + 无 console 错误');


