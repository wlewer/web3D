#!/usr/bin/env node
/**
 * 移动端仿真门禁（核心诉求：**手机上到底跑不跑得动**）
 * ---------------------------------------------------------------------------
 * 用 Chrome DevTools Protocol 做真实移动端逼近：
 *   - UA = iPhone、viewport 390×844、deviceScaleFactor 3、isMobile、hasTouch
 *   - CPU 4× 降速（模拟中端手机）
 *   - 网络：不额外限速（本地 vite 已是快路径，限速只会放大噪声）
 *
 * 验证四件事（都是核心诉求的直接指标）：
 *   ① 设备档判定走移动分支，并按档**只下发一档资产**（`?tier=auto`）
 *   ② 限速下仍能出画面（首屏时间只记录，不设死线：SwiftShader 环境不代表真机）
 *   ③ **移动档比全高清档更流畅**：同机位、同限速下 `frame.p50` 更小 / `fps` 更高
 *   ④ 驻留体积在预算内（`smb`），无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-mobile.mjs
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

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const NOISE = /AbortError: signal is aborted|模型加载失败: .*AbortError|Splat model load error: AbortError/;
const TIERS = [
  '/vrlab-assets/baoxiang/baoxiang-d100.spz',
  '/vrlab-assets/baoxiang/baoxiang-d50.spz',
  '/vrlab-assets/baoxiang/baoxiang-d25.spz',
];

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });

async function run(q, { throttle = 4 } = {}) {
  const ctx = await browser.newContext({
    userAgent: IPHONE_UA,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  const cdp = await ctx.newCDPSession(page);
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  const t0 = Date.now();
  try {
    await page.goto(`${BASE}/vr-lab?${q}&${token}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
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
      { timeout: 240_000, polling: 250 },
    );
    const firstPaintMs = Date.now() - t0;
    await page.evaluate(() => window.__vrLab.setOrbit(false));
    await sleep(3000); // 采样窗口
    const data = await page.evaluate(() => ({
      device: window.__vrLab.device(),
      stream: window.__vrLab.stream(),
      summary: window.__vrLab.summary(),
      content: window.__vrLab.contentStats(),
      meshes: window.__vrLab.meshes.length,
      splats: (window.__vrLab.meshes ?? []).reduce((n, m) => n + (m?.packedSplats?.numSplats ?? 0), 0),
      knobs: window.__vrLab.knobs(),
    }));
    return { firstPaintMs, ...data, errs };
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
    await ctx.close().catch(() => {});
  }
}

async function runRetry(q, opts) {
  for (let i = 1; i <= 3; i += 1) {
    try {
      const r = await run(q, opts);
      if ((r.meshes ?? 0) > 0) return r;
      console.warn(`  - ${q} 第 ${i} 次 0 mesh，重试…`);
    } catch (e) {
      console.warn(`  - ${q} 第 ${i} 次失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试…`);
    }
    await sleep(800);
  }
  throw new Error(`${q} 三次都失败`);
}

// ① 设备档 + 自动下发（强制锁定成 mobileMid，避免宿主机 16 核把 UA 判定抬成 mobileHigh）
const auto = await runRetry(`tiers=${TIERS.map(encodeURIComponent).join(',')}&tier=auto&devtier=mobileMid&smb=8&vr=1&lod=0`);
// ② 对照：同设备，但强行拉 100% 档
const full = await runRetry(`model=${encodeURIComponent(TIERS[0])}&devtier=mobileMid&vr=1&lod=0`);

const p50 = (r) => r.summary?.frame?.p50 ?? null;
const fps = (r) => r.summary?.frame?.fps ?? null;
console.log(`移动档：设备 ${auto.device?.tier} · 资产 ${auto.device?.assetTier}% · 首屏 ${auto.firstPaintMs}ms · 帧 p50 ${p50(auto)}ms/${fps(auto)}fps · 常驻 ${auto.stream?.mb}MB · 高斯 ${auto.splats}`);
console.log(`全高清：设备 ${full.device?.tier} · 首屏 ${full.firstPaintMs}ms · 帧 p50 ${p50(full)}ms/${fps(full)}fps · 高斯 ${full.splats}`);

need(auto.device?.tier === 'mobileMid', `强制档未生效（tier=${auto.device?.tier}）`);
need(auto.device?.assetTier === 50, `资产档未按设备下发（assetTier=${auto.device?.assetTier}）`);
need(auto.meshes === 1, `tier=auto 应只加载一档，实际 ${auto.meshes} 个 mesh`);
need(auto.splats > 0 && full.splats > auto.splats, `移动档高斯(${auto.splats}) 应少于全高清(${full.splats})`);
need(p50(auto) != null && p50(full) != null, '未采到帧时间统计');
need(p50(auto) <= p50(full), `移动档帧时间(${p50(auto)}ms) 未优于全高清(${p50(full)}ms)`);
if (auto.knobs?.streamMaxResidentMB > 0) {
  need(auto.stream.mb <= auto.knobs.streamMaxResidentMB + 0.5, `移动档常驻 ${auto.stream.mb}MB 超预算 ${auto.knobs.streamMaxResidentMB}MB`);
}
need(auto.content.std >= 6 && full.content.std >= 6, '画面内容异常');

const errs = [...auto.errs, ...full.errs].filter((e) => !NOISE.test(e));
need(errs.length === 0, `console/page 错误 ${errs.length} 条：${errs.slice(0, 3).join(' | ')}`);

await browser.close();
writeFileSync(
  resolve(OUT, `mobile-${Date.now()}.json`),
  JSON.stringify({
    auto: { tier: auto.device?.tier, assetTier: auto.device?.assetTier, firstPaintMs: auto.firstPaintMs, p50: p50(auto), mb: auto.stream?.mb, splats: auto.splats },
    full: { firstPaintMs: full.firstPaintMs, p50: p50(full), splats: full.splats },
    errs,
    fails,
  }, null, 2),
);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 移动端仿真门禁通过：档位下发正确 + 只加载一档 + 帧时间优于全高清 + 预算内 + 无 console 错误');
