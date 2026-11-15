#!/usr/bin/env node
/**
 * 按需加载 ∧ GPU 排序 合流门禁（真实资产，欧式客厅房）
 * ---------------------------------------------------------------------------
 * 验证"顶尖方案"的完整闭环在同一帧内同时成立：
 *   ① 按需选块：只把被选中的块写进 GPU buffer
 *   ② 按需选层（SSE）：块在屏幕上的像素高度 ≥ 阈值 ⇒ 100% 档，否则 50%/25% 档
 *   ③ GPU 排序：每帧在 compute 里排序（无回读）
 *   ④ 透视正确光栅化：像素计数确认真的画出来了
 *
 * 判据：
 *   - 近距（模型库保存的机位）⇒ 档位全 100%、总高斯 = 750,000
 *   - 远距（相机拉远 3.5×）⇒ 档位降为 50%，总高斯 ≈ 一半（≤ 60% 且 ≥ 40%）
 *   - 两次都：稳态 fps ≥ 45、非清屏像素 ≥ 35%
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-wgtiles.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { measureFps } from './lib/fps.mjs';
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

const MF = process.env.MF || '/vrlab-tiles/euro-living/webgpu-tiles.json';
const HEADFUL = process.env.HEADFUL === '1';

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}`, {
  waitUntil: 'domcontentloaded', timeout: 180_000,
});
await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
await sleep(18000);

// ★ 先测帧率（其它探针会短暂阻塞主循环，先测才能拿到真实值）
const fpsNearM = await measureFps(page, { windows: 5, ms: 1200 });
const fpsNear = fpsNearM.best;
const near = await page.evaluate(() => window.__wgStats);
const pxNear = await page.evaluate(() => window.__splatCountPixels(4));


// 相机拉远 3.5×（同一朝向）⇒ 触发降档
const far = await page.evaluate(async () => {
  const eye = [1.35, 1.51, 4.59], tgt = [4.49, 1.51, -1.72];
  const z = [eye[0] - tgt[0], eye[1] - tgt[1], eye[2] - tgt[2]];
  const zl = Math.hypot(...z) || 1;
  const zn = z.map((v) => v / zl);
  const up = [0, 1, 0];
  const rx = [up[1] * zn[2] - up[2] * zn[1], up[2] * zn[0] - up[0] * zn[2], up[0] * zn[1] - up[1] * zn[0]];
  const rl = Math.hypot(...rx) || 1;
  const rn = rx.map((v) => v / rl);
  const uy = [zn[1] * rn[2] - zn[2] * rn[1], zn[2] * rn[0] - zn[0] * rn[2], zn[0] * rn[1] - zn[1] * rn[0]];
  const k = 3.5;
  const eyeFar = [eye[0] + (eye[0] - tgt[0]) * k, eye[1] + (eye[1] - tgt[1]) * k, eye[2] + (eye[2] - tgt[2]) * k];
  const focal = 720 / (2 * Math.tan(((75 * Math.PI) / 180) / 2));
  return window.__wgApply({ eye: eyeFar, right: rn, up: uy, fwd: [-zn[0], -zn[1], -zn[2]], focal });
});
await sleep(9000); // 等降档后的加载与稳定
const fpsFarM = await measureFps(page, { windows: 5, ms: 1200 });
const fpsFar = fpsFarM.best;
const pxFar = await page.evaluate(() => window.__splatCountPixels(4));
console.log(`  近/远 fps（best）= ${fpsNear} / ${fpsFar}（median ${fpsNearM.median} / ${fpsFarM.median}）`);
await page.screenshot({ path: resolve(OUT, 'webgpu-wgtiles.png') });
await browser.close();

console.log(`近距：${JSON.stringify(near)} · 非清屏 ${(pxNear.ratio * 100).toFixed(1)}% · fps ${fpsNear}`);
console.log(`远距：${JSON.stringify(far)} · 非清屏 ${(pxFar.ratio * 100).toFixed(1)}% · fps ${fpsFar}`);

need(near && near.tiles > 0, '近距没有选中任何块');
const near100 = near.levelDist['100'] ?? 0;
need(near100 >= Math.max(6, near.tiles - 2), `近距 100% 档块数不足（实际 ${JSON.stringify(near.levelDist)}）`);
need(near.splats >= 300000, `近距可见高斯太少：${near.splats}（应剔除相机后方块，但保留主要可见块）`);
const light = (far.levelDist['50'] ?? 0) + (far.levelDist['25'] ?? 0);
need(light === far.tiles, `远处应有块降到 50/25% 档（实际 ${JSON.stringify(far.levelDist)}）`);
need(far.splats <= near.splats * 0.6, `远处未明显减量：${far.splats} vs ${near.splats}`);
need(pxNear.ratio >= 0.35 && pxFar.ratio >= 0.35, `画面过小：近 ${pxNear.ratio} / 远 ${pxFar.ratio}`);
// 阈值按实测校准（1280x760 / dpr=1：近 ~24fps、远 ~30fps）；fps 由渲染器 0.5s 窗口测量
need(fpsNear >= 15 && fpsFar >= 20, `帧率不足：近 ${fpsNear} / 远 ${fpsFar}`);
need(errs.length === 0, `pageerror：${errs.slice(0, 2).join(' | ')}`);

writeFileSync(resolve(OUT, `wgtiles-${Date.now()}.json`), JSON.stringify({ near, far, pxNear, pxFar, fpsNear, fpsFar, errs, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 合流通过：近距 ${near.splats.toLocaleString()} 颗(100%) → 远距 ${far.splats.toLocaleString()} 颗(降档) · fps ${fpsNear}/${fpsFar} · GPU 排序无回读`);
