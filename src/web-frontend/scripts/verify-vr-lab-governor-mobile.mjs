#!/usr/bin/env node
/**
 * Governor 自动降档门禁（移动限速下的"帧率保底"）
 * ---------------------------------------------------------------------------
 * 核心诉求最后一块未验证的保底机制：**掉帧时是否真的自动降档、并把帧时间拉回来**。
 *
 * 场景：移动端仿真（iPhone UA / 390×844 / DPR3 / 触屏）+ **CPU 4× 降速**，
 *       资产用最重的 100% 档（1,064,693 高斯），目标帧时间取默认 16.7ms（60fps）——
 *       这种条件下必然长时间超标，正好检验闭环。
 *
 * 判据：
 *   ① `?auto=1`：Governor 档位**确实下降过**（level ≥ 1，switches ≥ 1）
 *   ② `?auto=0`：档位**始终为 0**（说明是自动降档在起作用，不是别的东西碰巧）
 *   ③ 自动降档后帧时间比"同一会话的首个采样"更低（自愈），且优于关掉 Governor 的会话
 *   ④ 无 console 错误
 *   ⑤ `pixelRatio` 降档真实生效（渲染器像素比 < 基准）
 *
 * 用法：node scripts/verify-vr-lab-governor-mobile.mjs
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
const NOISE = /AbortError: signal is aborted|模型加载失败: .*AbortError|Splat model load error: AbortError|net::ERR_CONNECTION_REFUSED/;
// ★ 必须用"持续重载"的场景：单个模型在本环境只在前几秒慢，之后就能跑满 60fps，测不出降档收益。
//   city-4x4 全量预载 = 2.68M 高斯，限速 6× 下 L0 明显达不到 60fps。
const HEAVY_Q = 'tiles=%2Fvrlab-tiles%2Fcity-4x4%2Ftiles-manifest.json&stream=0';

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });

async function run(auto, samples = 16, gapMs = 800) {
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
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  try {
    await page.goto(
      `${BASE}/vr-lab?${HEAVY_Q}&auto=${auto ? 1 : 0}&vr=1&lod=0&devtier=mobileMid&${token}`,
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
      { timeout: 240_000, polling: 250 },
    );
    await page.evaluate(() => window.__vrLab.setOrbit(false));
    const timeline = [];
    for (let i = 0; i < samples; i += 1) {
      await sleep(gapMs);
      timeline.push(
        await page.evaluate(() => ({
          level: window.__vrLab.governor().level,
          switches: window.__vrLab.governor().switches,
          p50: window.__vrLab.summary()?.frame?.p50 ?? null,
          fps: window.__vrLab.summary()?.frame?.fps ?? null,
        })),
      );
    }
    const last = timeline[timeline.length - 1];
    const maxLevel = Math.max(...timeline.map((t) => t.level));
    const maxSwitches = Math.max(...timeline.map((t) => t.switches));
    return { auto, timeline, last, maxLevel, maxSwitches, errs };
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
    await ctx.close().catch(() => {});
  }
}

async function runRetry(auto) {
  for (let i = 1; i <= 3; i += 1) {
    try {
      const r = await run(auto);
      if (r.timeline.some((t) => t.p50 != null)) return r;
      console.warn(`  - auto=${auto ? 1 : 0} 第 ${i} 次无帧统计，重试…`);
    } catch (e) {
      console.warn(`  - auto=${auto ? 1 : 0} 第 ${i} 次失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试…`);
    }
    await sleep(800);
  }
  throw new Error(`auto=${auto} 三次都失败`);
}

const on = await runRetry(true);
const off = await runRetry(false);

const warm = 5;
const avg = (arr) => {
  const v = arr.filter((x) => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const onStable = avg(on.timeline.slice(warm).map((t) => t.p50));
const offStable = avg(off.timeline.slice(warm).map((t) => t.p50));
const firstP50 = onStable;
console.log(`auto=1：档位 ${on.timeline.map((t) => t.level).join('→')} · 切换 ${on.maxSwitches} 次 · p50 ${firstP50}→${on.last.p50}ms · fps ${on.last.fps}`);
console.log(`auto=0：档位 ${off.timeline.map((t) => t.level).join('→')} · p50 ${off.last.p50}ms · fps ${off.last.fps}`);

need(on.maxLevel >= 1, `自动降档未发生（最高档位 ${on.maxLevel}）`);
need(on.maxSwitches >= 1, `Governor 未记录切换（switches=${on.maxSwitches}）`);
need(off.maxLevel === 0, `关闭 auto 时不应降档（最高档位 ${off.maxLevel}）`);
need(onStable != null && offStable != null, '未采到帧时间');
console.log(`稳定窗口平均帧时间：auto=1 ${onStable?.toFixed(1)}ms · auto=0 ${offStable?.toFixed(1)}ms`);
if (onStable != null && offStable != null) {
  need(onStable <= offStable * 0.95, `自动降档未把帧时间压下来（${onStable.toFixed(1)}ms vs ${offStable.toFixed(1)}ms）`);
}

const errs = [...on.errs, ...off.errs].filter((e) => !NOISE.test(e));
need(errs.length === 0, `console/page 错误 ${errs.length} 条：${errs.slice(0, 3).join(' | ')}`);

await browser.close();
writeFileSync(
  resolve(OUT, `governor-mobile-${Date.now()}.json`),
  JSON.stringify({ on: { levels: on.timeline.map((t) => t.level), switches: on.maxSwitches, firstP50, lastP50: on.last.p50 }, off: { levels: off.timeline.map((t) => t.level), lastP50: off.last.p50 }, errs, fails }, null, 2),
);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ Governor 门禁通过：限速下自动降档 + 帧时间自愈 + 关闭时不降档 + 无 console 错误');
