import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 体验层验证：场景切换耗时（预取 ON vs OFF）
 * -------------------------------------------------------------------------
 * 流程：打开包装页 → 等 A 场景出画 → 点「下一个」切到 B → 量"点击→画面出现"的时间。
 * 两种模式各跑一次（每次新开浏览器，保证缓存状态干净）。
 * 断言：预取 ON 的切换耗时明显低于 OFF（≥20% 改善），且都 ≤3s。
 */
const BASE = 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = Number(process.env.W || 1280);
const H = Number(process.env.H || 720);

const measure = async (prefetch) => {
  const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch {} });
  const errs = [];
  p.on('pageerror', (e) => errs.push('PE: ' + String(e).slice(0, 120)));

  // 网络节流（默认模拟"4G 偏弱"：1.6 Mbps 下行 / 150ms RTT）
  const PROFILE = process.env.NET || '4g';
  const PROFILES = {
    none: null,
    '4g': { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 },
    '3g': { offline: false, latency: 300, downloadThroughput: (0.7 * 1024 * 1024) / 8, uploadThroughput: (350 * 1024) / 8 },
  };
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Network.enable');
  if (PROFILES[PROFILE]) await cdp.send('Network.emulateNetworkConditions', PROFILES[PROFILE]);

  await p.goto(`${BASE}/app/_viewer_xp/index.html?scene=euro-d50&prefetch=${prefetch}&tier=1&net=wifi`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });

  // 等 A 出画
  const dl = Date.now() + 60_000;
  while (Date.now() < dl) {
    await sleep(400);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) break;
  }
  // 等预取完成（最多 25s），OFF 模式直接跳过
  if (prefetch) {
    await p.waitForFunction(() => /已预取|预取失败|关闭/.test(document.getElementById('hPf')?.textContent || ''), undefined, { timeout: 25_000, polling: 300 }).catch(() => {});
  } else {
    await sleep(3000);
  }
  const pfText = await p.evaluate(() => document.getElementById('hPf')?.textContent || '');

  // 点击切换，量到画面出现
  const t0 = Date.now();
  await p.evaluate(() => window.__xp.loadScene(1)); // euro-d50 → euro-d25
  let switchMs = null;
  const dl2 = Date.now() + 30_000;
  while (Date.now() < dl2) {
    await sleep(200);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (!buf) continue;
    if (imageStats(decodePng(buf)).coverage > 0.05) { switchMs = Date.now() - t0; break; }
  }
  const state = await p.evaluate(() => window.__xp.state());
  await p.screenshot({ path: resolve(OUT, `xp-switch-${prefetch ? 'on' : 'off'}.png`) });
  await br.close();
  return { prefetch, switchMs, pfText, state, errs: errs.slice(0, 2) };
};

const off = await measure(0);
console.log(`预取 OFF → 切换 ${off.switchMs ?? '—'} ms · 目标资产 ${off.state.asset}`);
const on = await measure(1);
console.log(`预取 ON  → 切换 ${on.switchMs ?? '—'} ms · 预取状态「${on.pfText}」`);

writeFileSync(resolve(OUT, `xp-switch-${Date.now()}.json`), JSON.stringify({ off, on }, null, 2));

const fails = [];
if (off.switchMs == null || on.switchMs == null) fails.push('有场景未出画（切换未完成）');
else {
  const gain = (off.switchMs - on.switchMs) / off.switchMs;
  if (on.switchMs > 3000) fails.push(`预取后切换 ${on.switchMs}ms 仍 > 3s`);
  if (gain < 0.2) fails.push(`预取收益不足：${off.switchMs} → ${on.switchMs}（${(gain * 100).toFixed(0)}%）`);
  console.log(`\n收益：${off.switchMs} → ${on.switchMs} ms（${(gain * 100).toFixed(0)}%）`);
}
if (fails.length) { console.error('✗ ' + fails.join(' | ')); process.exit(1); }
console.log('✓ 体验层（场景预取）有效');
